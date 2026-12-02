// Finds in production the changes of the tickets that are `staged`, so each becomes `done`
// (the operator's ask of 2026-12-01). It runs before the ticket sync of a poll round, only
// for a project that names a production branch, and reads GitHub through `github.ts`.
//
// A session ends before its release happens. The tickets that wait are therefore kept in
// the plugin's store (`PluginContext.store`), outside the sessions: a live session's
// entries are written again from its tickets each round, and an archived session's stay as
// they were until the change is found or `LINEAR_WAITING_DAYS_MAX` passed. For a live
// session a found release is recorded on the ticket and the sync that follows moves it; for
// an archived one the move is sent from here, because no sync will read that session again.
//
// One round costs GitHub, at most: `LINEAR_MERGE_READS_PER_ROUND_MAX` reads of a merged
// pull request (each pull request is asked once), one listing of
// `RELEASE_PAGES_PER_ROUND_MAX` pages per repository that has a ticket waiting, and
// `RELEASE_COMPARES_PER_ROUND_MAX` compare calls. A failure is logged in a sentence and
// asked again at the next round; one repository that fails does not stop another.
import type { PluginBlock, PluginJson, PluginStore } from "@spinner/protocol";
import {
    LINEAR_WAITING_DAYS_MAX,
    LINEAR_WAITING_MAX,
    linear_production,
    type LinearConfig,
    type LinearTicket,
    type LinearWaiting,
    type LinearWaitingStore,
} from "../protocol/linear.js";
import {
    RELEASE_PAGE_COMMITS,
    branch_contains,
    list_commits,
    pr_ref,
    read_merge,
    type Gh,
    type ProductionCommit,
} from "./github.js";
import type { TicketSession, TicketStore } from "./store.js";
import {
    FINAL_STATE_TYPES,
    LINEAR_WRITES_PER_ROUND_MAX,
    stage_of,
    state_id,
    wanted_tickets,
    type LinearApi,
} from "./sync.js";

/** Merged pull requests one round asks GitHub about. Each is asked once, then kept. */
export const LINEAR_MERGE_READS_PER_ROUND_MAX = 10;
/**
 * Pages of one listing in one round. A listing that is longer goes on from the next page
 * at the next round, and starts at the newest commit again once it reached the end.
 */
export const RELEASE_PAGES_PER_ROUND_MAX = 3;
/** Compare calls of one round, over every repository. The other tickets wait a round. */
export const RELEASE_COMPARES_PER_ROUND_MAX = 5;
/**
 * A listing starts this long before the oldest merge. A merge queue makes the merge commit
 * before GitHub marks the pull request merged, so the commit can be older than the merge.
 */
export const RELEASE_SINCE_MARGIN_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReleaseDeps {
    store: TicketStore;
    waiting: PluginStore;
    api: LinearApi;
    gh: Gh;
    log: (line: string) => void;
    now: () => Date;
}

/** A live session whose project names a Linear team. */
interface LiveSession {
    dir: string;
    config: LinearConfig;
}

/** A failure in one line: a failed `gh` prints its command and the cause on several. */
function one_line(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.trim().replace(/\s*\n\s*/g, " | ");
}

function text(value: PluginJson | undefined): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function block_of(value: PluginJson | undefined): PluginBlock {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value;
    }
    return {};
}

/** A text field of an entry of the store's file. Throws without it: a person can edit it. */
function field(block: PluginBlock, key: string): string {
    const value = text(block[key]);
    if (value === null) {
        throw new Error(`a waiting ticket has no ${key}`);
    }
    return value;
}

/** One entry of the store's file. Throws for what cannot be one. */
function waiting_entry(value: PluginJson): LinearWaiting {
    const block = block_of(value);
    const number = block["number"];
    const merged_at = field(block, "merged_at");
    if (typeof number !== "number" || Number.isNaN(Date.parse(merged_at))) {
        throw new Error("a waiting ticket has no pull request number or no merge time");
    }
    const entry: LinearWaiting = {
        id: field(block, "id"),
        identifier: field(block, "identifier"),
        session: field(block, "session"),
        pr: field(block, "pr"),
        slug: field(block, "slug"),
        number,
        production: field(block, "production"),
        merge_commit: field(block, "merge_commit"),
        merged_at,
        team: field(block, "team"),
        done_state: field(block, "done_state"),
    };
    const parent = block_of(block["parent"]);
    const parent_id = text(parent["id"]);
    const parent_name = text(parent["identifier"]);
    if (parent_id !== null && parent_name !== null) {
        entry.parent = { id: parent_id, identifier: parent_name };
    }
    const compared = text(block["compared"]);
    if (compared !== null) {
        entry.compared = compared;
    }
    return entry;
}

/**
 * The store's document as the finder works on it. An entry that cannot be one is left out
 * and said: the plugin wrote the file, so only a hand edit makes one.
 */
export function waiting_store(
    document: PluginBlock,
    log: (line: string) => void,
): LinearWaitingStore {
    const listed = document["waiting"];
    const waiting: LinearWaiting[] = [];
    for (const value of Array.isArray(listed) ? listed.slice(0, LINEAR_WAITING_MAX) : []) {
        try {
            waiting.push(waiting_entry(value));
        } catch (error) {
            log(`linear: its store holds an entry it cannot read (${one_line(error)}); ` +
                "the entry is left out");
        }
    }
    const pages: Record<string, number> = {};
    for (const [key, page] of Object.entries(block_of(document["pages"]))) {
        if (typeof page === "number" && Number.isInteger(page) && page > 1) {
            pages[key] = page;
        }
    }
    return { waiting, pages };
}

function expired(merged_at: string, now: Date): boolean {
    return now.getTime() - Date.parse(merged_at) > LINEAR_WAITING_DAYS_MAX * DAY_MS;
}

/**
 * Pure: the tickets of a live session that wait for production. A ticket's parent is named
 * when the parent itself waits, so that it is `done` with the last of its tickets even
 * after the session was archived.
 */
export function waiting_of(read: TicketSession, config: LinearConfig): LinearWaiting[] {
    const stored = read.linear;
    if (stored === undefined) {
        return [];
    }
    const wanted = wanted_tickets(read, config);
    const waiting: LinearWaiting[] = [];
    for (const pr of read.changes.flatMap((change) => change.prs)) {
        const ticket = pr.url === null ? undefined : stored.prs[pr.url];
        const ref = pr.url === null ? null : pr_ref(pr.url);
        const production = linear_production(config, pr.repo);
        if (
            pr.url === null || ticket?.merge === undefined || ref === null ||
            production === null || stage_of(pr, false, ticket, production) !== "staged"
        ) {
            continue;
        }
        const entry: LinearWaiting = {
            id: ticket.id, identifier: ticket.identifier, session: read.dir, pr: pr.url,
            slug: ref.slug, number: ref.number, production,
            merge_commit: ticket.merge.commit, merged_at: ticket.merge.at,
            team: config.team, done_state: config.states.done,
        };
        const want = wanted.find((other) => other.kind === "pr" && other.key === pr.url);
        const parent = want === undefined ? undefined : stored.parents[want.unit];
        const parent_waits = wanted.some((other) =>
            other.kind === "parent" && other.unit === want?.unit && other.stage === "staged");
        if (want?.child === true && parent !== undefined && parent_waits) {
            entry.parent = { id: parent.id, identifier: parent.identifier };
        }
        waiting.push(entry);
    }
    return waiting;
}

/** The merged pull requests of a session that GitHub must be asked about, by URL. */
function unread_merges(read: TicketSession, config: LinearConfig): string[] {
    const urls: string[] = [];
    for (const change of read.changes) {
        for (const pr of change.prs) {
            const ticket = pr.url === null ? undefined : read.linear?.prs[pr.url];
            const known = ticket === undefined || ticket.merge !== undefined ||
                ticket.released !== undefined;
            if (pr.url === null || pr.state !== "merged" || known) {
                continue;
            }
            if (linear_production(config, pr.repo) !== null) {
                urls.push(pr.url);
            }
        }
    }
    return urls;
}

/** A session as its file is now; null when it is gone, archived, or does not load. */
function read_live(store: TicketStore, dir: string): TicketSession | null {
    try {
        return store.read(dir);
    } catch {
        // The ticket sync of this round reads the same file and says what is wrong with it.
        return null;
    }
}

/** Edits one pull request's ticket in the session as its file is now; false when gone. */
function edit_ticket(
    store: TicketStore,
    dir: string,
    url: string,
    edit: (ticket: LinearTicket) => void,
): boolean {
    const read = read_live(store, dir);
    const ticket = read?.linear?.prs[url];
    if (read?.linear === undefined || ticket === undefined) {
        return false;
    }
    edit(ticket);
    store.write(dir, read.linear);
    return true;
}

/**
 * Asks GitHub where each merged pull request went, once, and keeps the answer on its
 * ticket. After a failure the repository is not asked again in this round.
 */
async function read_merges(deps: ReleaseDeps, sessions: readonly LiveSession[]): Promise<void> {
    let left = LINEAR_MERGE_READS_PER_ROUND_MAX;
    const failed = new Set<string>();
    for (const { dir, config } of sessions) {
        const read = read_live(deps.store, dir);
        for (const url of read === null ? [] : unread_merges(read, config)) {
            const ref = pr_ref(url);
            if (ref === null || failed.has(ref.slug)) {
                continue;
            }
            if (left === 0) {
                deps.log(`linear: ${LINEAR_MERGE_READS_PER_ROUND_MAX} merged pull requests ` +
                    "were asked about in this round; the others are asked in the next");
                return;
            }
            left -= 1;
            const merge = await read_merge(deps.gh, ref).catch((error: unknown) => {
                failed.add(ref.slug);
                deps.log(`linear: GitHub did not say where the pull requests of ${ref.slug} ` +
                    `were merged (${one_line(error)}); it is asked again in the next round`);
                return null;
            });
            if (merge !== null) {
                edit_ticket(deps.store, dir, url, (ticket) => {
                    ticket.merge = merge;
                });
            }
        }
    }
}

/** A parent whose ticket is given up cannot be done by the others: they forget it. */
function forget_parents(waiting: readonly LinearWaiting[], gone: readonly LinearWaiting[]): void {
    const stuck = new Set(gone.map((entry) => entry.parent?.id));
    for (const entry of waiting) {
        if (entry.parent !== undefined && stuck.has(entry.parent.id)) {
            delete entry.parent;
        }
    }
}

/**
 * Writes the entries of the live sessions again from their tickets, and leaves the entries
 * of every other session as they are: it is archived, or its file does not read now. An
 * entry that stays keeps its `compared`. An entry past its age is not added: `drop_expired`
 * said so when it went, and its parent is not done by the others.
 */
function refresh_waiting(
    deps: ReleaseDeps,
    doc: LinearWaitingStore,
    sessions: readonly LiveSession[],
): void {
    const now = deps.now();
    const fresh = new Map<string, LinearWaiting[]>();
    for (const { dir, config } of sessions) {
        const read = read_live(deps.store, dir);
        if (read !== null) {
            fresh.set(dir, waiting_of(read, config));
        }
    }
    const before = new Map(doc.waiting.map((entry) => [entry.id, entry]));
    const next = doc.waiting.filter((entry) => !fresh.has(entry.session));
    const old: LinearWaiting[] = [];
    let refused = 0;
    for (const entry of [...fresh.values()].flat()) {
        if (expired(entry.merged_at, now)) {
            old.push(entry);
            continue;
        }
        if (next.length >= LINEAR_WAITING_MAX) {
            refused += 1;
            continue;
        }
        const compared = before.get(entry.id)?.compared;
        next.push(compared === undefined ? entry : { ...entry, compared });
    }
    if (refused > 0) {
        deps.log(`linear: ${LINEAR_WAITING_MAX} tickets wait for production; ${refused} ` +
            "more are not looked for until one of them is done");
    }
    forget_parents(next, old);
    doc.waiting = next;
}

/** Takes out the entries that waited too long, with one line each. */
function drop_expired(deps: ReleaseDeps, doc: LinearWaitingStore): void {
    const now = deps.now();
    const gone = doc.waiting.filter((entry) => expired(entry.merged_at, now));
    for (const entry of gone) {
        deps.log(`linear ${entry.session}: ${entry.identifier} was merged over ` +
            `${LINEAR_WAITING_DAYS_MAX} days ago and is not on ${entry.production} of ` +
            `${entry.slug}; it is no longer looked for`);
    }
    if (gone.length === 0) {
        return;
    }
    doc.waiting = doc.waiting.filter((entry) => !gone.includes(entry));
    forget_parents(doc.waiting, gone);
}

/** The tickets that wait on one production branch of one repository. */
interface WaitingGroup {
    /** `owner/name#branch`: the key of the listing's page in the store. */
    key: string;
    slug: string;
    branch: string;
    entries: LinearWaiting[];
}

function groups_of(waiting: readonly LinearWaiting[]): WaitingGroup[] {
    const groups = new Map<string, WaitingGroup>();
    for (const entry of waiting) {
        const key = `${entry.slug}#${entry.production}`;
        const group = groups.get(key) ??
            { key, slug: entry.slug, branch: entry.production, entries: [] };
        group.entries.push(entry);
        groups.set(key, group);
    }
    return [...groups.values()];
}

/**
 * True when the commit carries the pull request's change: it is the merge commit itself (a
 * release that merges the development branch), or its subject names the pull request as
 * GitHub writes it, `(#123)` (a squash that was cherry-picked keeps its subject). The
 * parentheses make it a whole token: `(#12)` is not in `(#123)`.
 */
export function carries(commit: ProductionCommit, entry: LinearWaiting): boolean {
    return commit.sha === entry.merge_commit || commit.subject.includes(`(#${entry.number})`);
}

interface Listing {
    /** The newest commit of the branch; null when the listing did not start there. */
    head: string | null;
    /** True when a listed commit brought another branch's history. */
    joins: boolean;
}

/**
 * One listing of a production branch, since the oldest merge among the group's tickets.
 * `found` gets the production commit of each ticket it finds, by the ticket's Linear id.
 * It stops when every ticket is found, at the last page, or at the page bound; at the
 * bound the next page is kept, so the next round goes on from there and skips nothing.
 */
async function list_group(
    deps: ReleaseDeps,
    group: WaitingGroup,
    pages: Record<string, number>,
    found: Map<string, string>,
): Promise<Listing> {
    const oldest = Math.min(...group.entries.map((entry) => Date.parse(entry.merged_at)));
    const since = new Date(oldest - RELEASE_SINCE_MARGIN_MS).toISOString();
    const listing: Listing = { head: null, joins: false };
    let page = pages[group.key] ?? 1;
    let ended = false;
    for (let read = 0; read < RELEASE_PAGES_PER_ROUND_MAX && !ended; read += 1) {
        const listed = await list_commits(deps.gh, group.slug, group.branch, since, page);
        if (page === 1) {
            listing.head = listed.commits[0]?.sha ?? null;
        }
        for (const commit of listed.commits) {
            listing.joins ||= commit.joins;
            for (const entry of group.entries) {
                if (!found.has(entry.id) && carries(commit, entry)) {
                    found.set(entry.id, commit.sha);
                }
            }
        }
        page += 1;
        ended = listed.last || group.entries.every((entry) => found.has(entry.id));
    }
    if (ended) {
        delete pages[group.key];
    } else {
        pages[group.key] = page;
        deps.log(`linear: ${group.branch} of ${group.slug} has more than ` +
            `${RELEASE_PAGES_PER_ROUND_MAX * RELEASE_PAGE_COMMITS} commits to read; the ` +
            `next round goes on from page ${page}`);
    }
    return listing;
}

/**
 * Asks GitHub whether the branch contains the merge commit of each ticket the listing did
 * not find, one call a ticket. It asks only when the listing brought another branch's
 * history (a release by a merge can carry a commit older than the listing), and once per
 * head of the branch: `compared` is that head. Returns the tickets left for another round.
 */
async function compare_group(
    deps: ReleaseDeps,
    group: WaitingGroup,
    listing: Listing,
    found: Map<string, string>,
    budget: { left: number },
): Promise<number> {
    const { head } = listing;
    if (head === null || !listing.joins) {
        return 0;
    }
    let left_over = 0;
    for (const entry of group.entries) {
        if (found.has(entry.id) || entry.compared === head) {
            continue;
        }
        if (budget.left === 0) {
            left_over += 1;
            continue;
        }
        budget.left -= 1;
        if (await branch_contains(deps.gh, group.slug, group.branch, entry.merge_commit)) {
            found.set(entry.id, entry.merge_commit);
        } else {
            entry.compared = head;
        }
    }
    return left_over;
}

/** The production commit of every waiting ticket whose change is in production now. */
async function find_releases(
    deps: ReleaseDeps,
    doc: LinearWaitingStore,
): Promise<Map<string, string>> {
    const groups = groups_of(doc.waiting);
    for (const key of Object.keys(doc.pages)) {
        if (!groups.some((group) => group.key === key)) {
            delete doc.pages[key];
        }
    }
    const found = new Map<string, string>();
    const budget = { left: RELEASE_COMPARES_PER_ROUND_MAX };
    let left_over = 0;
    for (const group of groups) {
        try {
            const listing = await list_group(deps, group, doc.pages, found);
            left_over += await compare_group(deps, group, listing, found, budget);
        } catch (error) {
            deps.log(`linear: GitHub did not answer for ${group.branch} of ${group.slug} ` +
                `(${one_line(error)}); it is read again in the next round`);
        }
    }
    if (left_over > 0) {
        deps.log(`linear: ${RELEASE_COMPARES_PER_ROUND_MAX} tickets were compared with ` +
            `their production branch in this round; ${left_over} more wait for the next`);
    }
    return found;
}

/**
 * Moves one ticket of an archived session to `done`. A ticket somebody ended (done,
 * cancelled, a duplicate) or deleted is left as it is. Returns the writes sent.
 */
async function finish_issue(
    deps: ReleaseDeps,
    entry: LinearWaiting,
    issue: { id: string; identifier: string },
): Promise<number> {
    const current = await deps.api.issue(issue.id);
    const wanted = entry.done_state.toLowerCase();
    if (
        current === null || FINAL_STATE_TYPES.includes(current.state.type) ||
        current.state.name.toLowerCase() === wanted
    ) {
        return 0;
    }
    const team = await deps.api.team(entry.team);
    await deps.api.update_issue(issue.id, { state_id: state_id(team, entry.done_state) });
    deps.log(`linear ${entry.session}: ${issue.identifier} ${entry.done_state} ` +
        "(the session is archived)");
    return 1;
}

/**
 * Acts on the releases found. A live session's ticket gets `released`, and the sync that
 * follows in this round moves it and its parent. An archived session's ticket is moved
 * here, and its parent with the last of its tickets. An entry leaves the store once its
 * release is acted on; one whose write failed stays and is found again.
 */
async function apply_releases(
    deps: ReleaseDeps,
    doc: LinearWaitingStore,
    found: ReadonlyMap<string, string>,
): Promise<void> {
    let writes = 0;
    for (const entry of [...doc.waiting]) {
        const commit = found.get(entry.id);
        if (commit === undefined || writes >= LINEAR_WRITES_PER_ROUND_MAX) {
            continue;
        }
        const others = doc.waiting.filter((other) => other !== entry);
        try {
            const live = edit_ticket(deps.store, entry.session, entry.pr, (ticket) => {
                ticket.released = commit;
            });
            if (!live) {
                writes += await finish_issue(deps, entry, entry);
                const parent = entry.parent;
                const last = !others.some((other) => other.parent?.id === parent?.id);
                if (parent !== undefined && last) {
                    writes += await finish_issue(deps, entry, parent);
                }
            }
            doc.waiting = others;
        } catch (error) {
            deps.log(`linear ${entry.session}: ${entry.identifier}: ${one_line(error)}`);
        }
    }
}

/**
 * The release half of a poll round, before the ticket sync. `config_of` answers a session's
 * `linear` block. It never throws: what fails is logged and tried again at the next round.
 * The store is written only when it changed, so a project without a production branch
 * never makes the file.
 */
export async function release_round(
    deps: ReleaseDeps,
    dirs: readonly string[],
    config_of: (dir: string) => LinearConfig | undefined,
): Promise<void> {
    try {
        const sessions: LiveSession[] = [];
        for (const dir of dirs) {
            const config = read_live(deps.store, dir) === null ? undefined : config_of(dir);
            if (config !== undefined) {
                sessions.push({ dir, config });
            }
        }
        await read_merges(deps, sessions);
        const doc = waiting_store(deps.waiting.read(), deps.log);
        const stored = JSON.stringify(doc);
        drop_expired(deps, doc);
        refresh_waiting(deps, doc, sessions);
        if (doc.waiting.length > 0) {
            await apply_releases(deps, doc, await find_releases(deps, doc));
        }
        if (JSON.stringify(doc) !== stored) {
            deps.waiting.write(doc);
        }
    } catch (error) {
        deps.log(`linear: ${one_line(error)}`);
    }
}
