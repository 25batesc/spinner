// The Linear tickets of a session (`../protocol/linear.ts`). `wanted_tickets` is the pure
// half: from the session and the project's block, the ticket each pull request should have,
// its stage, and the parent of each unit with several. `sync_linear` is the other half: it
// compares the wanted tickets with the ones the session's `linear` block records and sends
// Linear only the difference, so a round in which nothing moved makes no call. The plugin
// runs it after the poller read GitHub and after the release round (`index.ts`,
// `release.ts`). Sessions are read and written through a `TicketStore` (`store.ts`).
//
// A pull request's ticket is found before it is made: when Linear already links a ticket to
// the pull request (its own GitHub link), the daemon adopts that ticket and never rewrites
// its title or description.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePr, ChangeView, PullRequest, Session } from "@spinner/protocol";
import {
    LINEAR_CLOSING_STAGES,
    LINEAR_LINKED_MAX,
    LINEAR_MENTIONS_MAX,
    LINEAR_PROGRESS_STAGES,
    LINEAR_SKIPPED_MAX,
    LINEAR_TICKETS_MAX,
    LINEAR_TITLE_CHARS_MAX,
    linear_ids_in,
    linear_production,
    linear_signature,
    parse_linear_ref,
    type LinearConfig,
    type LinearLinked,
    type LinearLinkedBy,
    type LinearSkipped,
    type LinearStage,
    type LinearTicket,
    type LinearWanted,
    type SessionLinear,
} from "../protocol/linear.js";
import type { TicketSession, TicketStore } from "./store.js";

/** A team as the sync needs it: the ids behind the names of `spinner.yaml`. */
export interface LinearTeam {
    id: string;
    /** The user the API key belongs to: the assignee of a ticket the daemon makes. */
    viewer_id: string;
    states: { id: string; name: string; type: string }[];
    labels: { id: string; name: string }[];
}

export interface LinearIssue {
    id: string;
    identifier: string;
    url: string;
    title: string;
    state: { name: string; type: string };
    /** The identifier of the parent, or null. */
    parent: string | null;
    /** The assignee's name, when the query asked for it. */
    assignee?: string | null;
}

export interface LinearIssueInput {
    team_id: string;
    title: string;
    description: string;
    state_id: string;
    assignee_id: string;
    label_ids: string[];
    parent_id: string | null;
}

export interface LinearIssueChange {
    title?: string;
    description?: string;
    state_id?: string;
    parent_id?: string;
}

/** Linear as the sync uses it. `linear-client.ts` is the real one; a test passes a fake. */
export interface LinearApi {
    /** The team with `key`; throws when the workspace has none. */
    team(key: string): Promise<LinearTeam>;
    /** The ticket Linear links to a pull request's URL, or null. */
    issue_for_url(url: string): Promise<LinearIssue | null>;
    /** Linear's id, or an identifier such as `GKA-2688`. Null when Linear has no such issue. */
    issue(id: string): Promise<LinearIssue | null>;
    create_issue(input: LinearIssueInput): Promise<LinearIssue>;
    update_issue(id: string, change: LinearIssueChange): Promise<void>;
    /** Attaches the pull request to the ticket, as Linear's own GitHub link. */
    link_pr(issue_id: string, url: string): Promise<void>;
    /** Makes a label of the team and answers its id. */
    create_label(team_id: string, name: string): Promise<string>;
}

/** One sync sends at most this many writes; the rest goes with the next round. */
export const LINEAR_WRITES_PER_ROUND_MAX = 20;
/**
 * One round reads at most this many linked tickets. Fifty linked tickets therefore take
 * three rounds, not fifty calls.
 */
export const LINEAR_READS_PER_ROUND_MAX = 20;

/** State types a ticket has left the work with. */
export const FINAL_STATE_TYPES: readonly string[] = ["completed", "canceled", "duplicate"];

/** The state name the daemon last wanted for a ticket; null before its first write. */
function last_sent_state(ticket: LinearTicket): string | null {
    try {
        const parts: unknown = JSON.parse(ticket.synced);
        return Array.isArray(parts) && typeof parts[1] === "string" ? parts[1] : null;
    } catch {
        return null;
    }
}

/**
 * True when the ticket's state is not the daemon's to move. A person who put the ticket in
 * a final state (done, cancelled, a duplicate) keeps it there; a ticket the daemon itself
 * closed, for a hold or a dropped pull request, it may open again. An adopted ticket is
 * never closed by a hold or a dropped pull request.
 */
function state_kept(ticket: LinearTicket, current: LinearIssue, stage: LinearStage): boolean {
    if (ticket.adopted === true && LINEAR_CLOSING_STAGES.includes(stage)) {
        return true;
    }
    const final = FINAL_STATE_TYPES.includes(current.state.type);
    const ours = last_sent_state(ticket)?.toLowerCase() === current.state.name.toLowerCase();
    return final && !ours;
}

interface UnitPr {
    change: ChangeView;
    pr: ChangePr & { url: string };
}

interface StagedPr extends UnitPr {
    stage: LinearStage;
}

function is_open(pr: Pick<ChangePr, "state">): boolean {
    return pr.state === "open" || pr.state === "draft";
}

/**
 * Where a pull request's ticket stands. A hold on its group closes the ticket of an open
 * pull request for as long as it lasts; a merged or closed one keeps its own stage. A merged
 * pull request is `done` when the project names no production branch for its repo, when it
 * was merged into that branch, or when its change was found there (`release.ts`); until
 * then it is `staged`. Null: GitHub was not asked yet where it was merged.
 */
export function stage_of(
    pr: ChangePr,
    held: boolean,
    ticket: LinearTicket | undefined,
    production: string | null,
): LinearStage | null {
    if (is_open(pr)) {
        return held ? "hold" : "working";
    }
    if (pr.state === "closed") {
        return "closed";
    }
    if (production === null || ticket?.released !== undefined) {
        return "done";
    }
    if (ticket?.merge === undefined) {
        return null;
    }
    return ticket.merge.base === production ? "done" : "staged";
}

/**
 * A parent is on hold with its unit, else as far as its least advanced pull request. A
 * dropped pull request does not hold it back; a parent whose pull requests were all dropped
 * is closed.
 */
function parent_stage(stages: readonly LinearStage[]): LinearStage {
    assert.ok(stages.length > 0, "a parent has at least one pull request");
    for (const stage of ["hold", ...LINEAR_PROGRESS_STAGES] as const) {
        if (stages.includes(stage)) {
            return stage;
        }
    }
    return "closed";
}

function cut(title: string): string {
    return title.replace(/\s+/g, " ").trim().slice(0, LINEAR_TITLE_CHARS_MAX);
}

/**
 * Pure: the tickets the session should have. A unit is a group of changes, or a change in
 * no group. Each pull request of a unit that is open, or that already has a ticket, wants a
 * ticket; a unit with two or more of those wants a parent over them. A pull request that
 * ended before it had a ticket gets none after the fact. A unit with a merged pull request
 * whose merge is not read yet wants nothing this round: no ticket is moved on a guess.
 */
export function wanted_tickets(read: TicketSession, config: LinearConfig): LinearWanted[] {
    const { session } = read;
    const stored: SessionLinear = read.linear ?? { prs: {}, parents: {} };
    const groups = session.groups ?? [];
    const units = new Map<string, UnitPr[]>();
    for (const change of read.changes) {
        const group = groups.find((entry) => entry.id === change.group);
        const unit = group?.id ?? change.id;
        for (const pr of change.prs) {
            if (pr.url !== null) {
                const entries = units.get(unit) ?? [];
                entries.push({ change, pr: { ...pr, url: pr.url } });
                units.set(unit, entries);
            }
        }
    }
    const footer = `Spinner session ${session.id}: ${session.title}`;
    const wanted: LinearWanted[] = [];
    for (const [unit, entries] of units) {
        const group = groups.find((entry) => entry.id === unit);
        const held = group?.hold !== undefined;
        const live = entries.filter(({ pr }) => is_open(pr) || stored.prs[pr.url] !== undefined);
        const purpose = group === undefined || group.purpose === "" ? [] : [group.purpose, ""];
        const opened = live.some(({ pr }) => is_open(pr));
        // A parent is made while the unit has an open pull request. Two tickets whose pull
        // requests both ended before they were one unit stay as they are.
        const child = live.length >= 2 && (opened || stored.parents[unit] !== undefined);
        const staged: StagedPr[] = [];
        for (const { change, pr } of live) {
            const production = linear_production(config, pr.repo);
            const stage = stage_of(pr, held, stored.prs[pr.url], production);
            if (stage !== null) {
                staged.push({ change, pr, stage });
            }
        }
        if (staged.length < live.length) {
            continue;
        }
        for (const { change, pr, stage } of staged) {
            wanted.push({
                kind: "pr",
                key: pr.url,
                unit,
                repo: pr.repo,
                title: cut(pr.title ?? change.title),
                description: [...purpose, `Pull request: ${pr.url}`, "", footer].join("\n"),
                stage,
                child,
                create: is_open(pr),
            });
        }
        if (child) {
            const first = (live[0] as UnitPr).change;
            wanted.push({
                kind: "parent",
                key: unit,
                unit,
                repo: null,
                title: cut(group?.name ?? first.title),
                description: [...purpose, footer].join("\n"),
                stage: parent_stage(staged.map((entry) => entry.stage)),
                child: false,
                create: opened,
            });
        }
    }
    // Parents first: a child names its parent's id.
    return [
        ...wanted.filter((ticket) => ticket.kind === "parent"),
        ...wanted.filter((ticket) => ticket.kind === "pr"),
    ];
}

function ticket_of(stored: SessionLinear, wanted: LinearWanted): LinearTicket | undefined {
    return wanted.kind === "parent" ? stored.parents[wanted.key] : stored.prs[wanted.key];
}

/** The signature a ticket has when it is as wanted. An adopted ticket keeps its own words. */
function signature_of(
    wanted: LinearWanted,
    ticket: LinearTicket | undefined,
    config: LinearConfig,
    parent: string | null,
): string {
    const words = ticket?.adopted === true ? { title: ticket.title, description: "" } : wanted;
    return linear_signature(words, config.states[wanted.stage], parent);
}

/** Pure: the wanted tickets that Linear does not have as wanted yet. */
export function linear_work(read: TicketSession, config: LinearConfig): LinearWanted[] {
    const stored: SessionLinear = read.linear ?? { prs: {}, parents: {} };
    return wanted_tickets(read, config).filter((wanted) => {
        const ticket = ticket_of(stored, wanted);
        if (ticket === undefined) {
            return wanted.create;
        }
        const parent = wanted.child ? (stored.parents[wanted.unit]?.identifier ?? null) : null;
        // A child whose parent is not made yet is work: the parent comes first in the round.
        const expected = wanted.child && parent === null ? "pending" : parent;
        return ticket.synced !== signature_of(wanted, ticket, config, expected);
    });
}

export interface LinearSyncDeps {
    store: TicketStore;
    api: LinearApi;
    log: (line: string) => void;
}

/**
 * Makes and updates the session's tickets until they are as wanted, at most
 * `LINEAR_WRITES_PER_ROUND_MAX` writes. Each ticket is recorded in `session.yaml` right
 * after its write, on a fresh read of the file, so a failure in the middle never makes a
 * ticket twice. Returns the number of tickets written.
 */
export async function sync_linear(
    deps: LinearSyncDeps,
    dir: string,
    config: LinearConfig,
): Promise<number> {
    const first = deps.store.read(dir);
    if (first === null || linear_work(first, config).length === 0) {
        return 0;
    }
    const team = await deps.api.team(config.team);
    let written = 0;
    for (let round = 0; round < LINEAR_WRITES_PER_ROUND_MAX; round += 1) {
        // Read again per ticket: the write before changed the file, and a child reads its
        // parent's id from it.
        const read = deps.store.read(dir);
        if (read === null) {
            break;
        }
        const next = linear_work(read, config)[0];
        if (next === undefined) {
            break;
        }
        const stored: SessionLinear = read.linear ?? { prs: {}, parents: {} };
        const count = Object.keys(stored.prs).length + Object.keys(stored.parents).length;
        if (ticket_of(stored, next) === undefined && count >= LINEAR_TICKETS_MAX) {
            deps.log(`linear ${dir}: ${LINEAR_TICKETS_MAX} tickets; no more are made`);
            break;
        }
        const ticket = await write_ticket(deps, team, config, stored, next);
        record_ticket(deps.store, dir, next, ticket);
        deps.log(`linear ${dir}: ${ticket.identifier} ${ticket.state} (${next.title})`);
        written += 1;
    }
    return written;
}

export function state_id(team: LinearTeam, name: string): string {
    const state = team.states.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (state === undefined) {
        const names = team.states.map((entry) => entry.name).join(", ");
        throw new Error(`the Linear team has no state "${name}" (it has: ${names})`);
    }
    return state.id;
}

/** The ids of the repo's label; the label is made when the team does not have it. */
async function label_ids(
    api: LinearApi,
    team: LinearTeam,
    config: LinearConfig,
    repo: string | null,
): Promise<string[]> {
    const name = repo === null ? undefined : config.labels[repo];
    if (name === undefined) {
        return [];
    }
    const known = team.labels.find((label) => label.name.toLowerCase() === name.toLowerCase());
    if (known !== undefined) {
        return [known.id];
    }
    const id = await api.create_label(team.id, name);
    team.labels.push({ id, name });
    return [id];
}

/** Makes, adopts or updates one ticket in Linear, and answers it as the session records it. */
async function write_ticket(
    deps: LinearSyncDeps,
    team: LinearTeam,
    config: LinearConfig,
    stored: SessionLinear,
    wanted: LinearWanted,
): Promise<LinearTicket> {
    const { api } = deps;
    const parent = wanted.child ? stored.parents[wanted.unit] : undefined;
    assert.ok(!wanted.child || parent !== undefined, "a child is written after its parent");
    const parent_name = parent?.identifier ?? null;
    const state_name = config.states[wanted.stage];
    const wanted_state = state_id(team, state_name);
    const known = ticket_of(stored, wanted);
    if (known === undefined) {
        const linked = wanted.kind === "pr" ? await api.issue_for_url(wanted.key) : null;
        if (linked === null) {
            const made = await api.create_issue({
                team_id: team.id,
                title: wanted.title,
                description: wanted.description,
                state_id: wanted_state,
                assignee_id: team.viewer_id,
                label_ids: await label_ids(api, team, config, wanted.repo),
                parent_id: parent?.id ?? null,
            });
            const ticket: LinearTicket = {
                id: made.id,
                identifier: made.identifier,
                url: made.url,
                title: wanted.title,
                state: state_name,
                parent: parent_name,
                synced: signature_of(wanted, undefined, config, parent_name),
            };
            if (wanted.kind === "parent") {
                return ticket;
            }
            // The ticket exists from here on. When the attach fails it is recorded as
            // unlinked, so the next round attaches it instead of making a second ticket.
            try {
                await api.link_pr(made.id, wanted.key);
                return ticket;
            } catch (error) {
                deps.log(`linear: ${made.identifier} is made, not linked yet: ${String(error)}`);
                return { ...ticket, synced: "", unlinked: true };
            }
        }
        const adopted: LinearTicket = {
            id: linked.id,
            identifier: linked.identifier,
            url: linked.url,
            title: linked.title,
            state: linked.state.name,
            parent: linked.parent,
            synced: "",
            adopted: true,
        };
        return update_ticket(api, config, stored, wanted, adopted, linked, wanted_state);
    }
    if (known.unlinked === true) {
        await api.link_pr(known.id, wanted.key);
    }
    const current = await api.issue(known.id);
    if (current === null) {
        // The ticket was deleted in Linear. It is not made again: somebody removed it.
        return { ...known, synced: signature_of(wanted, known, config, parent_name) };
    }
    return update_ticket(api, config, stored, wanted, known, current, wanted_state);
}

/**
 * Sends what differs. A state is sent when the state the daemon wants for the ticket is
 * another than the one it last wanted: the stage changed, or the spec renamed the stage's
 * state. It is never sent because a person moved the ticket since, so a state set by hand
 * stays until the daemon wants a new one, and `state_kept` holds even then. A ticket under
 * a parent that a person gave it keeps that parent; one under a parent the daemon made
 * moves when its unit changed (a change that joined a group).
 */
async function update_ticket(
    api: LinearApi,
    config: LinearConfig,
    stored: SessionLinear,
    wanted: LinearWanted,
    ticket: LinearTicket,
    current: LinearIssue,
    wanted_state: string,
): Promise<LinearTicket> {
    const parent = wanted.child ? stored.parents[wanted.unit] : undefined;
    const ours = Object.values(stored.parents).some(
        (entry) => entry.identifier === current.parent,
    );
    const state_name = config.states[wanted.stage];
    const change: LinearIssueChange = {};
    const kept = state_kept(ticket, current, wanted.stage);
    const is_wanted = (name: string | null): boolean =>
        name?.toLowerCase() === state_name.toLowerCase();
    const moves = !kept && !is_wanted(last_sent_state(ticket)) && !is_wanted(current.state.name);
    if (moves) {
        change.state_id = wanted_state;
    }
    const reparent =
        parent !== undefined &&
        current.parent !== parent.identifier &&
        (current.parent === null || ours);
    if (reparent) {
        change.parent_id = parent.id;
    }
    if (ticket.adopted !== true) {
        change.title = wanted.title;
        change.description = wanted.description;
    }
    if (Object.keys(change).length > 0) {
        await api.update_issue(ticket.id, change);
    }
    const parent_name = parent?.identifier ?? null;
    const title = ticket.adopted === true ? current.title : wanted.title;
    const linked = { ...ticket };
    delete linked.unlinked;
    const next: LinearTicket = {
        ...linked,
        title,
        state: moves ? state_name : current.state.name,
        parent: reparent ? parent_name : current.parent,
        synced: "",
    };
    return { ...next, synced: signature_of(wanted, next, config, parent_name) };
}

/** Writes one ticket into the session's block, on the file as it is now. */
function record_ticket(
    store: TicketStore,
    dir: string,
    wanted: LinearWanted,
    ticket: LinearTicket,
): void {
    const read = store.read(dir);
    assert.ok(read !== null, `${dir} must read back to record ${ticket.identifier}`);
    const linear: SessionLinear = read.linear ?? { prs: {}, parents: {} };
    if (wanted.kind === "parent") {
        linear.parents[wanted.key] = ticket;
    } else {
        linear.prs[wanted.key] = ticket;
    }
    store.write(dir, linear);
}

/** The lead's brief. The paste itself is not stored; the title is often its first line. */
const LEAD_BRIEF = join("agents", "lead", "BRIEF.md");
/** A brief longer than this is not a ticket list. The finder reads no transcript. */
const OPENING_CHARS_MAX = 8_000;
const BRANCH_SHOWN_MAX = 40;
const ID_HINT = /[A-Za-z][A-Za-z0-9]*-\d+/;

export const LINEAR_NO_KEY = "Linear has no API key. Put LINEAR_API_KEY in ~/.spinner/env.";

export interface LinearMention {
    identifier: string;
    found_in: string;
}

function same_id(left: string, right: string): boolean {
    return left.toLowerCase() === right.toLowerCase();
}

function ticket_ids(linear: SessionLinear): string[] {
    return [
        ...Object.values(linear.prs).map((ticket) => ticket.identifier),
        ...Object.values(linear.parents).map((ticket) => ticket.identifier),
        ...(linear.linked ?? []).map((ticket) => ticket.identifier),
    ];
}

function already_ticket(linear: SessionLinear, identifier: string): boolean {
    return ticket_ids(linear).some((id) => same_id(id, identifier));
}

function block_of(read: TicketSession): SessionLinear {
    return read.linear ?? { prs: {}, parents: {} };
}

/** Drops empty lists so a session with no tickets stores what it stored before linking. */
function tidy(linear: SessionLinear): SessionLinear | undefined {
    const linked = linear.linked ?? [];
    const skipped = linear.skipped ?? [];
    const next: SessionLinear = { prs: linear.prs, parents: linear.parents };
    if (linked.length > 0) {
        next.linked = linked;
    }
    if (skipped.length > 0) {
        next.skipped = skipped;
    }
    if ((linear.refresh_from ?? 0) > 0 && linked.length > 0) {
        next.refresh_from = (linear.refresh_from ?? 0) % linked.length;
    }
    const empty = Object.keys(next.prs).length === 0 && Object.keys(next.parents).length === 0;
    if (empty && next.linked === undefined && next.skipped === undefined) {
        return undefined;
    }
    return next;
}

function edit_linear(store: TicketStore, dir: string, edit: (linear: SessionLinear) => void): void {
    const read = store.read(dir);
    assert.ok(read !== null, `${dir} must read back to record a linked ticket`);
    const linear = block_of(read);
    edit(linear);
    store.write(dir, tidy(linear));
}

function push_skip(
    skipped: readonly LinearSkipped[] | undefined,
    identifier: string,
    why: LinearSkipped["why"],
): LinearSkipped[] {
    const rest = (skipped ?? []).filter((entry) => !same_id(entry.identifier, identifier));
    rest.push({ identifier, why });
    return rest.slice(-LINEAR_SKIPPED_MAX);
}

/**
 * True when a round should look for a ticket id. A session titled like the operator's
 * `fix(weighting) (GKA-2688)` has no pull request yet and no `linear` block.
 */
export function may_link(read: TicketSession): boolean {
    const { session } = read;
    if ((read.linear?.linked?.length ?? 0) > 0 || (read.linear?.skipped?.length ?? 0) > 0) {
        return true;
    }
    if (ID_HINT.test(session.title) || ID_HINT.test(session.branch)) {
        return true;
    }
    for (const change of session.changes ?? []) {
        if (ID_HINT.test(change.branch)) {
            return true;
        }
        for (const repo of Object.values(change.repos)) {
            if (repo.pr?.title !== undefined && ID_HINT.test(repo.pr.title)) {
                return true;
            }
        }
    }
    for (const repo of Object.values(session.repos ?? {})) {
        if (repo.pr?.title !== undefined && ID_HINT.test(repo.pr.title)) {
            return true;
        }
    }
    return false;
}

/** The lead brief, bounded. Absent for a session that has no lead. Not a transcript. */
export function opening_text(session_path: string): string {
    const file = join(session_path, LEAD_BRIEF);
    if (!existsSync(file)) {
        return "";
    }
    try {
        return readFileSync(file, "utf8").slice(0, OPENING_CHARS_MAX);
    } catch {
        return "";
    }
}

function cut_branch(branch: string): string {
    if (branch.length <= BRANCH_SHOWN_MAX) {
        return branch;
    }
    return `${branch.slice(0, BRANCH_SHOWN_MAX - 1)}\u2026`;
}

function add_ids(found: LinearMention[], text: string, team: string, where: string): void {
    for (const identifier of linear_ids_in(text, team)) {
        if (found.some((entry) => same_id(entry.identifier, identifier))) {
            continue;
        }
        if (found.length >= LINEAR_MENTIONS_MAX) {
            return;
        }
        found.push({ identifier, found_in: where });
    }
}

function pr_titles(session: Session): { number: number; title: string }[] {
    const listed: (PullRequest | null | undefined)[] = [
        ...Object.values(session.repos ?? {}).map((repo) => repo.pr),
        ...(session.changes ?? []).flatMap((change) =>
            Object.values(change.repos).map((repo) => repo.pr),
        ),
    ];
    const titles: { number: number; title: string }[] = [];
    for (const pr of listed) {
        if (pr?.title !== undefined && pr.title !== "") {
            titles.push({ number: pr.number, title: pr.title });
        }
    }
    return titles;
}

/**
 * Identifiers of `team` in the title, the lead brief, the branch names and the pull request
 * titles. The first place an id is seen is the one recorded.
 */
export function ticket_mentions(
    read: TicketSession,
    team: string,
    opening: string,
): LinearMention[] {
    const { session } = read;
    const found: LinearMention[] = [];
    add_ids(found, session.title, team, "title");
    if (opening.trim().length > 0) {
        add_ids(found, opening, team, "first message");
    }
    const branches = [session.branch, ...(session.changes ?? []).map((change) => change.branch)];
    for (const branch of branches) {
        add_ids(found, branch, team, `branch ${cut_branch(branch)}`);
    }
    for (const pr of pr_titles(session)) {
        add_ids(found, pr.title, team, `PR #${pr.number} title`);
    }
    return found;
}

function linked_from(
    issue: LinearIssue,
    linked_by: LinearLinkedBy,
    found_in: string | undefined,
    at: string,
): LinearLinked {
    return {
        id: issue.id,
        identifier: issue.identifier,
        url: issue.url,
        title: issue.title,
        state: issue.state.name,
        state_type: issue.state.type,
        assignee: issue.assignee ?? null,
        linked_by,
        ...(found_in === undefined ? {} : { found_in }),
        at,
    };
}

/** Stores a linked ticket and forgets a skip of the same id, so a hand link wins. */
function store_linked(store: TicketStore, dir: string, ticket: LinearLinked): void {
    edit_linear(store, dir, (linear) => {
        const linked = (linear.linked ?? []).filter(
            (entry) => !same_id(entry.identifier, ticket.identifier),
        );
        linked.push(ticket);
        linear.linked = linked.slice(-LINEAR_LINKED_MAX);
        const skipped = (linear.skipped ?? []).filter(
            (entry) => !same_id(entry.identifier, ticket.identifier),
        );
        linear.skipped = skipped;
    });
}

function remember_missing(store: TicketStore, dir: string, identifier: string): void {
    edit_linear(store, dir, (linear) => {
        linear.skipped = push_skip(linear.skipped, identifier, "missing");
    });
}

/**
 * Links a ticket the operator named. Reads Linear and writes only `session.yaml`. A refusal
 * is a sentence; a missing issue is remembered so the finder does not ask again.
 */
export async function link_ticket(
    deps: LinearSyncDeps,
    dir: string,
    raw: string,
): Promise<{ ticket: LinearLinked } | { error: string }> {
    const ref = parse_linear_ref(raw);
    if (ref === null) {
        return { error: "Give a ticket id like GKA-2688, or a Linear URL." };
    }
    const read = deps.store.read(dir);
    if (read === null) {
        return { error: `no session ${dir}` };
    }
    const linear = block_of(read);
    if (already_ticket(linear, ref)) {
        return { error: `${ref} is already a ticket of this session.` };
    }
    if ((linear.linked ?? []).length >= LINEAR_LINKED_MAX) {
        return { error: `This session already has ${LINEAR_LINKED_MAX} linked tickets.` };
    }
    let issue: LinearIssue | null;
    try {
        issue = await deps.api.issue(ref);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deps.log(`linear ${dir}: ${message}`);
        return { error: "Linear did not answer. Try the link again." };
    }
    if (issue === null) {
        remember_missing(deps.store, dir, ref);
        return { error: `Linear has no ticket ${ref}.` };
    }
    const ticket = linked_from(issue, "operator", undefined, new Date().toISOString());
    store_linked(deps.store, dir, ticket);
    return { ticket };
}

/**
 * Removes a linked ticket. A pull request's ticket stays: it follows the pull request.
 * Unlinking a found ticket is remembered, so the finder does not store it again.
 */
export function unlink_ticket(store: TicketStore, dir: string, identifier: string): string | null {
    const read = store.read(dir);
    if (read === null) {
        return `no session ${dir}`;
    }
    const linear = block_of(read);
    const hit = (linear.linked ?? []).find((entry) => same_id(entry.identifier, identifier));
    if (hit === undefined) {
        const pr = Object.values(linear.prs).find((entry) => same_id(entry.identifier, identifier));
        if (pr !== undefined) {
            return `${pr.identifier} follows a pull request. It is not removed here.`;
        }
        const parent = Object.values(linear.parents).find((entry) =>
            same_id(entry.identifier, identifier),
        );
        if (parent !== undefined) {
            return `${parent.identifier} is a parent ticket. It is not removed here.`;
        }
        return `${identifier} is not a linked ticket of this session.`;
    }
    edit_linear(store, dir, (current) => {
        const linked = (current.linked ?? []).filter(
            (entry) => !same_id(entry.identifier, hit.identifier),
        );
        current.linked = linked;
        if (hit.linked_by === "found") {
            current.skipped = push_skip(current.skipped, hit.identifier, "unlinked");
        }
        if ((current.refresh_from ?? 0) >= linked.length) {
            current.refresh_from = 0;
        }
    });
    return null;
}

function message_of(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Fetches identifiers the session names and does not already have. Returns reads used. */
async function find_linked(
    deps: LinearSyncDeps,
    dir: string,
    team: string,
    budget: number,
): Promise<number> {
    const read = deps.store.read(dir);
    if (read === null) {
        return 0;
    }
    const linear = block_of(read);
    const mentions = ticket_mentions(read, team, opening_text(read.path));
    const pending = mentions.filter((mention) => {
        if (already_ticket(linear, mention.identifier)) {
            return false;
        }
        const skip = (linear.skipped ?? []).find((entry) =>
            same_id(entry.identifier, mention.identifier),
        );
        return skip === undefined;
    });
    let used = 0;
    let stored = linear.linked?.length ?? 0;
    for (const mention of pending) {
        if (used >= budget || stored >= LINEAR_LINKED_MAX) {
            break;
        }
        used += 1;
        let issue: LinearIssue | null;
        try {
            issue = await deps.api.issue(mention.identifier);
        } catch (error) {
            deps.log(`linear ${dir}: ${message_of(error)}`);
            continue;
        }
        if (issue === null) {
            remember_missing(deps.store, dir, mention.identifier);
            continue;
        }
        store_linked(
            deps.store,
            dir,
            linked_from(issue, "found", mention.found_in, new Date().toISOString()),
        );
        stored += 1;
    }
    if (stored >= LINEAR_LINKED_MAX && pending.length > used) {
        deps.log(`linear ${dir}: ${LINEAR_LINKED_MAX} linked tickets; no more are stored`);
    }
    return used;
}

function apply_read(
    store: TicketStore,
    dir: string,
    identifier: string,
    issue: LinearIssue,
): void {
    edit_linear(store, dir, (linear) => {
        const linked = linear.linked ?? [];
        const index = linked.findIndex((entry) => same_id(entry.identifier, identifier));
        const current = linked[index];
        if (current === undefined) {
            return;
        }
        // A read refreshes what the row shows. It never becomes a write to Linear.
        linked[index] = {
            ...current,
            id: issue.id,
            url: issue.url,
            title: issue.title,
            state: issue.state.name,
            state_type: issue.state.type,
            assignee: issue.assignee ?? null,
        };
        linear.linked = linked;
    });
}

/**
 * Refreshes a slice of the linked tickets, round-robin. A linked ticket is read and never
 * written: no state change, no comment, no attachment, no label, no rename. Stricter than
 * an adopted ticket, which the daemon may still move.
 */
async function refresh_linked(deps: LinearSyncDeps, dir: string, budget: number): Promise<void> {
    const read = deps.store.read(dir);
    if (read === null) {
        return;
    }
    const linked = read.linear?.linked ?? [];
    if (linked.length === 0 || budget <= 0) {
        return;
    }
    const start = (read.linear?.refresh_from ?? 0) % linked.length;
    const count = Math.min(budget, linked.length);
    for (let step = 0; step < count; step += 1) {
        const ticket = linked[(start + step) % linked.length];
        if (ticket === undefined) {
            continue;
        }
        try {
            const issue = await deps.api.issue(ticket.id);
            if (issue === null) {
                deps.log(`linear ${dir}: ${ticket.identifier} was not found`);
                continue;
            }
            apply_read(deps.store, dir, ticket.identifier, issue);
        } catch (error) {
            deps.log(`linear ${dir}: ${message_of(error)}`);
        }
    }
    const next = (start + count) % linked.length;
    edit_linear(deps.store, dir, (linear) => {
        linear.refresh_from = next;
    });
}

/**
 * The linked half of a session's round, after the pull-request tickets. `team` null means the
 * project names none: stored tickets are still refreshed, and nothing is searched for.
 */
export async function sync_linked(
    deps: LinearSyncDeps,
    dir: string,
    team: string | null,
): Promise<void> {
    let budget = LINEAR_READS_PER_ROUND_MAX;
    if (team !== null && budget > 0) {
        budget -= await find_linked(deps, dir, team, budget);
    }
    await refresh_linked(deps, dir, budget);
}

/** True when a pull request of the session, in any of its changes, is open or a draft. */
function has_open_pr(session: Session): boolean {
    const changes = [session.repos ?? {}, ...(session.changes ?? []).map((change) => change.repos)];
    return changes.some((repos) =>
        Object.values(repos).some((entry) => entry.pr != null && is_open(entry.pr)),
    );
}

/**
 * The plugin's work in one poll round, after GitHub was read. A session is looked at when
 * it already has tickets or one of its pull requests is open; its project must name a
 * Linear team. `config_of` answers that project's block for a session directory. A failure
 * is logged and the next session goes on: Linear never stops a round.
 */
export async function sync_round(
    deps: LinearSyncDeps,
    dirs: readonly string[],
    config_of: (dir: string) => LinearConfig | undefined,
): Promise<void> {
    for (const dir of dirs) {
        try {
            const read = deps.store.read(dir);
            if (read === null) {
                continue;
            }
            // A title like `(GKA-2688)` has no pull request yet. It is still searched.
            if (read.linear === undefined && !has_open_pr(read.session) && !may_link(read)) {
                continue;
            }
            const linear = config_of(dir);
            if (linear !== undefined) {
                await sync_linear(deps, dir, linear);
            }
            // After the pull-request tickets. A linked ticket is read here and never written.
            if (linear !== undefined || (read.linear?.linked?.length ?? 0) > 0) {
                await sync_linked(deps, dir, linear?.team ?? null);
            }
        } catch (error) {
            deps.log(`linear ${dir}: ${message_of(error)}`);
        }
    }
}
