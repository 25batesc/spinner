// The live read: what matters for a bound project in its AWS account now. It reads and
// never changes anything. First the account check, as everywhere: a profile that answers
// another account, or whose sign-in ended, is answered as that, and nothing is read. Then
// the default read asks only for what the group shows by default: the cloud stack of each
// environment, and the kinds that hold a pinned thing. The whole account, every kind of
// `kinds.ts`, is read only when the operator asks for it. A resource of one of the
// project's own cloud stacks is left out of the kinds: it shows once, under its
// environment.
//
// Bounds:
//   every call is one `aws` process with `--profile`, `--region`, `--no-cli-pager` and
//     `--output json`, and none of the daemon's `AWS_*` variables (`cli.ts`);
//   at most `CALLS_AT_ONCE` (4) of them run at once for a project;
//   a call may take `CALL_MS` (15 s); one that takes longer is stopped, and its row says so;
//   a list is read to `LIVE_ITEMS_MAX` (50) entries, with the CLI's `--max-items`;
//   a default read is the account, one call per environment, and one per kind that holds
//     a pin (ECS: one, and two per cluster for five clusters). A cloud stack's resources
//     are one call more, and only when the stack changed since they were read or is not
//     settled well: CloudFormation changes a resource's status only while the stack
//     changes, and then the stack's status or the time of its last change differs;
//   a whole-account read is at most 1 + 2 × 8 + 14 + 10 = 41 calls: the account, two per
//     environment, one per kind, and ECS's two more per cluster for five clusters;
//   a kind that fails is its own line with the reason; the others are read all the same;
//   an answer is kept: one younger than 30 s is answered again without a call, a refresh
//     reads again only past 10 s, and two asks at once share one read;
//   the store keeps the last default answer of at most `LIVE_KEPT_MAX` (8) projects, each
//     only while it is under 64 KiB of JSON, and at most `PINS_MAX` (24) pins of a project;
//     the whole account's last answer is held for as many projects, and never written.
// What is kept holds no secret: a name or a detail that looks like one by the rule of the
// plan's outputs (`outputs.ts`) is replaced by a word, and no tag's value is read.
import type { PluginBlock, PluginContext, PluginJson } from "@spinner/protocol";
import { aws_block, stack_name, type AwsBinding } from "../protocol/aws.js";
import {
    LIVE_HIDDEN, LIVE_ITEMS_MAX, LIVE_KEPT_MAX, LIVE_KEPT_MS, LIVE_PROBLEM_CHARS_MAX,
    LIVE_REFRESH_MS, LIVE_TEXT_CHARS_MAX, PINS_MAX, type AwsLive, type AwsLiveAll,
    type AwsLiveEnvironment, type AwsLiveItem, type AwsLiveKind, type AwsLivePinned,
    type AwsPin,
} from "../protocol/live.js";
import { stack_state } from "../protocol/plans.js";
import { last_line, sign_in_ended, type CliResult, type RunAws } from "./cli.js";
import {
    KINDS, STACKS_KIND, cut_short, entries_at, list_kind, type Ask, type Asked, type Listed,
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
 * --stack-name` (page `cloudformation/describe-stacks`: `Stacks[]` with `StackStatus`,
 * `CreationTime` and, for a stack that was updated, `LastUpdatedTime`), then
 * `cloudformation list-stack-resources` (page `cloudformation/list-stack-resources`:
 * `StackResourceSummaries[]` with `LogicalResourceId`, `PhysicalResourceId`,
 * `ResourceType`, `ResourceStatus`). A stack that does not exist is an answer. The
 * resources of `before`, the last read, are answered again without the second call while
 * the stack is settled well and has the status and the time of its last change of then.
 */
async function read_environment(
    ask: Ask,
    named: Pick<AwsLiveEnvironment, "name" | "protected" | "stack">,
    before: AwsLiveEnvironment | undefined,
): Promise<AwsLiveEnvironment> {
    const { stack } = named;
    const none = { ...named, status: "", changed: "", resources: [], more: false };
    const described = await ask(["cloudformation", "describe-stacks", "--stack-name", stack]);
    if (!described.ok) {
        return NO_STACK.test(described.problem)
            ? { ...none, state: "none", problem: "" }
            : { ...none, state: "unknown", problem: described.problem };
    }
    const found = entries_at(described.json, ["Stacks"])[0];
    const status = text(found?.["StackStatus"]);
    const changed = text(found?.["LastUpdatedTime"]) || text(found?.["CreationTime"]);
    const state = stack_state(status);
    if (state === "none") {
        return { ...none, state, problem: "" };
    }
    if (state === "ok" && changed !== "" && before?.stack === stack &&
        before.status === status && before.changed === changed && before.problem === "") {
        return { ...before, ...named };
    }
    const listed = await ask(["cloudformation", "list-stack-resources", "--stack-name", stack,
        "--max-items", String(LIVE_ITEMS_MAX)]);
    if (!listed.ok) {
        return { ...none, state, status, changed, problem: listed.problem };
    }
    const resources = entries_at(listed.json, ["StackResourceSummaries"])
        .slice(0, LIVE_ITEMS_MAX).map((resource) => ({
            id: shown(text(resource["LogicalResourceId"])),
            type: text(resource["ResourceType"]).slice(0, LIVE_TEXT_CHARS_MAX),
            physical: shown(text(resource["PhysicalResourceId"])),
            status: text(resource["ResourceStatus"]).slice(0, LIVE_TEXT_CHARS_MAX),
        }));
    return {
        ...named, state, status, changed, resources, more: cut_short(listed.json), problem: "",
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

/** A kind's rows as they are kept, or why it could not be read. */
function shown_rows(found: Listed): Listed {
    return found.ok ? { ...found, items: found.items.map(shown_item) } : found;
}

/** A pinned thing as its kind's read found it; `found` is undefined for a kind that left. */
function pinned_row(pin: AwsPin, word: string, found: Listed | undefined): AwsLivePinned {
    const gone = { ...pin, word, found: false, state: "", detail: "", problem: "" };
    if (found === undefined) {
        return gone;
    }
    if (!found.ok) {
        return { ...gone, problem: found.problem };
    }
    const item = found.items.find((entry) => entry.id === pin.id);
    return item === undefined ? gone : { ...gone, ...item, found: true };
}

/** What `read` is asked for. */
export interface LiveAsk {
    /** The operator's `Refresh`: the kept answer counts only while it is under 10 s old. */
    fresh: boolean;
    /** With the whole account, which he opened. */
    all: boolean;
}

type Bound = Pick<AwsBinding, "profile" | "account" | "region">;

function same_binding(read: Bound, binding: Bound): boolean {
    return read.profile === binding.profile && read.account === binding.account &&
        read.region === binding.region;
}

/** True for a time of a read that is younger than `ms`; an empty time is no read. */
function younger(time: string, ms: number): boolean {
    const age = Date.now() - Date.parse(time);
    return age >= 0 && age < ms;
}

export class Live {
    private readonly call_ms: number;
    /**
     * The read that runs for a project now, and whether it reads the whole account: a
     * second ask that it answers waits for its answer.
     */
    private readonly reading = new Map<string, { all: boolean; answer: Promise<AwsLive> }>();
    /**
     * The last answer of the whole account, by project, oldest first, with the binding it
     * was read with. It is held while the daemon runs, for at most `LIVE_KEPT_MAX`
     * projects, and is what a pin is checked against.
     */
    private readonly whole = new Map<string, Bound & { all: AwsLiveAll }>();

    constructor(
        private readonly ctx: PluginContext,
        private readonly state: AwsState,
    ) {
        const stated = Number.parseInt(ctx.env[LIVE_CALL_ENV] ?? "", 10);
        this.call_ms = Number.isFinite(stated)
            ? Math.min(CALL_MS_MAX, Math.max(CALL_MS_MIN, stated))
            : CALL_MS_DEFAULT;
    }

    /** The kept default answer of the project, when it was read with this binding. */
    private kept(project: string, binding: Bound): AwsLive | undefined {
        const kept = this.state.document.load().live.get(project);
        return kept !== undefined && same_binding(kept, binding) ? kept : undefined;
    }

    /** The held answer of the whole account, when it was read with this binding. */
    private held(project: string, binding: Bound): AwsLiveAll | undefined {
        const held = this.whole.get(project);
        return held !== undefined && same_binding(held, binding) ? held.all : undefined;
    }

    /**
     * What is live for the project; null for a project that is not bound. A kept answer
     * of the same binding is answered while it is younger than 30 s, or than 10 s for
     * `fresh`. The whole account is read, and answered, only for `all`.
     */
    async read(project: string, asked: LiveAsk): Promise<AwsLive | null> {
        const binding = this.state.bindings.get(project);
        if (binding === null) {
            return null;
        }
        const limit = asked.fresh ? LIVE_REFRESH_MS : LIVE_KEPT_MS;
        const kept = this.kept(project, binding);
        const held = asked.all ? this.held(project, binding) : undefined;
        if (kept !== undefined && younger(kept.time, limit) &&
            (!asked.all || (held !== undefined && younger(held.time, limit)))) {
            return { ...kept, all: held ?? null };
        }
        const running = this.reading.get(project);
        if (running !== undefined && (running.all || !asked.all)) {
            const live = await running.answer;
            return asked.all ? live : { ...live, all: null };
        }
        // A read of the whole account waits for a default read that runs, so that the
        // calls of one project stay four at once.
        const before = running === undefined
            ? Promise.resolve() : running.answer.then(() => undefined, () => undefined);
        const answer: Promise<AwsLive> = before
            .then(() => this.read_now(project, binding, asked.all))
            .finally(() => {
                if (this.reading.get(project)?.answer === answer) {
                    this.reading.delete(project);
                }
            });
        this.reading.set(project, { all: asked.all, answer });
        return answer;
    }

    private async read_now(project: string, binding: AwsBinding, all: boolean): Promise<AwsLive> {
        const { profile, account, region, kind } = binding;
        const sign_in = await this.state.check(project, binding);
        const head = { profile, account, region, kind, sign_in };
        if (sign_in.state !== "live") {
            return { ...head, time: "", environments: [], pinned: [], all: null };
        }
        const limit = limiter(CALLS_AT_ONCE);
        const ask: Ask = (args) => limit(() => call(this.state.run, binding, args, this.call_ms));
        const detail = this.ctx.project(project);
        const block = aws_block(detail?.block, project);
        // A block with a problem names no environment the plugin acts on: the project's
        // page says the problem, and this view shows the pinned things without them.
        const named = (detail?.problems ?? []).length > 0 ? [] : block.environments;
        const before = this.kept(project, binding)?.environments ?? [];
        const pins = this.state.document.load().pins.get(project) ?? [];
        const wanted = all
            ? KINDS : KINDS.filter((entry) => pins.some((pin) => pin.kind === entry.id));
        const [environments, listed] = await Promise.all([
            Promise.all(named.map((environment) => read_environment(
                ask, { ...environment, stack: stack_name(block, environment.name) },
                before.find((entry) => entry.name === environment.name),
            ))),
            Promise.all(wanted.map(async (entry) => {
                // The whole list for the whole account; else the pinned things alone.
                const ids = all ? [] : pins.filter((pin) => pin.kind === entry.id)
                    .map((pin) => pin.id);
                return { entry, found: shown_rows(await list_kind(entry, ask, ids)) };
            })),
        ]);
        const time = new Date().toISOString();
        const pinned = pins.map((pin) => {
            const read = listed.find(({ entry }) => entry.id === pin.kind);
            return pinned_row(pin, read?.entry.word ?? "", read?.found);
        });
        const live: AwsLive = { ...head, time, environments, pinned, all: null };
        this.keep(project, live);
        if (!all) {
            return live;
        }
        const stacks = new Set(environments.map((environment) => environment.stack));
        const physical = new Set(environments.flatMap((environment) =>
            environment.resources.map((resource) => resource.physical)));
        const kinds = listed.map(({ entry, found }): AwsLiveKind => {
            const { id, label, global } = entry;
            if (!found.ok) {
                return { id, label, global, items: [], more: false, problem: found.problem };
            }
            const others = found.items.filter((item) =>
                id === STACKS_KIND ? !stacks.has(item.id) : !physical.has(item.id));
            return { id, label, global, items: others, more: found.more, problem: "" };
        });
        const whole = { time, kinds };
        this.whole.delete(project);
        this.whole.set(project, { profile, account, region, all: whole });
        for (const oldest of [...this.whole.keys()].slice(0, -LIVE_KEPT_MAX)) {
            this.whole.delete(oldest);
        }
        return { ...live, all: whole };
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

    /**
     * Writes the project's pins, and puts `pinned` in place of the kept answer's pinned
     * rows, so that the next ask shows the change without a call. Throws the store's own
     * refusal, and then holds what the file holds.
     */
    private set_pins(project: string, pins: AwsPin[], pinned: AwsLivePinned[] | null): void {
        const document = this.state.document.load();
        const before = document.pins.get(project);
        const kept = document.live.get(project);
        if (pins.length === 0) {
            document.pins.delete(project);
        } else {
            document.pins.set(project, pins);
        }
        if (kept !== undefined && pinned !== null) {
            document.live.set(project, { ...kept, pinned });
        }
        try {
            this.state.document.save();
        } catch (error) {
            if (before === undefined) {
                document.pins.delete(project);
            } else {
                document.pins.set(project, before);
            }
            if (kept !== undefined) {
                document.live.set(project, kept);
            }
            throw error;
        }
    }

    /**
     * Pins a thing for the project: only one the last read of the whole account listed, so
     * a made-up id pins nothing, and never a resource of the project's own cloud stacks,
     * which shows under its environment. A thing that is pinned stays pinned once. The
     * refusal as a sentence; null when the thing is pinned. It asks AWS nothing.
     */
    pin(project: string, wanted: Pick<AwsPin, "kind" | "id">): string | null {
        const binding = this.state.bindings.get(project);
        if (binding === null) {
            return `${project} is not bound to an AWS profile yet.`;
        }
        const { kind, id } = wanted;
        const pins = this.state.document.load().pins.get(project) ?? [];
        if (pins.some((pin) => pin.kind === kind && pin.id === id)) {
            return null;
        }
        const kept = this.kept(project, binding);
        const own = kept?.environments.find((environment) =>
            (kind === STACKS_KIND && environment.stack === id) ||
            environment.resources.some((resource) => resource.physical === id));
        if (own !== undefined) {
            return `${id} is of the cloud stack ${own.stack}, which Spinner made for ` +
                `${project}. It shows under the environment ${own.name} and takes no pin.`;
        }
        const held = this.held(project, binding);
        if (held === undefined) {
            return "The account was not read since the daemon started. Open `Everything " +
                "else in this account` and press `Refresh`, then pin.";
        }
        const entry = KINDS.find((known) => known.id === kind);
        const item = held.kinds.find((known) => known.id === kind)?.items
            .find((known) => known.id === id);
        if (entry === undefined || item === undefined) {
            return "The last read of the account lists no such thing. Only a thing under " +
                "`Everything else in this account` can be pinned.";
        }
        if (pins.length >= PINS_MAX) {
            return `${project} has ${PINS_MAX} pinned things, which is the most. Unpin one ` +
                "first.";
        }
        const pin = { kind, id, name: item.name };
        const row = pinned_row(pin, entry.word, { ok: true, items: [item], more: false });
        this.set_pins(project, [...pins, pin], kept === undefined ? null : [...kept.pinned, row]);
        return null;
    }

    /** Removes a pin; one that is not there is removed already. It asks AWS nothing. */
    unpin(project: string, wanted: Pick<AwsPin, "kind" | "id">): void {
        const is_it = (pin: Pick<AwsPin, "kind" | "id">): boolean =>
            pin.kind === wanted.kind && pin.id === wanted.id;
        const { pins, live } = this.state.document.load();
        const before = pins.get(project) ?? [];
        if (!before.some(is_it)) {
            return;
        }
        const kept = live.get(project);
        this.set_pins(project, before.filter((pin) => !is_it(pin)),
            kept === undefined ? null : kept.pinned.filter((row) => !is_it(row)));
    }
}

/** What the route answers: the read, or that the project is not bound. */
export function live_body(live: AwsLive | null): PluginBlock {
    return live ?? { bound: false };
}
