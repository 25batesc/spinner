// What the `AWS` group of a session's Services panel says, as pure functions of the live
// read the daemon half answered (`protocol/live.ts`). The component draws what these say;
// `live.test.ts` checks the words of each state without a browser. A state is plain words,
// and a mark only when it is not the good one. The group shows what matters for the
// project: what needs a look, the environments and the pinned things; the whole account
// is behind one closed line.
import type {
    AwsLive, AwsLiveAll, AwsLiveEnvironment, AwsLiveItem, AwsLiveKind, AwsLivePinned,
    AwsLiveResource, AwsPin,
} from "../protocol/live.ts";
import { stack_state } from "../protocol/plans.ts";
import { endedLine, type Repair } from "./aws.ts";

/** Rows of one list that show before `n more`. */
export const ROWS_FOLDED = 8;
/** While the group is in sight it asks again this often at most. */
export const POLL_MS = 60_000;

/** A state as plain words and its mark; `mark` is null for the good state and for none. */
export interface StateLine {
    mark: "working" | "failed" | "seen" | "plain" | null;
    words: string;
    /** AWS's own word where the plain words are not it, as `UPDATE_COMPLETE`; else empty. */
    raw: string;
}

/** The states in which a thing does what it is for: they get no mark. */
const GOOD: readonly string[] = [
    "running", "available", "active", "ok", "ready", "deployed", "healthy", "in service",
];
/** The states of a thing that was switched off or is gone: the mark without a colour. */
const AT_REST: readonly string[] = [
    "stopped", "terminated", "inactive", "paused", "disabled", "suspended", "deleted",
];
const FAILED = /fail|error|incompatible|inaccessible|storage full|unhealthy|degraded/;
/** A status of CloudFormation, as `UPDATE_ROLLBACK_COMPLETE`. */
const STACK_STATUS = /^[A-Z]+(_[A-Z]+)*_(COMPLETE|IN_PROGRESS|FAILED)$/;

/** The words and the mark of a cloud stack's or a stack resource's status. */
function stackStatusLine(status: string): StateLine {
    switch (stack_state(status)) {
        case "ok":
            return { mark: null, words: "ok", raw: status };
        case "in-progress":
            return { mark: "working", words: "in progress", raw: status };
        case "none":
            return {
                mark: "plain", raw: status,
                words: status === "DELETE_COMPLETE" ? "deleted" : "not made yet",
            };
        default:
            return { mark: "failed", words: "failed", raw: status };
    }
}

/**
 * AWS's word for a state, in plain words. A word this does not know is shown as it is,
 * with the mark of a state to look at: the list of AWS's words is from memory.
 */
export function stateLine(state: string): StateLine {
    if (state === "") {
        return { mark: null, words: "", raw: "" };
    }
    if (STACK_STATUS.test(state)) {
        return stackStatusLine(state);
    }
    const words = state.replace(/[_-]+/g, " ").trim().toLowerCase();
    if (GOOD.includes(words)) {
        return { mark: null, words, raw: "" };
    }
    if (AT_REST.includes(words)) {
        return { mark: "plain", words, raw: "" };
    }
    if (FAILED.test(words)) {
        return { mark: "failed", words: words === "failed" ? words : `failed: ${words}`, raw: "" };
    }
    // CloudFront says `InProgress` while it deploys a distribution.
    if (words === "inprogress" || words === "in progress") {
        return { mark: "working", words: "deploying", raw: "" };
    }
    // `not all running` is the daemon half's word for a service with fewer tasks than it
    // wants (`daemon/kinds.ts`): a state to look at, not work that AWS does.
    return /ing\b/.test(words) && !words.startsWith("not ")
        ? { mark: "working", words, raw: "" }
        : { mark: "seen", words, raw: "" };
}

/** The resource types the plugin has plain words for; any other shows its own name. */
const TYPE_WORDS: Readonly<Record<string, string>> = {
    "AWS::RDS::DBInstance": "database",
    "AWS::RDS::DBCluster": "database cluster",
    "AWS::RDS::DBSubnetGroup": "database subnets",
    "AWS::EC2::SecurityGroup": "security group",
    "AWS::EC2::SecurityGroupIngress": "security group rule",
    "AWS::EC2::VPC": "network",
    "AWS::EC2::Subnet": "subnet",
    "AWS::EC2::Instance": "server",
    "AWS::S3::Bucket": "bucket",
    "AWS::DynamoDB::Table": "table",
};

export function typeWords(type: string): string {
    return TYPE_WORDS[type] ?? type;
}

/** One row of the group: what it is, its state, one detail. */
export interface LiveRow {
    key: string;
    name: string;
    /** The full text behind the name, for a title: the type's own name, or the id. */
    nameTitle: string;
    state: StateLine;
    detail: string;
}

export function itemRow(item: AwsLiveItem): LiveRow {
    return {
        key: item.id, name: item.name, state: stateLine(item.state), detail: item.detail,
        nameTitle: item.id === item.name ? item.name : `${item.name} (${item.id})`,
    };
}

/** A resource of a Spinner stack: its type in plain words, its state, and what it is called. */
export function resourceRow(resource: AwsLiveResource): LiveRow {
    const parts = [resource.id, resource.physical].filter((part) => part !== "");
    return {
        key: resource.id, name: typeWords(resource.type), nameTitle: resource.type,
        state: stackStatusLine(resource.status), detail: parts.join(" · "),
    };
}

/** The rows of a list that show, and how many are folded away behind `n more`. */
export function folded<T>(rows: readonly T[], open: boolean): { shown: T[]; more: number } {
    return open || rows.length <= ROWS_FOLDED
        ? { shown: [...rows], more: 0 }
        : { shown: rows.slice(0, ROWS_FOLDED), more: rows.length - ROWS_FOLDED };
}

/** `5 resources`, `1 resource`. */
function counted(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One environment's row: its cloud stack's state and what the stack holds. */
export interface EnvironmentRow {
    name: string;
    protected: boolean;
    /** The cloud stack's name, for a title. */
    stack: string;
    /** True for an environment whose cloud stack does not exist: one quiet row. */
    none: boolean;
    state: StateLine;
    /** The count of its resources, or why the stack or its resources could not be read. */
    detail: string;
    /** The stack's resources, which show when the row is opened. */
    resources: LiveRow[];
}

export function environmentRow(environment: AwsLiveEnvironment): EnvironmentRow {
    const { name, stack, problem } = environment;
    const row = { name, protected: environment.protected, stack, none: false, resources: [] };
    if (environment.state === "unknown") {
        const state: StateLine = { mark: "seen", words: "could not read", raw: "" };
        return { ...row, state, detail: problem };
    }
    if (environment.state === "none") {
        // One quiet row: the detail says it, and a state beside it would say it twice.
        const state: StateLine = { mark: null, words: "", raw: "" };
        return { ...row, none: true, state, detail: "no cloud stack yet" };
    }
    const state = stackStatusLine(environment.status);
    if (problem !== "") {
        return { ...row, state, detail: `could not read its resources: ${problem}` };
    }
    const resources = environment.resources.map(resourceRow);
    const amiss = resources.filter((resource) => resource.state.mark !== null).length;
    const count = counted(resources.length, "resource") + (environment.more ? " or more" : "");
    const detail = amiss === 0 ? count : `${count} · ${amiss} not ok`;
    return { ...row, state, resources, detail };
}

/** One pinned thing's row. */
export interface PinnedRow extends LiveRow {
    pin: Pick<AwsPin, "kind" | "id">;
    /** Its kind in one word, as `database`. */
    word: string;
}

export function pinnedRow(pinned: AwsLivePinned): PinnedRow {
    const { kind, id, name, word } = pinned;
    const row = {
        key: `${kind} ${id}`, pin: { kind, id }, name, word,
        nameTitle: id === name ? name : `${name} (${id})`,
    };
    if (pinned.problem !== "") {
        const state: StateLine = { mark: "seen", words: "could not read", raw: "" };
        return { ...row, state, detail: pinned.problem };
    }
    return pinned.found
        ? { ...row, state: stateLine(pinned.state), detail: pinned.detail }
        : { ...row, state: { mark: "plain", words: "not found", raw: "" }, detail: "" };
}

/** What the group shows by default. A thing is in one of the lists and in no other. */
export interface GroupParts {
    /** The relevant things whose state is not the good one, the environments first. */
    needs: { environments: EnvironmentRow[]; pinned: PinnedRow[] };
    environments: EnvironmentRow[];
    pinned: PinnedRow[];
}

/**
 * The default view. An environment needs a look when its stack has a mark or could not be
 * read; one without a stack yet is a quiet row. A pinned thing needs a look when its state
 * has a mark or its kind could not be read; one that is gone stays with the pins, where
 * its `Unpin` is.
 */
export function groupParts(live: Pick<AwsLive, "environments" | "pinned">): GroupParts {
    const parts: GroupParts = {
        needs: { environments: [], pinned: [] }, environments: [], pinned: [],
    };
    for (const environment of live.environments) {
        const row = environmentRow(environment);
        const amiss = !row.none && (row.state.mark !== null || environment.problem !== "");
        (amiss ? parts.needs.environments : parts.environments).push(row);
    }
    for (const pinned of live.pinned) {
        const row = pinnedRow(pinned);
        const amiss = pinned.problem !== "" || (pinned.found && row.state.mark !== null);
        (amiss ? parts.needs.pinned : parts.pinned).push(row);
    }
    return parts;
}

/** The name a screen reader hears on the control that pins or unpins a thing. */
export function pinLabel(name: string, pinned: boolean): string {
    return `${pinned ? "Unpin" : "Pin"} ${name}`;
}

/** True when the thing is among the project's pins. */
export function isPinned(
    pinned: readonly Pick<AwsPin, "kind" | "id">[],
    kind: string,
    id: string,
): boolean {
    return pinned.some((pin) => pin.kind === kind && pin.id === id);
}

/** The closed line's words; with the count of what was read once it is open. */
export function everythingHead(all: AwsLiveAll | null): string {
    const words = "Everything else in this account";
    if (all === null) {
        return words;
    }
    const count = all.kinds.reduce((sum, kind) => sum + kind.items.length, 0);
    return `${words} · ${count}${all.kinds.some((kind) => kind.more) ? " or more" : ""}`;
}

/** The kinds as the second part shows them. */
export interface KindParts {
    /** The kinds with a row, and the ones that could not be read, in the table's order. */
    shown: AwsLiveKind[];
    /** The labels of the kinds that were read and hold nothing: one folded line. */
    empty: string[];
}

export function kindParts(kinds: readonly AwsLiveKind[]): KindParts {
    const shown: AwsLiveKind[] = [];
    const empty: string[] = [];
    for (const kind of kinds) {
        if (kind.items.length > 0 || kind.problem !== "") {
            shown.push(kind);
        } else {
            empty.push(kind.label);
        }
    }
    return { shown, empty };
}

/** `EC2 instances · 2`, and `50 or more` when the account has more than were read. */
export function kindHead(kind: AwsLiveKind): string {
    if (kind.problem !== "") {
        return kind.label;
    }
    return `${kind.label} · ${kind.items.length}${kind.more ? " or more" : ""}`;
}

/** The one line of a kind that could not be read. */
export function problemLine(problem: string): string {
    return `could not read: ${problem}`;
}

/** `nothing in: 6 kinds`, the folded line's own words. */
export function emptyHead(empty: readonly string[]): string {
    return `nothing in: ${empty.length} ${empty.length === 1 ? "kind" : "kinds"}`;
}

/**
 * Where the regional kinds were read. The three names are the kinds the daemon half marks
 * as global (`daemon/kinds.ts`).
 */
export function whereLine(region: string): string {
    return `in ${region}; S3, CloudFront and Route 53 are global`;
}

/** `read 2 min ago`, from the time of the read; empty before the first. */
export function ageWords(time: string, now: number): string {
    const read = Date.parse(time);
    if (time === "" || Number.isNaN(read)) {
        return "";
    }
    const seconds = Math.max(0, Math.floor((now - read) / 1000));
    if (seconds < 10) {
        return "read just now";
    }
    if (seconds < 60) {
        return `read ${Math.floor(seconds / 10) * 10} s ago`;
    }
    if (seconds < 3600) {
        return `read ${Math.floor(seconds / 60)} min ago`;
    }
    return `read ${Math.floor(seconds / 3600)} h ago`;
}

/** What the group says in place of the lists when the account check did not pass. */
export interface CheckLine {
    mark: "seen" | "failed";
    words: string;
    /** The CLI's own line, where it says more than the words. */
    detail: string;
    /** The repair of an ended sign-in, as on the project's page; null otherwise. */
    repair: Repair | null;
}

/** Null when the sign-in is live: the lists follow. */
export function checkLine(
    live: Pick<AwsLive, "profile" | "kind" | "sign_in">,
): CheckLine | null {
    const { sign_in: signIn, profile } = live;
    switch (signIn.state) {
        case "live":
            return null;
        case "expired":
            return { mark: "seen", ...endedLine(profile, live.kind, signIn.detail) };
        case "mismatch":
            return {
                mark: "failed", detail: "", repair: null,
                words: `${signIn.detail} Nothing was read. Bind the project again on its page.`,
            };
        case "unknown":
            return {
                mark: "seen", detail: "", repair: null,
                words: `AWS did not say who the profile ${profile} is (${signIn.detail}). ` +
                    "Nothing was read.",
            };
    }
}
