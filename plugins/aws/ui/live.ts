// What the `AWS` group of a session's Services panel says, as pure functions of the live
// read the daemon half answered (`protocol/live.ts`). The component draws what these say;
// `live.test.ts` checks the words of each state without a browser. A state is plain words,
// and a mark only when it is not the good one.
import type {
    AwsLive, AwsLiveEnvironment, AwsLiveItem, AwsLiveKind, AwsLiveResource,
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
    return /ing\b/.test(words)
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

/** An environment's head: its cloud stack's state, or that it has none yet. */
export interface EnvironmentLine {
    /** True for an environment whose cloud stack does not exist: one quiet line. */
    none: boolean;
    state: StateLine;
    /** Why the stack or its resources could not be read; empty when they were. */
    problem: string;
}

export function environmentLine(environment: AwsLiveEnvironment): EnvironmentLine {
    if (environment.state === "unknown") {
        const state: StateLine = { mark: "seen", words: "could not read", raw: "" };
        return { none: false, state, problem: environment.problem };
    }
    return {
        none: environment.state === "none",
        state: stackStatusLine(environment.status),
        problem: environment.problem,
    };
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
