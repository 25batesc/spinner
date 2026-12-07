// What is live in a bound project's AWS account, as the route `live` answers it and as the
// plugin's store keeps the last answer. It is a read: the cloud stacks Spinner made for the
// project's environments, with their resources, and a fixed list of common kinds of
// resource in the account, each entry with its state. Nothing here is a secret: an entry
// is a name, an id, AWS's own word for the state, and one detail. The reader at the end
// takes the route's JSON for the UI half and the store's for the daemon half; it throws
// nothing.
import type { PluginBlock, PluginJson } from "@spinner/protocol";

import type { AwsSignIn, AwsSignInKind } from "./aws.ts";
import type { AwsStackState } from "./plans.ts";

/** Entries read of one kind, and resources of one cloud stack: the `--max-items` of a call. */
export const LIVE_ITEMS_MAX = 50;
/** Characters kept of one name, id, state or detail. */
export const LIVE_TEXT_CHARS_MAX = 120;
/** Characters kept of the reason a kind could not be read. */
export const LIVE_PROBLEM_CHARS_MAX = 200;
/** A kept answer younger than this is answered again, and AWS is not asked. */
export const LIVE_KEPT_MS = 30_000;
/** A refresh reads AWS again only when the kept answer is older than this. */
export const LIVE_REFRESH_MS = 10_000;
/** Projects whose last answer is kept; the one read longest ago leaves first. */
export const LIVE_KEPT_MAX = 8;
/** An answer over this many bytes of JSON is not written to the store. */
export const LIVE_STORED_BYTES_MAX = 64 * 1024;
/** What stands in place of a name or a detail that looks like a secret. */
export const LIVE_HIDDEN = "hidden: it looks like a secret";

/** One resource of a kind. */
export type AwsLiveItem = {
    /** What AWS identifies it by; a resource of a Spinner stack has it as its physical id. */
    id: string;
    name: string;
    /** AWS's own word for its state, as `running`; empty for a kind that has no state. */
    state: string;
    detail: string;
};

/** One kind of resource, as it was read. */
export type AwsLiveKind = {
    id: string;
    /** As `EC2 instances`. */
    label: string;
    /** True for a kind that has no region: S3, CloudFront, Route 53. */
    global: boolean;
    items: AwsLiveItem[];
    /** True when the account has more than `LIVE_ITEMS_MAX` of it. */
    more: boolean;
    /** Why the kind could not be read; empty when it was. */
    problem: string;
};

/** One resource of a cloud stack Spinner made. */
export type AwsLiveResource = {
    /** The logical id in the template. */
    id: string;
    /** The resource type, as `AWS::RDS::DBInstance`. */
    type: string;
    /** What AWS identifies it by; empty before it exists. */
    physical: string;
    /** CloudFormation's status of it, as `CREATE_COMPLETE`. */
    status: string;
};

/** One environment of the project, with what its cloud stack holds now. */
export type AwsLiveEnvironment = {
    name: string;
    /** The cloud stack's name. */
    stack: string;
    state: AwsStackState;
    /** CloudFormation's own status; empty for `none` and `unknown`. */
    status: string;
    resources: AwsLiveResource[];
    more: boolean;
    /** Why the stack or its resources could not be read; empty when they were. */
    problem: string;
};

/** `GET /projects/:name/aws/live` and `POST …/live/refresh`, for a bound project. */
export type AwsLive = {
    /** The binding the read was made with. */
    profile: string;
    account: string;
    region: string;
    /** How the profile signs in: what repairs a sign-in that ended. */
    kind: AwsSignInKind;
    /** The account check. Only `live` is followed by a read; the lists are empty otherwise. */
    sign_in: AwsSignIn;
    /** ISO 8601, when AWS was read; empty when the account check did not let it. */
    time: string;
    environments: AwsLiveEnvironment[];
    kinds: AwsLiveKind[];
};

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: PluginJson | undefined): string {
    return typeof value === "string" ? value : "";
}

function blocks(value: PluginJson | undefined): PluginBlock[] {
    return Array.isArray(value) ? value.filter(is_block).slice(0, LIVE_ITEMS_MAX) : [];
}

const SIGN_IN_KINDS: readonly AwsSignInKind[] = ["sso", "login", "other"];
const STACK_STATES: readonly AwsStackState[] = ["none", "in-progress", "ok", "failed", "unknown"];

function sign_in_of(value: PluginJson | undefined): AwsSignIn | null {
    if (!is_block(value)) {
        return null;
    }
    const { state } = value;
    if (state === "live") {
        return { state, arn: text(value["arn"]) };
    }
    if (state === "mismatch") {
        return { state, found: text(value["found"]), detail: text(value["detail"]) };
    }
    return state === "expired" || state === "unknown"
        ? { state, detail: text(value["detail"]) } : null;
}

function kind_of(value: PluginBlock): AwsLiveKind {
    return {
        id: text(value["id"]),
        label: text(value["label"]),
        global: value["global"] === true,
        items: blocks(value["items"]).map((item) => ({
            id: text(item["id"]), name: text(item["name"]), state: text(item["state"]),
            detail: text(item["detail"]),
        })),
        more: value["more"] === true,
        problem: text(value["problem"]),
    };
}

function environment_of(value: PluginBlock): AwsLiveEnvironment {
    return {
        name: text(value["name"]),
        stack: text(value["stack"]),
        state: STACK_STATES.find((known) => known === value["state"]) ?? "unknown",
        status: text(value["status"]),
        resources: blocks(value["resources"]).map((resource) => ({
            id: text(resource["id"]), type: text(resource["type"]),
            physical: text(resource["physical"]), status: text(resource["status"]),
        })),
        more: value["more"] === true,
        problem: text(value["problem"]),
    };
}

/**
 * The answer as parsed JSON holds it. Null for a project that is not bound, which the
 * route answers as `{ "bound": false }`, and for any other shape.
 */
export function live_of(value: PluginJson | undefined): AwsLive | null {
    if (!is_block(value)) {
        return null;
    }
    const sign_in = sign_in_of(value["sign_in"]);
    const kind = SIGN_IN_KINDS.find((known) => known === value["kind"]);
    const { profile, account, region } = value;
    if (sign_in === null || kind === undefined || typeof profile !== "string" ||
        typeof account !== "string" || typeof region !== "string") {
        return null;
    }
    return {
        profile, account, region, kind, sign_in,
        time: text(value["time"]),
        environments: blocks(value["environments"]).map(environment_of),
        kinds: blocks(value["kinds"]).map(kind_of),
    };
}
