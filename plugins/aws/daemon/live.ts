// The live read: what is in a bound project's AWS account now. It reads and never changes
// anything. First the account check, as everywhere: a profile that answers another account,
// or whose sign-in ended, is answered as that, and no list is read. Then the cloud stack of
// each environment with its resources, and the kinds of `kinds.ts`. A resource of one of
// the project's own cloud stacks is left out of the kinds: it shows once, under its
// environment.
//
// Bounds:
//   every call is one `aws` process with `--profile`, `--region`, `--no-cli-pager` and
//     `--output json`, and none of the daemon's `AWS_*` variables (`cli.ts`);
//   at most `CALLS_AT_ONCE` (4) of them run at once;
//   a call may take `CALL_MS` (15 s); one that takes longer is stopped, and its kind says so;
//   a list is read to `LIVE_ITEMS_MAX` (50) entries, with the CLI's `--max-items`;
//   one read is at most 1 + 2 × 8 + 14 + 10 = 41 calls: the account, two per environment,
//     one per kind, and ECS's two more per cluster for five clusters;
//   a kind that fails is its own line with the reason; the others are read all the same;
//   an answer is kept: one younger than 30 s is answered again without a call, a refresh
//     reads again only past 10 s, and two asks at once share one read;
//   the store keeps the last answer of at most `LIVE_KEPT_MAX` (8) projects, each only
//     while it is under 64 KiB of JSON.
// What is kept holds no secret: a name or a detail that looks like one by the rule of the
// plan's outputs (`outputs.ts`) is replaced by a word, and no tag's value is read.
import type { PluginBlock, PluginContext, PluginJson } from "@spinner/protocol";
import { aws_block, stack_name, type AwsBinding } from "../protocol/aws.js";
import {
    LIVE_HIDDEN, LIVE_ITEMS_MAX, LIVE_KEPT_MAX, LIVE_KEPT_MS, LIVE_PROBLEM_CHARS_MAX,
    LIVE_REFRESH_MS, LIVE_TEXT_CHARS_MAX, type AwsLive, type AwsLiveEnvironment,
    type AwsLiveItem, type AwsLiveKind,
} from "../protocol/live.js";
import { stack_state } from "../protocol/plans.js";
import { last_line, sign_in_ended, type CliResult, type RunAws } from "./cli.js";
import {
    KINDS, STACKS_KIND, cut_short, entries_at, list_kind, type Ask, type Asked,
} from "./kinds.js";
import { looks_secret } from "./outputs.js";
import type { AwsState } from "./state.js";

const CALLS_AT_ONCE = 4;
/** How long one call may take. */
const CALL_MS_DEFAULT = 15_000;
const CALL_MS_MIN = 100;
const CALL_MS_MAX = 60_000;
/** The variable that sets it: for the tests and the proof, where one stand-in call hangs. */
export const LIVE_CALL_ENV = "SPINNER_AWS_LIVE_CALL_MS";

/** The CLI's words for a call the profile may not make; from memory of its messages. */
const DENIED = /AccessDenied|UnauthorizedOperation|not authorized|AuthorizationError/i;
/** The CLI's words for a cloud stack that does not exist, as `cloudformation.ts` reads them. */
const NO_STACK = /does not exist/i;

/** Why a call has no answer, in a few plain words. */
function problem_of(args: readonly string[], result: CliResult, call_ms: number): string {
    if (result.missing) {
        return "the AWS CLI is not installed";
    }
    if (result.timed_out) {
        return `AWS did not answer in ${Math.round(call_ms / 100) / 10} s`;
    }
    if (sign_in_ended(result.stderr)) {
        return "the sign-in ended while AWS was read";
    }
    if (DENIED.test(result.stderr)) {
        return `access denied: the profile may not run \`aws ${args.slice(0, 2).join(" ")}\``;
    }
    const line = last_line(result.stderr) || `aws ended with code ${result.code}`;
    return looks_secret("", line)
        ? "aws failed, and its message is not shown: it looks like it holds a secret"
        : line.slice(0, LIVE_PROBLEM_CHARS_MAX);
}

/** One read with the binding's profile and region named, bounded in time. */
async function call(
    run: RunAws,
    binding: Pick<AwsBinding, "profile" | "region">,
    args: readonly string[],
    call_ms: number,
): Promise<Asked> {
    const full = [...args, "--profile", binding.profile, "--region", binding.region,
        "--no-cli-pager", "--output", "json"];
    const result = await run(full, call_ms);
    if (result.code !== 0) {
        return { ok: false, problem: problem_of(args, result, call_ms) };
    }
    try {
        // SAFETY: `JSON.parse` answers JSON or throws.
        const json = (result.stdout.trim() === "" ? {} : JSON.parse(result.stdout)) as PluginJson;
        const is_block = typeof json === "object" && json !== null && !Array.isArray(json);
        return { ok: true, json: is_block ? json : {} };
    } catch {
        return { ok: false, problem: "aws answered something that is not JSON" };
    }
}

/**
 * Lets at most `max` pieces of work run at once; the others wait in the order they came.
 * A piece that ends hands its place to the first that waits.
 */
function limiter(max: number): <T>(work: () => Promise<T>) => Promise<T> {
    let running = 0;
    const waiting: (() => void)[] = [];
    return async (work) => {
        if (running >= max) {
            await new Promise<void>((resolve) => waiting.push(resolve));
        } else {
            running += 1;
        }
        try {
            return await work();
        } finally {
            const next = waiting.shift();
            if (next === undefined) {
                running -= 1;
            } else {
                next();
            }
        }
    };
}

/** A name, an id or a detail as it is kept: cut, and never one that looks like a secret. */
function shown(value: string): string {
    return looks_secret("", value) ? LIVE_HIDDEN : value.slice(0, LIVE_TEXT_CHARS_MAX);
}

function text(value: PluginJson | undefined): string {
    return typeof value === "string" ? value : "";
}

/**
 * One environment's cloud stack and what it holds: `cloudformation describe-stacks
 * --stack-name` (page `cloudformation/describe-stacks`: `Stacks[].StackStatus`), then
 * `cloudformation list-stack-resources` (page `cloudformation/list-stack-resources`:
 * `StackResourceSummaries[]` with `LogicalResourceId`, `PhysicalResourceId`,
 * `ResourceType`, `ResourceStatus`). A stack that does not exist is an answer.
 */
async function read_environment(
    ask: Ask,
    name: string,
    stack: string,
): Promise<{ environment: AwsLiveEnvironment; physical: string[] }> {
    const none = { name, stack, status: "", resources: [], more: false };
    const described = await ask(["cloudformation", "describe-stacks", "--stack-name", stack]);
    if (!described.ok) {
        const environment: AwsLiveEnvironment = NO_STACK.test(described.problem)
            ? { ...none, state: "none", problem: "" }
            : { ...none, state: "unknown", problem: described.problem };
        return { environment, physical: [] };
    }
    const status = text(entries_at(described.json, ["Stacks"])[0]?.["StackStatus"]);
    const state = stack_state(status);
    if (state === "none") {
        return { environment: { ...none, state, problem: "" }, physical: [] };
    }
    const listed = await ask(["cloudformation", "list-stack-resources", "--stack-name", stack,
        "--max-items", String(LIVE_ITEMS_MAX)]);
    if (!listed.ok) {
        const environment = { ...none, state, status, problem: listed.problem };
        return { environment, physical: [] };
    }
    const found = entries_at(listed.json, ["StackResourceSummaries"]).slice(0, LIVE_ITEMS_MAX);
    const resources = found.map((resource) => ({
        id: shown(text(resource["LogicalResourceId"])),
        type: text(resource["ResourceType"]).slice(0, LIVE_TEXT_CHARS_MAX),
        physical: shown(text(resource["PhysicalResourceId"])),
        status: text(resource["ResourceStatus"]).slice(0, LIVE_TEXT_CHARS_MAX),
    }));
    return {
        environment: {
            name, stack, state, status, resources, more: cut_short(listed.json), problem: "",
        },
        physical: found.map((resource) => text(resource["PhysicalResourceId"])),
    };
}

function shown_item(item: AwsLiveItem): AwsLiveItem {
    return {
        id: item.id.slice(0, LIVE_TEXT_CHARS_MAX),
        name: shown(item.name),
        state: item.state.slice(0, LIVE_TEXT_CHARS_MAX),
        detail: shown(item.detail),
    };
}

export class Live {
    private readonly call_ms: number;
    /** The read that runs for a project now: a second ask waits for its answer. */
    private readonly reading = new Map<string, Promise<AwsLive>>();

    constructor(
        private readonly ctx: PluginContext,
        private readonly state: AwsState,
    ) {
        const stated = Number.parseInt(ctx.env[LIVE_CALL_ENV] ?? "", 10);
        this.call_ms = Number.isFinite(stated)
            ? Math.min(CALL_MS_MAX, Math.max(CALL_MS_MIN, stated))
            : CALL_MS_DEFAULT;
    }

    /**
     * What is live in the project's account; null for a project that is not bound. A kept
     * answer of the same binding is answered while it is younger than 30 s, or than 10 s
     * for `fresh`, which is the operator's `Refresh`.
     */
    async read(project: string, fresh: boolean): Promise<AwsLive | null> {
        const binding = this.state.bindings.get(project);
        if (binding === null) {
            return null;
        }
        const kept = this.state.document.load().live.get(project);
        const same = kept !== undefined && kept.profile === binding.profile &&
            kept.account === binding.account && kept.region === binding.region;
        const age = same ? Date.now() - Date.parse(kept.time) : Number.NaN;
        if (same && age >= 0 && age < (fresh ? LIVE_REFRESH_MS : LIVE_KEPT_MS)) {
            return kept;
        }
        const running = this.reading.get(project);
        if (running !== undefined) {
            return running;
        }
        const started = this.read_now(project, binding)
            .finally(() => this.reading.delete(project));
        this.reading.set(project, started);
        return started;
    }

    private async read_now(project: string, binding: AwsBinding): Promise<AwsLive> {
        const { profile, account, region, kind } = binding;
        const sign_in = await this.state.check(project, binding);
        const head = { profile, account, region, kind, sign_in };
        if (sign_in.state !== "live") {
            return { ...head, time: "", environments: [], kinds: [] };
        }
        const limit = limiter(CALLS_AT_ONCE);
        const ask: Ask = (args) => limit(() => call(this.state.run, binding, args, this.call_ms));
        const detail = this.ctx.project(project);
        const block = aws_block(detail?.block, project);
        // A block with a problem names no environment the plugin acts on: the project's
        // page says the problem, and this view shows the account's kinds without them.
        const named = (detail?.problems ?? []).length > 0 ? [] : block.environments;
        const [own, listed] = await Promise.all([
            Promise.all(named.map(({ name }) =>
                read_environment(ask, name, stack_name(block, name)))),
            Promise.all(KINDS.map(async (entry) => (
                { entry, found: await list_kind(entry, ask) }
            ))),
        ]);
        const stacks = new Set(named.map(({ name }) => stack_name(block, name)));
        const physical = new Set(own.flatMap((entry) => entry.physical));
        const kinds = listed.map(({ entry, found }): AwsLiveKind => {
            const { id, label, global } = entry;
            if (!found.ok) {
                return { id, label, global, items: [], more: false, problem: found.problem };
            }
            const others = found.items.filter((item) =>
                id === STACKS_KIND ? !stacks.has(item.id) : !physical.has(item.id));
            return {
                id, label, global, items: others.map(shown_item), more: found.more, problem: "",
            };
        });
        const live: AwsLive = {
            ...head, time: new Date().toISOString(),
            environments: own.map((entry) => entry.environment), kinds,
        };
        this.keep(project, live);
        return live;
    }

    /** Keeps an answer as the project's newest; past `LIVE_KEPT_MAX` the oldest leaves. */
    private keep(project: string, live: AwsLive): void {
        const kept = this.state.document.load().live;
        kept.delete(project);
        kept.set(project, live);
        for (const oldest of [...kept.keys()].slice(0, Math.max(0, kept.size - LIVE_KEPT_MAX))) {
            kept.delete(oldest);
        }
        try {
            this.state.document.save();
        } catch (error) {
            // The answer is held and shown all the same; only a restart forgets it.
            this.ctx.log(`aws: ${project}: the live read was not stored: ` +
                (error instanceof Error ? error.message : String(error)));
        }
    }
}

/** What the route answers: the read, or that the project is not bound. */
export function live_body(live: AwsLive | null): PluginBlock {
    return live ?? { bound: false };
}
