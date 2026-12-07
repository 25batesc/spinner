// Reads and creates session directories under `<home>/sessions`. This is the only module that
// knows the on-disk layout from docs/SESSION_PROTOCOL.md. The daemon and the CLI both use it,
// and nothing is cached: every call reads the tree again, which keeps the daemon stateless.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import type { PluginBlock, Session, SessionSummary } from "@spinner/protocol";
import { SESSION_VERSION } from "@spinner/protocol";
import { is_inside_git_repo, type SpinnerHome } from "../home.js";
import { focus_change, store_change } from "../pipeline/changes.js";
import { SESSION_PORT_MAX } from "../stack/compose.js";
import { session_numbers_of, spinner_projects_sync } from "../stack/docker.js";
import { homes_in_route_files, session_numbers_in_route_files } from "../stack/host-service.js";
import { render_agents_file, render_mission } from "./mission-template.js";

/** Directories every session has from the start, in the order of the protocol document. */
export const SESSION_SUBDIRS = [
    "agents",
    "skills",
    "worktrees",
    "stack",
    "inbox",
    "threads",
    "log",
    "artifacts",
] as const;

/** Files every session has from the start. */
export const SESSION_FILES = ["session.yaml", "MISSION.md", "AGENTS.md"] as const;

/** Upper bound on sessions in one home. More than this is a sign of a wrong `SPINNER_HOME`. */
const SESSIONS_MAX = 10_000;

export interface ListResult {
    sessions: SessionSummary[];
    /** Directories that exist but could not be read as a session, with the reason. */
    errors: { dir: string; error: string }[];
}

/** Lists every session directory that has a readable `session.yaml`, sorted by name. */
export function list_sessions(home: SpinnerHome): ListResult {
    const result: ListResult = { sessions: [], errors: [] };
    if (!existsSync(home.sessions)) {
        return result;
    }
    const entries = readdirSync(home.sessions, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => entry.name)
        .sort();
    assert.ok(entries.length <= SESSIONS_MAX, `more than ${SESSIONS_MAX} sessions in ${home.root}`);
    for (const dir of entries) {
        const read = read_session(home, dir);
        if (read.ok) {
            result.sessions.push(read.summary);
        } else if (read.retired !== true) {
            result.errors.push({ dir, error: read.error });
        }
    }
    return result;
}

/**
 * Every top-level key of `Session`. A key of `session.yaml` that is not here is not the
 * base's: a plugin's block, or the field of a build that knew it (docs/PLUGINS.md, "The
 * data rule"). The compiler refuses this record when `Session` gains a key it lacks.
 */
const SESSION_KEYS: Record<keyof Session, true> = {
    version: true, kind: true, id: true, slug: true, title: true, title_pinned: true,
    short_name: true, project: true, created: true, last_interaction: true, change: true,
    changes: true, groups: true, stage: true, needs_human: true, branch: true, base: true,
    round: true, rounds: true, repos: true, pipeline: true, stack: true, agents: true, diff: true,
    review: true, setup: true, spend_limit_usd: true, paused: true,
    spend_warned_limit_usd: true, design: true, outcomes: true, comments: true,
};

/** True for a top-level key of `session.yaml` that the base owns. */
export function is_session_key(key: string): boolean {
    return Object.hasOwn(SESSION_KEYS, key);
}

function is_mapping(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `retired` marks a directory that is not a session any more (a review session, removed on
 * 2026-11-30). Its files stay on disk; the list leaves it out without calling it an error.
 * `carried` is the top-level keys of the file that the base does not own, as parsed. The
 * session never holds them, and no write takes them from here: each write reads the file.
 */
export type ReadResult =
    | { ok: true; summary: SessionSummary; carried: PluginBlock }
    | { ok: false; error: string; retired?: true };

/** Reads one session by directory name. Never throws: a bad file is a reported error. */
export function read_session(home: SpinnerHome, dir: string): ReadResult {
    assert.ok(dir.length > 0, "session dir name must not be empty");
    assert.ok(!dir.includes("/"), "session dir name must not contain a slash");
    return read_session_at(dir, join(home.sessions, dir));
}

/** Reads `session.yaml` at `path`, live or archived. Never throws. */
export function read_session_at(dir: string, path: string): ReadResult {
    const file = join(path, "session.yaml");
    if (!existsSync(file)) {
        return { ok: false, error: `${file} does not exist` };
    }
    let parsed: unknown;
    try {
        parsed = parse(readFileSync(file, "utf8"));
    } catch (error) {
        return { ok: false, error: `${file}: ${describe_error(error)}` };
    }
    const shape = check_session_shape(parsed);
    if (shape !== null) {
        return { ok: false, error: `${file}: ${shape}` };
    }
    // A planning session of the plans library (removed on 2026-11-23) reads as an ordinary
    // session: it has a lead, a mission and files like any other.
    const record = parsed as Record<string, unknown>;
    if (record["kind"] === "review") {
        const error = `${file}: a review session; review sessions were removed on 2026-11-30`;
        return { ok: false, error, retired: true };
    }
    delete record["kind"];
    const carried = is_mapping(parsed) ? carried_of(parsed) : {};
    for (const key of Object.keys(carried)) {
        delete record[key];
    }
    return { ok: true, summary: { dir, path, session: parsed as Session }, carried };
}

/** The keys of a parsed `session.yaml` that the base does not own. */
function carried_of(doc: PluginBlock): PluginBlock {
    const carried: PluginBlock = {};
    for (const [key, value] of Object.entries(doc)) {
        if (!is_session_key(key)) {
            carried[key] = value;
        }
    }
    return carried;
}

/**
 * The keys of the file as it is now that the base does not own. A file that is absent or
 * does not parse has none: the write that follows replaces it, as it always did.
 */
function carried_on_disk(file: string): PluginBlock {
    if (!existsSync(file)) {
        return {};
    }
    try {
        const disk: unknown = parse(readFileSync(file, "utf8"));
        return is_mapping(disk) ? carried_of(disk) : {};
    } catch {
        return {};
    }
}

/**
 * Writes `session.yaml` back. The caller holds the whole session, so this is one atomic
 * write. A focused summary (`focus_summary`) stores only the change fields of its change
 * into the file as it is now (docs/designs/talk-change-ship.md, 2.2). Either way the keys
 * the base does not own are the file's own at this moment, written back as they are.
 */
export function write_session(summary: SessionSummary): void {
    assert.ok(summary.session.id.length > 0, "session id must not be empty");
    assert.ok(existsSync(summary.path), `${summary.path} does not exist`);
    const file = join(summary.path, "session.yaml");
    if (summary.focus === undefined) {
        writeFileSync(file, stringify({ ...summary.session, ...carried_on_disk(file) }));
        return;
    }
    const disk = parse(readFileSync(file, "utf8")) as Session;
    assert.ok(disk.id === summary.session.id, `${file} is not session ${summary.session.id}`);
    writeFileSync(file, stringify(store_change(disk, summary.session, summary.focus)));
}

/**
 * Stores one top-level field of `summary.session` into the file as it is now. For a job that
 * held the session a long time (a stack start) and owns one field: what the poll, the sync
 * or a change job wrote meanwhile stays.
 */
export function write_session_field<K extends keyof Session>(
    summary: SessionSummary,
    key: K,
): void {
    assert.ok(summary.focus === undefined, "a focused summary writes with write_session");
    const file = join(summary.path, "session.yaml");
    const disk = parse(readFileSync(file, "utf8")) as Session;
    assert.ok(disk.id === summary.session.id, `${file} is not session ${summary.session.id}`);
    disk[key] = summary.session[key];
    writeFileSync(file, stringify(disk));
}

/**
 * Stores a block under a key the base does not own, into the file as it is now; `undefined`
 * removes the key. This is how a plugin writes its block (`plugins/host.ts`): the base
 * stays the only writer of `session.yaml`.
 */
export function write_session_block(
    home: SpinnerHome,
    dir: string,
    key: string,
    block: PluginBlock | undefined,
): void {
    assert.ok(!is_session_key(key), `\`${key}\` is a key of the base's session`);
    const file = join(home.sessions, dir, "session.yaml");
    const disk: unknown = parse(readFileSync(file, "utf8"));
    assert.ok(is_mapping(disk), `${file} is not a YAML mapping`);
    if (block === undefined) {
        delete disk[key];
    } else {
        disk[key] = block;
    }
    writeFileSync(file, stringify(disk));
}

/**
 * The summary focused on change `id`: `session` carries that change's fields at the top
 * level, and a `write_session` of it (or of a spread of it) stores them for that change.
 */
export function focus_summary(summary: SessionSummary, id: string): SessionSummary {
    assert.ok(summary.focus === undefined, "the summary is focused already");
    return { ...summary, session: focus_change(summary.session, id), focus: id };
}

/**
 * Stamps `last_interaction` with `now`: the operator spoke to an agent of the session. A
 * missing session is ignored (it may have been archived under the operator's hands).
 */
export function touch_interaction(home: SpinnerHome, dir: string, now: Date): void {
    const read = read_session(home, dir);
    if (!read.ok) {
        return;
    }
    read.summary.session.last_interaction = now.toISOString();
    write_session(read.summary);
}

/** Finds a session by directory name (`s17-refund-flow`) or by id (`s17`). */
export function find_session(home: SpinnerHome, name: string): SessionSummary | null {
    assert.ok(name.length > 0, "session name must not be empty");
    const result = list_sessions(home);
    const match = result.sessions.find(
        (entry) => entry.dir === name || entry.session.id === name,
    );
    return match ?? null;
}

/**
 * A structural check that is cheap and dependency-free. The JSON schema in the protocol
 * package is the full definition; this check only rejects files that cannot be a session.
 */
function check_session_shape(value: unknown): string | null {
    if (typeof value !== "object" || value === null) {
        return "not a YAML mapping";
    }
    const record = value as Record<string, unknown>;
    if (typeof record["version"] !== "number") {
        return "missing numeric `version`";
    }
    if (record["version"] > SESSION_VERSION) {
        return `version ${record["version"]} is newer than supported ${SESSION_VERSION}`;
    }
    for (const key of ["id", "slug", "title", "stage"]) {
        if (typeof record[key] !== "string") {
            return `missing string \`${key}\``;
        }
    }
    return null;
}

export interface CreateSessionInput {
    title: string;
    /** Optional slug. Derived from the title when absent. */
    slug?: string;
    /** Clock for `created` and the first Log line. Defaults to the wall clock. */
    now?: Date;
    /** PR URLs the session is adopted from; the mission says so and lists them. */
    adopted?: string[];
    /** A session started from a paste (s014): the lead agent writes the mission. */
    lead?: boolean;
}

/**
 * Creates a session directory with `session.yaml`, `MISSION.md`, `AGENTS.md` and the empty
 * subdirectories from the protocol. Returns the new session. Throws when the home is inside a
 * git repository or when the directory already exists.
 */
export function create_session(home: SpinnerHome, input: CreateSessionInput): SessionSummary {
    assert.ok(input.title.trim().length > 0, "title must not be empty");
    if (is_inside_git_repo(home.root)) {
        throw new Error(`${home.root} is inside a git repository; move SPINNER_HOME outside it`);
    }
    const now = input.now ?? new Date();
    const slug = input.slug ?? slugify(input.title);
    assert.ok(slug.length > 0, `title "${input.title}" does not yield a slug`);
    const id = next_session_id(home);
    const dir = `${id}-${slug}`;
    const path = join(home.sessions, dir);
    if (existsSync(path)) {
        throw new Error(`session directory ${path} already exists`);
    }

    const session: Session = {
        version: SESSION_VERSION,
        id,
        slug,
        title: input.title,
        created: iso_local(now),
        stage: "planned",
        // A session being created needs nothing from the operator yet (dogfood #2): its lead
        // writes the Goal, and a needs line here would badge every new session on the rail.
        needs_human: null,
        branch: free_branch(home, slug, id),
        base: "main",
        repos: {},
        stack: { state: "none" },
        agents: {},
    };

    mkdirSync(path, { recursive: true });
    for (const subdir of SESSION_SUBDIRS) {
        mkdirSync(join(path, subdir));
    }
    writeFileSync(join(path, "session.yaml"), stringify(session));
    const mission = render_mission({
        id,
        title: input.title,
        time: hhmm(now),
        ...(input.adopted === undefined ? {} : { adopted: input.adopted }),
        ...(input.lead === undefined ? {} : { lead: input.lead }),
    });
    writeFileSync(join(path, "MISSION.md"), mission);
    writeFileSync(join(path, "AGENTS.md"), render_agents_file({ id, dir }));

    const check = read_session(home, dir);
    assert.ok(check.ok, "a freshly written session must read back");
    return check.summary;
}

/**
 * `feat/<slug>`, or `feat/<slug>-<id>` when a live session has that branch already: two
 * sessions with one title (a plan and the session that implements it) cannot both check the
 * branch out, and `git worktree add` refuses the second.
 */
function free_branch(home: SpinnerHome, slug: string, id: string): string {
    const branch = `feat/${slug}`;
    const taken = list_sessions(home).sessions.some((entry) => entry.session.branch === branch);
    return taken ? `${branch}-${id}` : branch;
}

/**
 * Upper bound on the numeric part of a session id. The port range ends at `s455`
 * (65500-65599); a higher id would be told to bind a port that does not exist.
 */
const SESSION_NUMBER_MAX = SESSION_PORT_MAX;

/**
 * `s001`, `s002`, ...: one more than the highest id among live and archived sessions, the
 * route files of the machine's proxy directory and the running `spinner-s<n>` compose
 * projects, so an id (and the ports, hostnames, database and branch names derived from it)
 * is never reused after `close` and never shared by two homes on one machine.
 */
export function next_session_id(home: SpinnerHome): string {
    let highest = 0;
    if (home.ids_scope === "machine") {
        for (const number of session_numbers_in_route_files(home.proxy)) {
            highest = Math.max(highest, number);
        }
        for (const number of session_numbers_of(spinner_projects_sync())) {
            highest = Math.max(highest, number);
        }
        // A route file exists only for a session that ran a stack; the home it names may
        // hold sessions that never did (s006: a scratch home minted the operator's `s001`).
        for (const number of session_numbers_in_other_homes(home)) {
            highest = Math.max(highest, number);
        }
    }
    highest = Math.max(highest, highest_session_number_in(home.sessions, home.archive));
    const next = highest + 1;
    assert.ok(next <= SESSION_NUMBER_MAX, `session ids are exhausted at s${SESSION_NUMBER_MAX}`);
    return `s${String(next).padStart(3, "0")}`;
}

/**
 * The highest session number in the `sessions/` and `archive/` of every other home the proxy
 * directory's route files name. A home that never ran a stack has no route file and stays
 * unseen; `SPINNER_SESSION_IDS=home` opts out for scratch homes.
 */
export function session_numbers_in_other_homes(home: SpinnerHome): number[] {
    const numbers: number[] = [];
    for (const root of homes_in_route_files(home.proxy)) {
        if (root === home.root) {
            continue;
        }
        numbers.push(highest_session_number_in(join(root, "sessions"), join(root, "archive")));
    }
    return numbers;
}

/** The highest `s<n>-*` entry across the directories, 0 when there is none. */
function highest_session_number_in(...dirs: string[]): number {
    let highest = 0;
    for (const dir of dirs) {
        if (!existsSync(dir)) {
            continue;
        }
        for (const entry of readdirSync(dir)) {
            const match = /^s(\d+)-/.exec(entry);
            if (match?.[1] !== undefined) {
                highest = Math.max(highest, Number.parseInt(match[1], 10));
            }
        }
    }
    return highest;
}

/** Lower-case, ASCII letters and digits only, runs of other characters become one dash. */
export function slugify(title: string): string {
    return title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
}

function hhmm(date: Date): string {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
}

/** ISO 8601 with the local UTC offset, like `2026-10-20T11:40:00-04:00`. */
function iso_local(date: Date): string {
    const offset_minutes = -date.getTimezoneOffset();
    const sign = offset_minutes >= 0 ? "+" : "-";
    const abs = Math.abs(offset_minutes);
    const offset_hours = String(Math.floor(abs / 60)).padStart(2, "0");
    const offset_rest = String(abs % 60).padStart(2, "0");
    const local = new Date(date.getTime() + offset_minutes * 60_000);
    const stamp = local.toISOString().slice(0, 19);
    return `${stamp}${sign}${offset_hours}:${offset_rest}`;
}

function describe_error(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
