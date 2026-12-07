#!/usr/bin/env node
// A stand-in for `pi --mode rpc` in tests: the same JSONL framing and record shapes as pi's
// docs/rpc.md and docs/json.md, with no model behind it. A `prompt` records the user's
// message and answers with a fixed text run. During a run a `prompt` is refused unless it
// carries `streamingBehavior`, as pi does: `steer` records the text, `followUp` runs it once
// the run settled. `steer` and `abort` are acknowledged; `get_state` and
// `get_available_models` return canned data. A `prompt` with `images` echoes
// `[<n> image(s) of <m> bytes]` after its
// text, so a test can see that the images arrived. `set_model` takes the two models
// `get_available_models` lists and refuses any other with pi's error; `set_thinking_level`
// takes any level. A `prompt` of `ask confirm`, `ask select`, `ask input` or `ask two` writes
// an `extension_ui_request` (two confirms for `two`) and keeps the run open until each
// `extension_ui_response` arrived; its answer text echoes the responses. `ask widget` writes
// a `setWidget` and a `notify` and settles at once. `compact` is refused before the first
// run ("Nothing to compact"); after one it takes 300 ms between `compaction_start` and
// `compaction_end`, and a `prompt` in that time is refused as pi refuses it. It records its
// argv in FAKE_PI_ARGS_FILE
// when that is set, so a test can check the flags the daemon passed. Exits when stdin closes.
// With FAKE_PI_ENV_FILE and FAKE_PI_ENV_PREFIXES (a comma-separated list) set, each start
// appends one JSON line to the file: the agent, its session directory, and every variable
// of its own environment whose name starts with one of the prefixes.
// `update --help` and `update --models` stand in for pi's catalog refresh: FAKE_PI_CATALOG_FILE
// names a JSON file (`Catalog` below) that says what `get_available_models` answers, what a
// refresh makes it answer, and whether the refresh fails, hangs or is unknown to this pi.
// A `prompt` of `read-skill <path>` makes one `read` tool call of that path: the two tool
// events, and the call in the session file under `--session-dir`, with one id in both.
// `install <source>`, `remove <source>` and `list` stand in for pi's package commands on the
// `settings.json` of PI_CODING_AGENT_DIR, which must be set: an `npm:<name>` source gets a
// directory under `npm/node_modules` with one skill and one extension, a source with `fail`
// in it fails as npm does, and `list` prints what pi prints.
// A `prompt` of `hold-bash <script>` makes one `bash` tool call that runs the script in a
// real shell below this process, as pi's bash tool does: a `tool_execution_update` when
// the shell writes, the end and the run's end when the shell exits. An abort, or the end
// of stdin, ends the shell's process group, as pi's own abort does.
// A model call can fail the way pi reports it (docs/json.md, "Retry events"): an assistant
// message with `stopReason: "error"`, empty `content` and an `errorMessage`, then
// `auto_retry_start`, a wait, and the next try in a new low-level run; after
// FAKE_PI_RETRIES tries (3) `auto_retry_end` with `success: false`, and the run settles.
// A `prompt` of `outage <n>` makes the next n model calls fail with a rate limit, so a
// small n ends in an answer and a large one in pi giving up, and the calls left over fail
// in the next run. `bad-request` fails one call with an error pi does not try again.
// While the file FAKE_PI_OUTAGE_FILE names exists, every model call fails with its text.
// FAKE_PI_RETRY_MS is the wait between tries (20).
// Plain TypeScript that Node 24 runs directly, like the UI's fixture server.
import { spawn } from "node:child_process";
import {
    appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

interface Command {
    id?: string;
    type: string;
    /** Of an `extension_ui_response`. */
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
    message?: string;
    streamingBehavior?: "steer" | "followUp";
    provider?: string;
    modelId?: string;
    images?: { type: string; data: string; mimeType: string }[];
}

const args_file = process.env["FAKE_PI_ARGS_FILE"];
if (args_file !== undefined && args_file !== "") {
    const spinner_env = Object.fromEntries(
        Object.entries(process.env).filter(
            ([key]) => key.startsWith("SPINNER_") || key.startsWith("PI_"),
        ),
    );
    writeFileSync(
        args_file,
        JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: spinner_env }),
    );
}

const env_file = process.env["FAKE_PI_ENV_FILE"] ?? "";
const env_prefixes = (process.env["FAKE_PI_ENV_PREFIXES"] ?? "").split(",")
    .filter((prefix) => prefix !== "");
if (env_file !== "" && env_prefixes.length > 0) {
    const reported = Object.fromEntries(
        Object.entries(process.env).filter(
            ([key]) => env_prefixes.some((prefix) => key.startsWith(prefix)),
        ),
    );
    const agent = process.env["SPINNER_AGENT"] ?? "";
    const session_dir = process.env["SPINNER_SESSION_DIR"] ?? "";
    appendFileSync(env_file, `${JSON.stringify({ agent, session_dir, env: reported })}\n`);
}

interface CatalogModel {
    provider: string;
    id: string;
    name?: string;
    contextWindow: number;
    reasoning: boolean;
}

interface Catalog {
    /** What `get_available_models` answers; the two canned models when absent. */
    models?: CatalogModel[];
    /** What `models` becomes when `update --models` succeeds. */
    next?: CatalogModel[];
    /** `fail` exits 1, `hang` never exits, `unknown` is a pi whose help names no `--models`. */
    update?: "fail" | "hang" | "unknown";
}

const CANNED_MODELS: CatalogModel[] = [
    { provider: "anthropic", id: "claude-x", contextWindow: 2000, reasoning: true },
    { provider: "openai", id: "gpt-y", contextWindow: 1000, reasoning: false },
];
const catalog_file = process.env["FAKE_PI_CATALOG_FILE"] ?? "";

function read_catalog(): Catalog {
    if (catalog_file === "" || !existsSync(catalog_file)) {
        return {};
    }
    return JSON.parse(readFileSync(catalog_file, "utf8")) as Catalog;
}

/** `pi update …`: the help, or the catalog refresh as the catalog file says it ends. */
function update(args: string[]): void {
    const catalog = read_catalog();
    if (args.includes("--help")) {
        const models = "  --models  Refresh model catalogs only\n";
        const known = catalog.update === "unknown" ? "" : models;
        process.stdout.write(`Usage: pi update\n  --self  Update pi only\n${known}`);
        process.exit(0);
    }
    if (catalog.update === "hang") {
        setInterval(() => undefined, 60_000);
        return;
    }
    if (catalog.update === "fail") {
        process.stderr.write("Error: the catalog site did not answer\n");
        process.exit(1);
    }
    if (catalog.next !== undefined) {
        writeFileSync(catalog_file, JSON.stringify({ models: catalog.next }));
    }
    process.stdout.write("Model catalogs refreshed\n");
    process.exit(0);
}

/** The errors the next model calls fail with, oldest first: `outage <n>`, `bad-request`. */
const failures: string[] = [];
const outage_file = process.env["FAKE_PI_OUTAGE_FILE"] ?? "";
const RETRIES = Number(process.env["FAKE_PI_RETRIES"] ?? "3");
const RETRY_MS = Number(process.env["FAKE_PI_RETRY_MS"] ?? "20");
const RATE_LIMITED = '429 {"type":"error","error":{"type":"rate_limit_error","message":'
    + '"Too many requests; try again later."},"retry_after_seconds":36}';
const BAD_REQUEST = '400 {"type":"error","error":{"type":"invalid_request_error","message":'
    + '"messages: text content blocks must be non-empty"}}';
/** The errors pi tries again: a rate limit, an overload, a 5xx, a lost connection. */
const PASSING = /\b(429|5\d\d)\b|rate.?limit|overloaded|ECONNRESET|ENOTFOUND|timed out/i;
/** The try pi waits for (`auto_retry_start`), or 0. */
let retrying = 0;

/** `bad-request` and `outage <n>`: the failures of the model calls to come. */
function plan_failures(prompt: string): void {
    if (prompt === "bad-request") {
        failures.push(BAD_REQUEST);
    }
    const outage = /^outage (\d+)$/.exec(prompt);
    for (let count = Number(outage?.[1] ?? 0); count > 0; count -= 1) {
        failures.push(RATE_LIMITED);
    }
}

/** What the next model call fails with, or null when it answers. */
function next_failure(): string | null {
    if (outage_file !== "" && existsSync(outage_file)) {
        const text = readFileSync(outage_file, "utf8").trim();
        return text === "" ? RATE_LIMITED : text;
    }
    return failures.shift() ?? null;
}

const out = (record: unknown): void => {
    process.stdout.write(`${JSON.stringify(record)}\n`);
};
const respond = (command: Command, data: unknown): void =>
    out({ id: command.id, type: "response", command: command.type, success: true, data });
const refuse = (command: Command, error: string): void =>
    out({ id: command.id, type: "response", command: command.type, success: false, error });

let running = false;
/** Bumps when a run is aborted, so a `slow` timer does not finish a run that already ended. */
let generation = 0;
const aborts_file = process.env["FAKE_PI_ABORTS_FILE"];
/** True between `compaction_start` and `compaction_end`. */
let compacting = false;
/** Runs finished; a compaction needs one, as pi needs something to summarise. */
let runs = 0;
/**
 * Steers received, and `(compact)` for each compact; a `prompt` of `steers?` echoes them, so a
 * test can see what arrived.
 */
const steers: string[] = [];

/** Dialogs this fake asked and has no answer to yet, with the text of the run they hold. */
const asked = new Map<string, string>();
const answers: string[] = [];

const DIALOGS: Record<string, Record<string, unknown>[]> = {
    confirm: [{ method: "confirm", title: "damage-control: rm", message: "Allow this once?" }],
    select: [{ method: "select", title: "Pick one", options: ["red", "green"] }],
    input: [{ method: "input", title: "Name it", placeholder: "a name" }],
    two: [
        { method: "confirm", title: "first", message: "one?" },
        { method: "confirm", title: "second", message: "two?" },
    ],
};

/** Starts a run that waits on the dialogs of `kind`; false when `kind` names none. */
function ask(kind: string, text: string): boolean {
    if (kind === "widget") {
        out({ type: "extension_ui_request", id: "w-1", method: "setWidget", widgetKey: "k" });
        out({ type: "extension_ui_request", id: "n-1", method: "notify", message: "blocked",
            notifyType: "warning" });
        return false;
    }
    const dialogs = DIALOGS[kind];
    if (dialogs === undefined) {
        return false;
    }
    running = true;
    out({ type: "agent_start" });
    said(text);
    dialogs.forEach((dialog, index) => {
        const id = `ui-${kind}-${index + 1}`;
        asked.set(id, text);
        out({ type: "extension_ui_request", id, ...dialog });
    });
    return true;
}

function answered(command: Command): void {
    const text = asked.get(command.id ?? "");
    if (text === undefined) {
        return;
    }
    asked.delete(command.id ?? "");
    const { id, value, confirmed, cancelled } = command;
    answers.push(JSON.stringify({ id, value, confirmed, cancelled }));
    if (asked.size === 0) {
        finish(`${text} -> ${answers.splice(0).join(" ")}`);
    }
}

function handle(command: Command): void {
    switch (command.type) {
        case "extension_ui_response":
            answered(command);
            return;
        case "get_state":
            respond(command, {
                sessionId: "fake-session",
                thinkingLevel: "off",
                isStreaming: running,
                isCompacting: false,
                steeringMode: "one-at-a-time",
                followUpMode: "one-at-a-time",
                autoCompactionEnabled: true,
                messageCount: 0,
                pendingMessageCount: 0,
            });
            return;
        case "get_available_models":
            respond(command, { models: read_catalog().models ?? CANNED_MODELS });
            return;
        case "prompt":
            if (compacting) {
                refuse(
                    command,
                    "Cannot submit a prompt while compaction is in progress. " +
                        "Wait for compaction to finish and retry.",
                );
                return;
            }
            if (command.message === "fail") {
                refuse(command, "no");
                return;
            }
            if (command.message === "exit") {
                // A pi that dies mid-review (the swarm reads `failed` from the exit).
                respond(command, { disposition: "started" });
                setTimeout(() => process.exit(0), 50);
                return;
            }
            if (command.message?.startsWith("/") === true) {
                // An extension command runs at once and starts no run, as pi does.
                respond(command, { disposition: "handled" });
                return;
            }
            if (running) {
                queue(command);
                return;
            }
            respond(command, { disposition: "started" });
            if (
                command.message === "hold" ||
                command.message === "hold-model" ||
                command.message?.includes("the model call stalled") === true
            ) {
                // Stays in a turn until abort, with no events, so a test can see a hung call.
                running = true;
                generation += 1;
                out({ type: "agent_start" });
                said(command.message);
                return;
            }
            if (command.message === "hold-tool") {
                running = true;
                generation += 1;
                out({ type: "agent_start" });
                out({
                    type: "tool_execution_start",
                    toolCallId: "tool-1",
                    toolName: "bash",
                    args: { command: "sleep 3600" },
                });
                return;
            }
            if (command.message?.startsWith("hold-bash ") === true) {
                hold_bash(command.message.slice("hold-bash ".length));
                return;
            }
            if (command.message?.startsWith("read-skill ") === true) {
                running = true;
                generation += 1;
                out({ type: "agent_start" });
                said(command.message);
                read_file(command.message.slice("read-skill ".length).trim());
                finish(command.message);
                return;
            }
            if (command.message?.startsWith("ask ") === true) {
                if (ask(command.message.slice(4), command.message)) {
                    return;
                }
            }
            plan_failures(command.message ?? "");
            run(`${command.message ?? ""}${images_suffix(command)}`);
            return;
        case "steer":
            steers.push(command.message ?? "");
            respond(command, { disposition: "queued" });
            return;
        case "get_commands":
            respond(command, {
                commands: [
                    {
                        name: "spinner-reload",
                        description: "Reload context",
                        source: "extension",
                        sourceInfo: { path: "/fake/ext.ts" },
                    },
                ],
            });
            return;
        case "abort":
            respond(command, undefined);
            if (aborts_file !== undefined && aborts_file !== "") {
                appendFileSync(aborts_file, "abort\n");
            }
            if (running) {
                generation += 1;
                running = false;
                asked.clear();
                end_shells();
                if (retrying > 0) {
                    const finalError = "Retry cancelled";
                    out({ type: "auto_retry_end", success: false, attempt: retrying, finalError });
                    retrying = 0;
                }
                out({ type: "agent_end", messages: [], willRetry: false });
                out({ type: "agent_settled", aborted: true });
            }
            return;
        case "set_model": {
            const model = `${command.provider ?? ""}/${command.modelId ?? ""}`;
            if (model !== "anthropic/claude-x" && model !== "openai/gpt-y") {
                refuse(command, `Model not found: ${model}`);
                return;
            }
            respond(command, { provider: command.provider, id: command.modelId });
            return;
        }
        case "set_thinking_level":
            respond(command, undefined);
            return;
        case "compact": {
            if (runs === 0) {
                out({ type: "compaction_start", reason: "manual" });
                const errorMessage = "Compaction failed: Nothing to compact (session too small)";
                out({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false,
                    errorMessage });
                refuse(command, "Nothing to compact (session too small)");
                return;
            }
            steers.push("(compact)");
            compacting = true;
            out({ type: "compaction_start", reason: "manual" });
            const result = { summary: "compacted", firstKeptEntryId: "x", tokensBefore: 9000,
                estimatedTokensAfter: 1200 };
            setTimeout(() => {
                compacting = false;
                out({ type: "compaction_end", reason: "manual", result, aborted: false,
                    willRetry: false });
                respond(command, result);
            }, 300);
            return;
        }
        default:
            refuse(command, "unknown");
    }
}

/** Texts that wait for the run to settle (`streamingBehavior: "followUp"`). */
const follow_ups: string[] = [];

/** A `prompt` during a run: queued by its `streamingBehavior`, refused without one. */
function queue(command: Command): void {
    if (command.streamingBehavior === undefined) {
        refuse(command, "Agent is already processing. Specify streamingBehavior.");
        return;
    }
    const text = `${command.message ?? ""}${images_suffix(command)}`;
    (command.streamingBehavior === "steer" ? steers : follow_ups).push(text);
    respond(command, { disposition: "queued" });
    // pi says so each time a message is queued for the running turn.
    out({ type: "queue_update", steering: [text], followUp: [] });
}

/** ` [n image(s) of m bytes]` when the command carries images, else nothing. */
function images_suffix(command: Command): string {
    const images = command.images ?? [];
    if (images.length === 0) {
        return "";
    }
    const bytes = images.reduce((sum, image) => sum + Buffer.from(image.data, "base64").length, 0);
    return ` [${images.length} image(s) of ${bytes} bytes]`;
}

/**
 * A prompt that starts with `slow` keeps the run open for 400 ms before it settles, so a
 * test can steer a busy agent; every other prompt settles at once.
 */
function run(text: string): void {
    const gen = ++generation;
    running = true;
    out({ type: "agent_start" });
    said(text);
    if (text.startsWith("slow")) {
        setTimeout(() => {
            if (gen === generation) {
                finish(text);
            }
        }, 400);
        return;
    }
    model_call(text, 0);
}

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

/**
 * One model call of a run after `attempt` failed ones: it answers, or it fails. pi tries
 * a failure that may pass again after a wait, up to `RETRIES` times; then, and for an
 * error it does not try again, the run settles with no answer.
 */
function model_call(text: string, attempt: number): void {
    const error = next_failure();
    if (error === null) {
        finish(text, attempt);
        return;
    }
    const again = PASSING.test(error) && attempt < RETRIES;
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: NO_COST };
    const message = {
        role: "assistant", content: [], api: "fake", provider: "fake", model: "fake", usage,
        stopReason: "error", errorMessage: error, timestamp: Date.now(),
    };
    out({ type: "turn_start" });
    out({ type: "message_start", message });
    out({ type: "message_end", message });
    out({ type: "turn_end", message, toolResults: [] });
    out({ type: "agent_end", messages: [message], willRetry: again });
    if (!again) {
        if (attempt > 0) {
            out({ type: "auto_retry_end", success: false, attempt, finalError: error });
        }
        settled();
        return;
    }
    retrying = attempt + 1;
    out({
        type: "auto_retry_start", attempt: retrying, maxAttempts: RETRIES, delayMs: RETRY_MS,
        errorMessage: error,
    });
    const gen = generation;
    setTimeout(() => {
        if (gen === generation) {
            out({ type: "agent_start" });
            model_call(text, attempt + 1);
        }
    }, RETRY_MS);
}

/** The run is over and pi does nothing more by itself; a waiting follow-up starts. */
function settled(): void {
    out({ type: "agent_settled", aborted: false });
    running = false;
    retrying = 0;
    runs += 1;
    const next = follow_ups.shift();
    if (next !== undefined) {
        run(next);
    }
}

/** The value of a flag of the command line, or null. */
function flag(name: string): string | null {
    const at = process.argv.indexOf(name);
    return at === -1 ? null : process.argv[at + 1] ?? null;
}

let reads = 0;

/**
 * A `read` tool call as pi makes one: the start and the end in the event stream, and the
 * assistant message with the `toolCall` part in the session file (`--session-dir`,
 * `--session-id`), with the same id in both, as pi's docs/session-format.md has it.
 */
function read_file(path: string): void {
    reads += 1;
    const id = `call_${process.pid}_${reads}`;
    const dir = flag("--session-dir");
    if (dir !== null) {
        const call = { type: "toolCall", id, name: "read", arguments: { path } };
        const message = { role: "assistant", content: [call], timestamp: Date.now() };
        const entry = {
            type: "message", id: `e${process.pid}${reads}`, parentId: null,
            timestamp: new Date().toISOString(), message,
        };
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `${flag("--session-id") ?? "fake"}.jsonl`);
        appendFileSync(file, `${JSON.stringify(entry)}\n`);
    }
    out({ type: "tool_execution_start", toolCallId: id, toolName: "read", args: { path } });
    const result = { content: [{ type: "text", text: "(the file)" }] };
    out({ type: "tool_execution_end", toolCallId: id, toolName: "read", result, isError: false });
}

/** The process groups of the shells that `hold-bash` calls still run. */
const shells = new Set<number>();

/** Ends every running shell with its children, as pi does for an aborted bash call. */
function end_shells(): void {
    for (const pid of shells) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // The group is gone already.
        }
    }
    shells.clear();
}

/** A `bash` call that runs `script` in a real shell and stays open until the shell exits. */
function hold_bash(script: string): void {
    const gen = ++generation;
    running = true;
    reads += 1;
    const call = {
        toolCallId: `call_${process.pid}_${reads}`, toolName: "bash", args: { command: script },
    };
    out({ type: "agent_start" });
    out({ type: "tool_execution_start", ...call });
    const child = spawn("/bin/sh", ["-c", script], {
        detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const pid = child.pid;
    if (pid !== undefined) {
        shells.add(pid);
    }
    const wrote = (): void => {
        out({ type: "tool_execution_update", ...call, partialResult: { content: [] } });
    };
    child.stdout.on("data", wrote);
    child.stderr.on("data", wrote);
    child.once("exit", (code, signal) => {
        if (pid !== undefined) {
            shells.delete(pid);
        }
        if (gen !== generation) {
            return;
        }
        const text = `exit ${code ?? "none"}, signal ${signal ?? "none"}`;
        const result = { content: [{ type: "text", text }] };
        out({ type: "tool_execution_end", ...call, result, isError: code !== 0 });
        finish(`hold-bash: ${text}`);
    });
}

/** The user's message as pi records it when a run takes it: a start and an end. */
function said(text: string): void {
    const message = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
    out({ type: "message_start", message });
    out({ type: "message_end", message });
}

/** The answer of a run, after `retried` failed tries of its model call. */
function finish(text: string, retried = 0): void {
    const echoed = text === "steers?" ? `steers: ${JSON.stringify(steers)}` : text;
    const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: NO_COST };
    const message = {
        role: "assistant",
        content: [{ type: "text", text: `echo: ${echoed}` }],
        api: "fake",
        provider: "fake",
        model: "fake",
        usage,
        stopReason: "stop",
        timestamp: Date.now(),
    };
    out({ type: "turn_start" });
    out({ type: "message_start", message });
    const delta = { type: "text_delta", contentIndex: 0, delta: `echo: ${echoed}` };
    out({ type: "message_update", usage, assistantMessageEvent: delta });
    out({ type: "message_end", message });
    if (retried > 0) {
        out({ type: "auto_retry_end", success: true, attempt: retried });
    }
    out({ type: "turn_end", message, toolResults: [] });
    out({ type: "agent_end", messages: [message], willRetry: false });
    settled();
}

function serve(): void {
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
        buffer += chunk;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.trim().length > 0) {
                handle(JSON.parse(line) as Command);
            }
            newline = buffer.indexOf("\n");
        }
    });
    process.stdin.on("end", () => {
        end_shells();
        process.exit(0);
    });
}

type PackageEntry = string | { source: string };

function package_source(entry: PackageEntry): string {
    return typeof entry === "string" ? entry : entry.source;
}

/** `pi install|remove|list`: the `packages` list of the settings, and an npm stand-in. */
function packages(verb: string, source: string | undefined): void {
    const config = process.env["PI_CODING_AGENT_DIR"] ?? "";
    if (config === "") {
        process.stderr.write("fake pi: PI_CODING_AGENT_DIR must be set for a package command\n");
        process.exit(2);
    }
    const path = join(config, "settings.json");
    const settings = (existsSync(path)
        ? JSON.parse(readFileSync(path, "utf8"))
        : {}) as { packages?: PackageEntry[] };
    const listed = settings.packages ?? [];
    if (verb === "list") {
        const lines = listed.map((entry) => {
            const filtered = typeof entry === "string" ? "" : " (filtered)";
            return `  ${package_source(entry)}${filtered}`;
        });
        const text = lines.length === 0
            ? "No packages installed."
            : ["User packages:", ...lines].join("\n");
        process.stdout.write(`${text}\n`);
        process.exit(0);
    }
    if (source === undefined || source.includes("fail")) {
        process.stderr.write(`npm error 404 Not Found: ${source ?? ""}\n`);
        process.exit(1);
    }
    const name = source.startsWith("npm:") ? source.slice(4).replace(/(?<=.)@[^@/]+$/, "") : null;
    const root = name === null ? null : join(config, "npm", "node_modules", name);
    if (verb === "install") {
        process.stdout.write(`Installing ${source}...\n`);
        if (root !== null) {
            const skill = join(root, "skills", "package-notes");
            mkdirSync(skill, { recursive: true });
            mkdirSync(join(root, "extensions"), { recursive: true });
            writeFileSync(join(root, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
            writeFileSync(join(root, "extensions", "index.ts"), "export default () => {};\n");
            writeFileSync(
                join(skill, "SKILL.md"),
                "---\nname: package-notes\ndescription: Notes that a package carries.\n---\n",
            );
        }
        if (!listed.some((entry) => package_source(entry) === source)) {
            settings.packages = [...listed, source];
        }
        writeFileSync(path, JSON.stringify(settings, null, 2));
        process.stdout.write(`Installed ${source}\n`);
        process.exit(0);
    }
    if (!listed.some((entry) => package_source(entry) === source)) {
        process.stderr.write(`No matching package found for ${source}\n`);
        process.exit(1);
    }
    settings.packages = listed.filter((entry) => package_source(entry) !== source);
    writeFileSync(path, JSON.stringify(settings, null, 2));
    if (root !== null) {
        rmSync(root, { recursive: true, force: true });
    }
    process.stdout.write(`Removed ${source}\n`);
    process.exit(0);
}

const PACKAGE_VERBS = ["install", "remove", "list"];

if (process.argv[2] === "update") {
    update(process.argv.slice(3));
} else if (PACKAGE_VERBS.includes(process.argv[2] ?? "")) {
    packages(process.argv[2] ?? "", process.argv[3]);
} else {
    serve();
}
