// The Spinner pi extension (docs/SESSION_PROTOCOL.md, "What the pi extension provides").
// The daemon loads it into every agent with `--extension` and `SPINNER_SESSION_DIR`,
// `SPINNER_AGENT`, `SPINNER_DAEMON_URL`, `SPINNER_ROLE` in the environment. It adds the
// `spinner_session` prompt section on every run, registers the manifest's tools (the
// `thread_*` ones for the lead) and the tools the plugins give the session's agents, guards
// `edit`/`write` outside the brief's owned globs, puts the picture of `screenshot` inside
// that tool's answer as an image part, and registers `/spinner-reload`, which the daemon
// sends after a context edit. The daemon talks to pi over its rpc mode, not through this
// extension.
// Outside a Spinner session (no `SPINNER_SESSION_DIR`) it registers nothing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
    EXTENSION_MANIFEST,
    PLUGIN_GUARD_WAIT_MS,
    PLUGIN_TOOL_WAIT_MS,
    PLUGIN_TOOLS_MAX,
    redact_values,
    secret_values,
    type BashGuardResponse,
    type PluginToolRequest,
    type PluginToolResponse,
    type PluginToolSpec,
    type SecretValue,
    type SessionView,
} from "@spinner/protocol";
import { read_env, type SpinnerEnv } from "./env.js";
import {
    guard_edit,
    refuse_approval_answer,
    refuse_branch_change,
    refuse_operator_bash,
    refuse_process_sweep,
    triggers_bash_guard,
} from "./guard.js";
import type {
    ExtensionAPI,
    ExtensionContext,
    ToolCallResult,
    ToolDefinition,
    ToolResultEvent,
    ToolResultPatch,
} from "./pi-api.js";
import { load_session_files, render_prompt_section } from "./prompt.js";
import { daemon_client, run_tool, schema_of, type DaemonClient, type Fetch } from "./tools.js";
import { run_shot_tool } from "./tools-shots.js";

export interface SpinnerExtensionOptions {
    env?: NodeJS.ProcessEnv;
    fetch?: Fetch;
    /** For tests: a tool's wait between polls of a daemon job. */
    job_poll_ms?: number;
}

/**
 * The factory pi calls, and waits for. `register` is the testable core; this reads the
 * real environment, then registers the plugins' tools from the session's view.
 */
export default async function spinner_extension(pi: ExtensionAPI): Promise<void> {
    const env = register(pi, {});
    if (env !== null) {
        await register_plugin_tools(pi, env, fetch);
    }
}

/**
 * The most tools the extension registers from one view: the daemon's bound per plugin
 * times the plugins it loads.
 */
const PLUGIN_TOOLS_REGISTERED_MAX = PLUGIN_TOOLS_MAX * 16;

/**
 * Registers the tools the plugins that are on give this agent's role, as the session's
 * view lists them when the agent loads. A tool is one call to the daemon, which asks the
 * plugin. A daemon that does not answer the view in time registers none: the agent then
 * works without them, and a reload asks again.
 */
export async function register_plugin_tools(
    pi: ExtensionAPI,
    env: SpinnerEnv,
    fetch_: Fetch,
): Promise<string[]> {
    const view = await session_view(env, fetch_);
    const tools = (view?.agent_seam?.tools ?? [])
        .filter((tool) => tool.roles.includes(env.role))
        .slice(0, PLUGIN_TOOLS_REGISTERED_MAX);
    for (const spec of tools) {
        pi.registerTool({
            name: spec.name,
            label: spec.name.replace(/_/g, " "),
            description: spec.description,
            promptSnippet: spec.description,
            parameters: schema_of(spec),
            async execute(_id, params) {
                const text = await run_plugin_tool(env, fetch_, spec, params);
                return { content: [{ type: "text", text }], details: undefined };
            },
        });
    }
    return tools.map((tool) => tool.name);
}

/** `POST /sessions/:dir/plugin-tool`. Throws the tool's sentence when it refused or failed. */
async function run_plugin_tool(
    env: SpinnerEnv,
    fetch_: Fetch,
    spec: PluginToolSpec,
    params: Record<string, unknown>,
): Promise<string> {
    // A tool's schema has strings and numbers; anything else a model sent is left out.
    const args: PluginToolRequest["args"] = {};
    for (const [name, value] of Object.entries(params)) {
        if (typeof value === "string" || typeof value === "number") {
            args[name] = value;
        }
    }
    const request: PluginToolRequest = { tool: spec.name, agent: env.agent, args };
    const url = `${env.daemon_url}/sessions/${encodeURIComponent(env.dir)}/plugin-tool`;
    const response = await fetch_(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(PLUGIN_TOOL_WAIT_MS),
    });
    if (!response.ok) {
        throw new Error(`${spec.name}: the daemon answered ${response.status}`);
    }
    // SAFETY: the route answers a `PluginToolResponse`.
    const body = (await response.json()) as PluginToolResponse;
    if (body.error === true) {
        throw new Error(body.text);
    }
    return body.text;
}

export function register(pi: ExtensionAPI, options: SpinnerExtensionOptions): SpinnerEnv | null {
    const env = read_env(options.env ?? process.env);
    if (env === null) {
        return null;
    }
    const fetch_ = options.fetch ?? fetch;
    let client: DaemonClient | null = null;
    const client_of = (): DaemonClient => {
        client ??= daemon_client(env, fetch_);
        return client;
    };

    // The triggers of the plugins' `bash` guards, as the last view that arrived had them.
    // A run whose view did not arrive keeps the triggers of the run before it.
    let triggers: string[] = [];
    // Private project library directory, if the session's project has one.
    let library_dir: string | null = null;
    const blocked = (ctx: ExtensionContext, reason: string): ToolCallResult => {
        if (ctx.hasUI) {
            ctx.ui.notify(reason, "warning");
        }
        return { block: true, reason };
    };
    /** The plugins' verdict on a command the base allows; the daemon is asked on a match. */
    const plugin_guard = (
        command: string,
        ctx: ExtensionContext,
    ): undefined | Promise<ToolCallResult | undefined> => {
        if (!triggers_bash_guard(triggers, command)) {
            return undefined;
        }
        return ask_bash_guard(env, fetch_, command).then((refusal) =>
            refusal === null ? undefined : blocked(ctx, refusal));
    };

    pi.on("before_agent_start", async (event) => {
        const view = await session_view(env, fetch_);
        if (view !== null) {
            triggers = (view.agent_seam?.bash_triggers ?? []).map((entry) => entry.trigger);
            library_dir = view.library?.source === "private" ? view.library.agent_path : null;
        }
        const files = load_session_files(env, view);
        event.systemPromptOptions.sections["spinner_session"] = render_prompt_section(env, files);
    });

    for (const spec of EXTENSION_MANIFEST.tools) {
        if (!spec.roles.includes(env.role)) {
            continue;
        }
        const tool: ToolDefinition = {
            name: spec.name,
            label: spec.name.replace(/_/g, " "),
            description: spec.description,
            promptSnippet: spec.description,
            parameters: schema_of(spec),
            async execute(_id, params, _signal, _on_update, ctx) {
                if (spec.name === "screenshot") {
                    const session = `/sessions/${encodeURIComponent(env.dir)}`;
                    // Only a model that is known to take no images gets the text alone.
                    const images = ctx.model === undefined || ctx.model.input.includes("image");
                    const content =
                        await run_shot_tool(params, client_of(), session, env.agent, images);
                    return { content, details: undefined };
                }
                const text = await run_tool(
                    spec,
                    params,
                    env,
                    client_of(),
                    options.job_poll_ms,
                );
                return { content: [{ type: "text", text }], details: undefined };
            },
        };
        pi.registerTool(tool);
    }

    // Dogfood #48: the agent inherits the operator's secrets; no tool result may carry their
    // values into the transcript pi records. The environment is read once, at load.
    const secrets = secret_values(process.env);
    pi.on("tool_result", (event) => redacted_result(event, secrets));

    pi.on("tool_call", (event, ctx) => {
        if (event.toolName === "bash") {
            const command = String(event.input["command"] ?? "");
            const sweep = refuse_process_sweep(command) ?? refuse_branch_change(command) ??
                refuse_approval_answer(command);
            if (sweep !== null) {
                return blocked(ctx, sweep);
            }
            if (env.role === "lead") {
                // The lead never posts to Slack, approves, lands or closes (MISSION.md
                // s014, Contracts); the operator does, in the UI or with `spinner`. GitHub
                // writes are refused too, unless the operator's settings give the lead full
                // GitHub access (`agents.github: full`).
                const reason = refuse_operator_bash(command, env.github);
                if (reason !== null) {
                    return blocked(ctx, reason);
                }
            }
            return plugin_guard(command, ctx);
        }
        if (event.toolName !== "edit" && event.toolName !== "write") {
            return undefined;
        }
        const path = event.input["path"];
        if (typeof path !== "string" || path.length === 0) {
            return undefined;
        }
        const verdict = guard_edit({
            path,
            cwd: ctx.cwd,
            session_dir: env.session_dir,
            library_dir,
            brief: read_or_empty(join(env.session_dir, "agents", env.agent, "BRIEF.md")),
            mission: read_or_empty(join(env.session_dir, "MISSION.md")),
        });
        if (verdict.allow) {
            return undefined;
        }
        if (ctx.hasUI) {
            ctx.ui.notify(verdict.reason, "warning");
        }
        return { block: true, reason: verdict.reason };
    });

    pi.registerCommand("spinner-reload", {
        description: "Reload context files, skills and extensions after a Spinner context edit",
        handler: async (_args, ctx) => {
            await ctx.reload();
        },
    });
    return env;
}

/** `GET /sessions/:dir` for the hosts; null when the daemon does not answer in time. */
async function session_view(env: SpinnerEnv, fetch_: Fetch): Promise<SessionView | null> {
    if (env.daemon_url.length === 0) {
        return null;
    }
    try {
        const response = await fetch_(`${env.daemon_url}/sessions/${encodeURIComponent(env.dir)}`, {
            signal: AbortSignal.timeout(2_000),
        });
        if (!response.ok) {
            return null;
        }
        const body = (await response.json()) as { session: SessionView };
        return body.session;
    } catch {
        return null;
    }
}

/**
 * `POST /sessions/:dir/bash-guard` for a command a plugin's trigger matched: the refusal,
 * or null when the command may run. The daemon has `PLUGIN_GUARD_WAIT_MS` to answer. A
 * daemon that does not answer refuses the command: a plugin asked to judge it, and a
 * command nobody judged does not pass as allowed.
 */
async function ask_bash_guard(
    env: SpinnerEnv,
    fetch_: Fetch,
    command: string,
): Promise<string | null> {
    const unanswered =
        "Spinner's daemon did not answer the check of this command, so it is refused. " +
        "Run it again; if it is refused again, tell the operator.";
    try {
        const url = `${env.daemon_url}/sessions/${encodeURIComponent(env.dir)}/bash-guard`;
        const response = await fetch_(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ command }),
            signal: AbortSignal.timeout(PLUGIN_GUARD_WAIT_MS),
        });
        if (!response.ok) {
            return unanswered;
        }
        // SAFETY: the route answers a `BashGuardResponse`.
        const body = (await response.json()) as BashGuardResponse;
        return body.refuse ?? null;
    } catch {
        return unanswered;
    }
}

function read_or_empty(path: string): string {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/**
 * The text parts of a tool result with the secret values replaced, or undefined when none
 * appears, so pi keeps the result as it was. A structured result is redacted through its
 * JSON text, since pi drops it when only `content` is replaced.
 */
export function redacted_result(
    event: ToolResultEvent,
    secrets: readonly SecretValue[],
): ToolResultPatch | undefined {
    if (secrets.length === 0) {
        return undefined;
    }
    let changed = false;
    const content = event.content.map((part) => {
        if (part.type !== "text") {
            return part;
        }
        const text = redact_values(part.text, secrets);
        changed ||= text !== part.text;
        return { ...part, text };
    });
    let structured = event.structuredContent;
    if (structured !== undefined) {
        const json = JSON.stringify(structured);
        const clean = redact_values(json, secrets);
        if (clean !== json) {
            changed = true;
            structured = JSON.parse(clean) as unknown;
        }
    }
    if (!changed) {
        return undefined;
    }
    return structured === undefined ? { content } : { content, structuredContent: structured };
}
