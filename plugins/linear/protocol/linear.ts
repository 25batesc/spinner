// Linear tickets for a session's pull requests (the operator's ask of 2026-11-24). The
// daemon keeps one ticket per pull request and, for a unit of work with several pull
// requests, a parent ticket over them. A unit is a group of changes, or one change that is
// in no group. A unit with one pull request has one ticket and no parent: a change in one
// repository needs one ticket; a change in two repositories gets a parent, so the frontend
// and the backend tickets read as one piece of work.
//
// A ticket says where the work is (the operator's ask of 2026-12-01): `working` while its
// pull request is a draft or open, `staged` once it is merged into a branch that is not
// production, `done` when the change is in production. A project that names no production
// branch has no staged stage: a merged pull request is `done`.
//
// The tickets are written after the poller read GitHub, only for a session whose project
// names a Linear team (`pipeline.linear` in `spinner.yaml`). This file is the protocol half
// of the plugin: the types of its three blocks and the pure rules that its daemon half, its
// UI half and its fixture must agree on. It is one file and uses no `node:` module, so
// each half can import it as it is.
import type { PluginBlock, PluginJson, SessionView } from "@spinner/protocol";

/** The plugin's id: its key in `session.yaml`, in `settings.yaml` and in a project's spec. */
export const LINEAR_ID = "linear";

/** `pipeline.linear` of `spinner.yaml`. Absent: the daemon writes nothing to Linear. */
export interface LinearConfig {
    /** The team's key, the prefix of its ticket ids (`GKA`). */
    team: string;
    /**
     * The label of each repo's tickets, by repo key (`backend: Backend`). A repo without an
     * entry gets no label. The daemon creates a label the team does not have.
     */
    labels: Record<string, string>;
    /** The name of the workflow state for each stage of a ticket. */
    states: LinearStates;
    /**
     * The branch that is production: one name for every repo (`main`), or a name by repo
     * key. Absent, or for a repo it does not name: a merged pull request is `done`.
     */
    production?: string | Record<string, string>;
}

/** The team's workflow state names a ticket moves through, by the stage of its work. */
export interface LinearStates {
    /** A draft or an open pull request: the work is in progress. */
    working: string;
    /** Merged into a branch that is not production, and not found in production yet. */
    staged: string;
    /** The change is in production. */
    done: string;
    /** A pull request closed without a merge: the work was dropped. */
    closed: string;
    /** An open pull request whose group is on hold: nobody works on it for now. */
    hold: string;
}

/**
 * Names of Linear's own default workflow, so a team that changed nothing has them all. A
 * project that names no `staged` state gets the name of its `working` state for it.
 */
export const LINEAR_STATES_DEFAULT: LinearStates = {
    working: "In Progress",
    staged: "In Progress",
    done: "Done",
    closed: "Canceled",
    hold: "Canceled",
};

/**
 * Where a ticket stands, from its pull request and its group. `closed` and `hold` close a
 * ticket the daemon made; a ticket it adopted keeps its state through both, because another
 * pull request or another person may still carry that ticket.
 */
export type LinearStage = keyof LinearStates;

/** The stages that take a ticket out of the work. */
export const LINEAR_CLOSING_STAGES: readonly LinearStage[] = ["closed", "hold"];

/** The stages of work that goes on, least advanced first. A parent is as far as the first. */
export const LINEAR_PROGRESS_STAGES = ["working", "staged", "done"] as const;

/** The production branch of the repo with key `repo`, or null when the project names none. */
export function linear_production(config: LinearConfig, repo: string): string | null {
    const { production } = config;
    if (production === undefined) {
        return null;
    }
    return typeof production === "string" ? production : (production[repo] ?? null);
}

function production_words(production: LinearConfig["production"]): string {
    if (production === undefined) {
        return "no production branch";
    }
    if (typeof production === "string") {
        return `production ${production}`;
    }
    const pairs = Object.entries(production).map(([repo, branch]) => `${repo}: ${branch}`);
    return `production ${pairs.join(", ")}`;
}

/**
 * The mapping in one line, for the integrations row and a person who reads the log:
 * `working In Progress · staged In Dev Env · done Done · production main`. A project
 * without a production branch has no staged stage, and the line names none.
 */
export function linear_mapping_line(config: LinearConfig): string {
    const { states, production } = config;
    const stages = production === undefined
        ? [`working ${states.working}`, `done ${states.done}`]
        : [`working ${states.working}`, `staged ${states.staged}`, `done ${states.done}`];
    return [...stages, production_words(production)].join(" \u00b7 ");
}

/**
 * What GitHub says of a merged pull request, read once and kept: the daemon's own poll
 * stops at the merge and stores none of it.
 */
export type LinearMerge = {
    /** The branch it was merged into. */
    base: string;
    /** The merge commit on that branch. */
    commit: string;
    /** ISO 8601, when it was merged. */
    at: string;
};

/**
 * One Linear ticket as `session.yaml` keeps it. The types of the session's block are type
 * aliases, not interfaces: the compiler then accepts them as the JSON the base carries.
 */
export type LinearTicket = {
    /** Linear's own id of the issue, for the API. */
    id: string;
    /** `GKA-123`. */
    identifier: string;
    url: string;
    title: string;
    /** The name of its workflow state when the daemon last wrote or read it. */
    state: string;
    /** The identifier of its parent ticket, or null. */
    parent: string | null;
    /**
     * What the daemon last wrote: `linear_signature` of the ticket it wanted then. The same
     * signature now means there is nothing to send.
     */
    synced: string;
    /**
     * True for a ticket somebody else made and Linear linked to the pull request. The daemon
     * moves its state and puts it under a parent; its title and description stay as written.
     */
    adopted?: boolean;
    /**
     * True while the ticket is made and the pull request is not attached to it yet: the
     * attach call failed. The next round attaches it; the ticket is never made twice.
     */
    unlinked?: boolean;
    /**
     * The merge of the ticket's pull request, once GitHub was asked. Only read for a
     * project that names a production branch. Absent on a parent.
     */
    merge?: LinearMerge;
    /**
     * The commit of the production branch the change was found in. With it the ticket is
     * `done`. Absent while the change waits, and on a parent.
     */
    released?: string;
};

/**
 * A ticket whose change is merged and not in production yet, as the plugin's store keeps
 * it (`<home>/plugins/linear/state.json`). The entry holds all that the move to `done`
 * needs, because the session it came from may be archived by then.
 */
export type LinearWaiting = {
    /** Linear's own id of the issue, for the API. */
    id: string;
    /** `GKA-123`. */
    identifier: string;
    /** The session directory the ticket belongs to. */
    session: string;
    /** The pull request's URL: the ticket's key in the session's block. */
    pr: string;
    /** `owner/name` of the repository on GitHub. */
    slug: string;
    number: number;
    /** The production branch of that repository. */
    production: string;
    merge_commit: string;
    /** ISO 8601. */
    merged_at: string;
    /** The team key and the name of its `done` state, for a session that is archived. */
    team: string;
    done_state: string;
    /**
     * The parent ticket, when every other pull request of its unit is as far as this one
     * or further: the parent is `done` when the last of them is.
     */
    parent?: { id: string; identifier: string };
    /** The head of the production branch at the last compare call for this ticket. */
    compared?: string;
};

/** The plugin's store: the tickets that wait for production, and where each listing is. */
export type LinearWaitingStore = {
    waiting: LinearWaiting[];
    /**
     * The next page of a listing that stopped at its page bound, by `owner/name#branch`.
     * Absent for a listing that starts at the newest commit.
     */
    pages: Record<string, number>;
};

/** Who attached a ticket that is not one of the pull requests'. */
export type LinearLinkedBy = "operator" | "found";

/**
 * A ticket linked to the session, not made for one of its pull requests. The daemon reads it
 * and never writes it: no state, comment, attachment, label or rename.
 */
export type LinearLinked = {
    /** Linear's own id of the issue, for the API. */
    id: string;
    /** `GKA-123`. */
    identifier: string;
    url: string;
    title: string;
    /** The name of its workflow state when the daemon last read it. */
    state: string;
    /** Linear's state type (`started`, `completed`, `canceled`, …). */
    state_type: string;
    /** The assignee's name, or null when the issue has none. */
    assignee: string | null;
    linked_by: LinearLinkedBy;
    /**
     * Where a found id was seen (`title`, `first message`, `branch feat/gka-1-…`,
     * `PR #412 title`). Absent when the operator linked the ticket.
     */
    found_in?: string;
    /** ISO 8601, when the ticket was linked or found. */
    at: string;
};

/** An identifier the daemon will not ask Linear for again during this session. */
export type LinearSkipped = {
    identifier: string;
    /** `missing`: Linear had no such issue. `unlinked`: the operator removed a found ticket. */
    why: "missing" | "unlinked";
};

/** `session.yaml` `linear`: the tickets of the session. Absent before the first one. */
export type SessionLinear = {
    /** The ticket of each pull request, by the pull request's URL. */
    prs: Record<string, LinearTicket>;
    /** The parent ticket of each unit that has one, by the unit: a group id or a change id. */
    parents: Record<string, LinearTicket>;
    /**
     * Tickets linked by hand or found by their id. Absent in a file written before linking.
     * At most `LINEAR_LINKED_MAX`.
     */
    linked?: LinearLinked[];
    /**
     * Identifiers not to fetch again: Linear had none, or the operator unlinked a found
     * ticket. Absent until the first. At most `LINEAR_SKIPPED_MAX`.
     */
    skipped?: LinearSkipped[];
    /**
     * The next `linked` index to refresh, so a round reads a slice. Absent means the start.
     */
    refresh_from?: number;
};

/** A ticket the daemon wants to exist, before any id: a pull request's or a unit's parent. */
export interface LinearWanted {
    kind: "pr" | "parent";
    /** The key in `SessionLinear`: the pull request's URL, or the unit. */
    key: string;
    /** The unit the ticket belongs to: a group id (`g1`) or a change id (`c7`). */
    unit: string;
    /** The repo key of a pull request's ticket, for its label; null for a parent. */
    repo: string | null;
    title: string;
    description: string;
    stage: LinearStage;
    /** True when the ticket goes under its unit's parent. */
    child: boolean;
    /**
     * False for a pull request that is already merged or closed: a ticket it has follows
     * it, and one it does not have is not made after the fact.
     */
    create: boolean;
}

/** The store holds at most this many waiting tickets; past it a new one waits a round. */
export const LINEAR_WAITING_MAX = 500;
/** A ticket waits for production at most this many days after its merge. */
export const LINEAR_WAITING_DAYS_MAX = 90;
/** A session holds at most this many Linear tickets; past it the daemon makes no more. */
export const LINEAR_TICKETS_MAX = 500;
/** A ticket's title is cut at this many characters. */
export const LINEAR_TITLE_CHARS_MAX = 200;
/** Linked tickets a session holds. Past it a link is refused and a find is not stored. */
export const LINEAR_LINKED_MAX = 50;
/** Identifiers remembered as not found, or unlinked after a find. Past it the oldest drops. */
export const LINEAR_SKIPPED_MAX = 100;
/** Identifiers one text is asked for. A paste that names more is not a ticket list. */
export const LINEAR_MENTIONS_MAX = 20;

/**
 * What the daemon compares to know a ticket is as wanted: the title, the state name, the
 * description and the parent. Kept in `LinearTicket.synced`.
 */
export function linear_signature(
    wanted: Pick<LinearWanted, "title" | "description">,
    state: string,
    parent: string | null,
): string {
    return JSON.stringify([wanted.title, state, wanted.description, parent]);
}

const TICKET_ID = /^([A-Za-z]+)-(\d+)$/;

/** `GKA-2688` from an id, upper-casing the team key. */
function canonical_id(team: string, number: string): string {
    return `${team.toUpperCase()}-${number}`;
}

/**
 * The identifier in an id or a Linear issue URL, or null for anything else. The link box
 * pastes one or the other; a sentence that merely mentions an id is not a link.
 */
export function parse_linear_ref(text: string): string | null {
    const trimmed = text.trim();
    const plain = TICKET_ID.exec(trimmed);
    if (plain !== null) {
        return canonical_id(plain[1] ?? "", plain[2] ?? "");
    }
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.hostname !== "linear.app") {
        return null;
    }
    const parts = url.pathname.split("/").filter((part) => part.length > 0);
    // /<workspace>/issue/<identifier>/…
    if (parts[1] !== "issue") {
        return null;
    }
    const from_url = TICKET_ID.exec(parts[2] ?? "");
    if (from_url === null) {
        return null;
    }
    return canonical_id(from_url[1] ?? "", from_url[2] ?? "");
}

/**
 * Identifiers of `team` in `text`, in order, each once. The key is case-insensitive and
 * word-bounded, so `feat/gka-2688-admin` counts and `XGKA-1` does not. A longer number is
 * its own id: `GKA-1234` is not `GKA-123`.
 */
export function linear_ids_in(text: string, team: string): string[] {
    if (!/^[A-Za-z]+$/.test(team)) {
        return [];
    }
    const pattern = new RegExp(`(?:^|[^A-Za-z0-9])(${team})-([0-9]+)(?![0-9])`, "gi");
    const found: string[] = [];
    for (const match of text.matchAll(pattern)) {
        const id = canonical_id(team, match[2] ?? "");
        if (!found.includes(id)) {
            found.push(id);
        }
        if (found.length >= LINEAR_MENTIONS_MAX) {
            break;
        }
    }
    return found;
}

/** True when `text` names `identifier` the way `linear_ids_in` would. */
export function text_names_ticket(text: string, identifier: string): boolean {
    const team = identifier.split("-")[0] ?? "";
    return linear_ids_in(text, team).includes(identifier.toUpperCase());
}

/** `integrations.linear` of `settings.yaml`. The plugin has no key of its own in it. */
export type LinearSettings = {
    /** The switch, which the base reads. Absent means on: the manifest's `default_enabled`. */
    enabled?: boolean;
};

/** What a project's card and page show of its `pipeline.linear`. */
export type ProjectLinear = {
    team: string;
    labels: Record<string, string>;
    /** `linear_mapping_line` of the project. Absent in a summary of an older build. */
    mapping?: string;
};

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The block of `session.yaml`, or of a session view, as `SessionLinear`; undefined when
 * absent. Throws for a block that cannot be one, so nothing is ever written over it.
 */
export function session_linear(block: PluginJson | undefined): SessionLinear | undefined {
    if (block === undefined) {
        return undefined;
    }
    if (!is_block(block) || !is_block(block["prs"]) || !is_block(block["parents"])) {
        throw new Error("the `linear` block of session.yaml needs `prs` and `parents`");
    }
    // SAFETY: the daemon half of this plugin is the only writer of the block, and the check
    // above refused what cannot be one.
    return block as SessionLinear;
}

/** The session's tickets as the view carries them; undefined when off or before the first. */
export function linear_of(view: SessionView): SessionLinear | undefined {
    return session_linear(view.plugins?.[LINEAR_ID]);
}

/** A project's summary as its row and page carry it; undefined without a team. */
export function project_linear(
    plugins: Record<string, PluginJson> | undefined,
): ProjectLinear | undefined {
    const block = plugins?.[LINEAR_ID];
    if (!is_block(block) || typeof block["team"] !== "string" || !is_block(block["labels"])) {
        return undefined;
    }
    const labels: Record<string, string> = {};
    for (const [repo, label] of Object.entries(block["labels"])) {
        if (typeof label === "string") {
            labels[repo] = label;
        }
    }
    const summary: ProjectLinear = { team: block["team"], labels };
    if (typeof block["mapping"] === "string") {
        summary.mapping = block["mapping"];
    }
    return summary;
}
