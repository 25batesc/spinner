// What is live in a bound project's AWS account, as the route `live` answers it and as the
// plugin's store keeps the last answer. It is a read of what matters for the project: the
// cloud stacks Spinner made for the project's environments, with their resources, and the
// things of the account the operator pinned for the project. The route `live/all` answers
// the same with the whole account beside it: a fixed list of common kinds of resource,
// each entry with its state. Nothing here is a secret: an entry is a name, an id, AWS's
// own word for the state, and one detail. The readers at the end take the route's JSON for
// the UI half and the store's for the daemon half; they throw nothing.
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
/** Things of the account one project can have pinned. */
export const PINS_MAX = 24;

/**
 * A thing of the account the operator pinned for a project: its kind, what AWS identifies
 * it by, and its name when it was pinned. It holds no secret.
 */
export type AwsPin = {
    /** The id of its kind, as `rds-instances`. */
    kind: string;
    id: string;
    name: string;
};

/** A pinned thing, as it was read. */
export type AwsLivePinned = AwsPin & {
    /** Its kind in one word, as `database`. */
    word: string;
    /** False when the account no longer lists it; the name is then the pin's. */
    found: boolean;
    /** AWS's own word for its state; empty for a kind that has no state. */
    state: string;
    detail: string;
    /** Why its kind could not be read; empty when it was. */
    problem: string;
};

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
    /** True for an environment the `aws:` block protects. */
    protected: boolean;
    /** The cloud stack's name. */
    stack: string;
    state: AwsStackState;
    /** CloudFormation's own status; empty for `none` and `unknown`. */
    status: string;
    /**
     * CloudFormation's time of the stack's last change. While it and the status stay, the
     * resources of the last read are still the stack's, and they are not read again.
     */
    changed: string;
    resources: AwsLiveResource[];
    more: boolean;
    /** Why the stack or its resources could not be read; empty when they were. */
    problem: string;
};

/** The whole account: every kind of `daemon/kinds.ts`, as it was read. */
export type AwsLiveAll = {
    /** ISO 8601, when the kinds were read. */
    time: string;
    kinds: AwsLiveKind[];
};

/**
 * `GET /projects/:name/aws/live`, `GET …/live/all` and `POST …/live/refresh`, for a bound
 * project; the routes of the pins answer it too.
 */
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
    pinned: AwsLivePinned[];
    /** The whole account, in an answer that was asked for it; null in every other. */
    all: AwsLiveAll | null;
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
        protected: value["protected"] === true,
        stack: text(value["stack"]),
        state: STACK_STATES.find((known) => known === value["state"]) ?? "unknown",
        status: text(value["status"]),
        changed: text(value["changed"]),
        resources: blocks(value["resources"]).map((resource) => ({
            id: text(resource["id"]), type: text(resource["type"]),
            physical: text(resource["physical"]), status: text(resource["status"]),
        })),
        more: value["more"] === true,
        problem: text(value["problem"]),
    };
}

/** A pin as the store holds it; null for an entry without a kind or an id. */
export function pin_of(value: PluginJson | undefined): AwsPin | null {
    if (!is_block(value)) {
        return null;
    }
    const pin = { kind: text(value["kind"]), id: text(value["id"]), name: text(value["name"]) };
    return pin.kind === "" || pin.id === "" ? null : pin;
}

function pinned_of(value: PluginBlock): AwsLivePinned {
    return {
        kind: text(value["kind"]), id: text(value["id"]), name: text(value["name"]),
        word: text(value["word"]), found: value["found"] === true,
        state: text(value["state"]), detail: text(value["detail"]),
        problem: text(value["problem"]),
    };
}

function all_of(value: PluginJson | undefined): AwsLiveAll | null {
    return is_block(value)
        ? { time: text(value["time"]), kinds: blocks(value["kinds"]).map(kind_of) } : null;
}

/**
 * The answer as parsed JSON holds it. Null for a project that is not bound, which the
 * route answers as `{ "bound": false }`, and for any other shape. An answer the store
 * kept before the pins has no pinned thing.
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
        pinned: blocks(value["pinned"]).slice(0, PINS_MAX).map(pinned_of),
        all: all_of(value["all"]),
    };
}
