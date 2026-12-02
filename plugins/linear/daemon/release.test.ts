// Goal: a ticket says where the work is (the operator's ask of 2026-12-01). It is in
// progress while its pull request is a draft or open, in the staging state once merged into
// a branch that is not production, and done when the change is on the production branch,
// also after its session was archived and the daemon was started again. A project that
// names no production branch has no staging: merged is done, and GitHub is never asked. A
// state a person set by hand is not pulled back. Method: sessions on a bed of the daemon's
// test kit; the release round and the ticket sync against an in-memory Linear that records
// each `update_issue` and a fake GitHub that serves this directory's fixtures and records
// each call. The checks read those records, `session.yaml` and the plugin's store. Neither
// Linear nor GitHub is ever called.
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginStore, PrState, PullRequest } from "@spinner/protocol";
import {
    FAKE_PR_URL, assign_group, hold_group, plugin_bed, type PluginBed,
} from "@spinner/daemon/plugin-testing";
import {
    LINEAR_STATES_DEFAULT,
    LINEAR_WAITING_DAYS_MAX,
    linear_mapping_line,
    linear_production,
    type LinearConfig,
    type LinearTicket,
    type SessionLinear,
} from "../protocol/linear.js";
import { linear_config } from "./config.js";
import { RELEASE_PAGE_COMMITS } from "./github.js";
import { linear_plugin } from "./index.js";
import {
    LINEAR_MERGE_READS_PER_ROUND_MAX,
    RELEASE_COMPARES_PER_ROUND_MAX,
    RELEASE_PAGES_PER_ROUND_MAX,
    carries,
    release_round,
    waiting_store,
} from "./release.js";
import { ticket_store, type TicketStore } from "./store.js";
import { sync_round, wanted_tickets } from "./sync.js";
import { FakeGithub, commit_of, fixture_commits } from "../test/fake-github.js";
import { FakeLinear } from "../test/fake-linear.js";

/** The operator's project: a development branch per repo, and `main` as production. */
const KNIT: LinearConfig = {
    team: "GKA",
    labels: {},
    states: {
        working: "In Progress", staged: "In Dev Env", done: "Done", closed: "Canceled",
        hold: "Canceled",
    },
    production: "main",
};
/** A project with one branch: the defaults, and no production branch. */
const SIMPLE: LinearConfig = { team: "GKA", labels: {}, states: LINEAR_STATES_DEFAULT };

const MERGED_AT = "2026-11-30T10:00:00Z";
const RELEASED_AT = "2026-12-01T16:00:00Z";
const DAY_MS = 24 * 60 * 60 * 1000;

let bed: PluginBed;
let store: TicketStore;
let waiting: PluginStore;
let linear: FakeLinear;
let github: FakeGithub;
let logged: string[];
let now: Date;
let dir: string;

beforeEach(() => {
    bed = plugin_bed({ plugins: [] });
    const ctx = bed.context(linear_plugin());
    store = ticket_store(ctx);
    waiting = ctx.store;
    linear = new FakeLinear();
    github = new FakeGithub();
    logged = [];
    now = new Date("2026-12-02T12:00:00Z");
    dir = bed.create_session("Client-ready rule");
});

/** Fails on a call that could write: every call is `gh api <path>`, which is a GET. */
function expect_reads_only(calls: readonly string[][]): void {
    const writing = ["-X", "--method", "-f", "-F", "--input", "--field", "--raw-field"];
    for (const args of calls) {
        expect(args.filter((arg) => writing.includes(arg))).toEqual([]);
        expect(args).toHaveLength(2);
        expect(args[0]).toBe("api");
        expect(args[1]).toMatch(/^repos\/acme\/[a-z]+\/(pulls\/\d+|commits\?|compare\/)/);
    }
}

afterEach(async () => {
    expect_reads_only(github.calls);
    await bed.close();
});

function url_of(repo: string, number: number): string {
    return `https://github.com/acme/${repo}/pull/${number}`;
}

function pull(repo: string, number: number, state: PrState, title: string): PullRequest {
    return {
        number, url: url_of(repo, number), author: "skad", state, head: "abc", checks: "green",
        approval_check: "pending", approvals: { required: ["peer"], peer: [], owner: false },
        threads: { bots_open: 0, humans_open: 0, resolved: 0 }, review: "none",
        bot_reviewed_head: null, queue: "none", last_activity: "2026-11-24T10:00:00Z", title,
    };
}

/** Sets the pull request of `repo` in the session's current change. */
function set_pr(
    session: string,
    repo: string,
    number: number,
    state: PrState,
    title?: string,
): void {
    const pr = pull(repo, number, state, title ?? `feat: ${repo} ${number}`);
    bed.edit_session(session, (current) => {
        current.repos[repo] = { path: `~/${repo}`, worktree: repo, changed: true, pr };
    });
}

function block_of(session: string): SessionLinear {
    const linear_block = store.read(session)?.linear;
    if (linear_block === undefined) {
        throw new Error(`${session} has no linear block`);
    }
    return linear_block;
}

function ticket_of(session: string, repo: string, number: number): LinearTicket {
    const ticket = block_of(session).prs[url_of(repo, number)];
    if (ticket === undefined) {
        throw new Error(`${session} has no ticket for ${repo} #${number}`);
    }
    return ticket;
}

/**
 * A ticket as a build before 2026-12-01 left it: made in Linear in state `state`, and
 * recorded with the signature that names that state as the last one sent.
 */
async function old_ticket(
    title: string,
    state: string,
    parent?: LinearTicket,
): Promise<LinearTicket> {
    const state_id = `s-${state === "In Dev Env" ? "dev" : state.split(" ").pop()?.toLowerCase()}`;
    const made = await linear.create_issue({
        team_id: "team-1", title, description: "", state_id, assignee_id: "user-1",
        label_ids: [], parent_id: parent?.id ?? null,
    });
    expect(made.state.name).toBe(state);
    const parent_name = parent?.identifier ?? null;
    return {
        id: made.id, identifier: made.identifier, url: made.url, title, state,
        parent: parent_name, synced: JSON.stringify([title, state, "", parent_name]),
    };
}

/** Says where GitHub merged the pull request: into `base`, as `commit`, at `MERGED_AT`. */
function merged_into(repo: string, number: number, base: string, commit: string): void {
    github.merges.set(`acme/${repo}#${number}`, { base, commit, at: MERGED_AT });
}

function deps() {
    const log = (line: string): void => {
        logged.push(line);
    };
    return { store, api: linear, log, gh: github.gh, waiting, now: () => now };
}

/** One poll round of the plugin: the releases, then the tickets. */
async function round(config: LinearConfig = KNIT, dirs: readonly string[] = [dir]): Promise<void> {
    await release_round(deps(), dirs, () => config);
    await sync_round(deps(), dirs, () => config);
}

/**
 * A session's ticket that waits for production: its pull request is merged into the
 * development branch, and the ticket is in the staging state. Answers the identifier.
 */
async function staged(
    session: string,
    repo: string,
    number: number,
    commit: string,
): Promise<string> {
    set_pr(session, repo, number, "merged");
    const ticket = await old_ticket(`feat: ${repo} ${number}`, "In Progress");
    store.write(session, { prs: { [url_of(repo, number)]: ticket }, parents: {} });
    merged_into(repo, number, "develop", commit);
    return ticket.identifier;
}

/** Puts a commit on `main` of `repo`, newest first. */
function release(repo: string, sha: string, subject: string, joins = false): void {
    const key = `acme/${repo}#main`;
    const commits = github.branches.get(key) ?? [];
    github.branches.set(key, [commit_of(sha, subject, RELEASED_AT, joins), ...commits]);
}

function stored_waiting(): string[] {
    return waiting_store(waiting.read(), () => undefined).waiting
        .map((entry) => entry.identifier);
}

describe("the stage of a ticket and the state it is given", () => {
    const working = ["working", "In Progress"] as const;
    const done = ["done", "Done"] as const;
    const closed = ["closed", "Canceled"] as const;
    it.each([
        // Pull request, production branch, merged into: the stage, the state written.
        ["draft", null, "develop", ...working],
        ["draft", null, "main", ...working],
        ["draft", "main", "develop", ...working],
        ["draft", "main", "main", ...working],
        ["open", null, "develop", ...working],
        ["open", null, "main", ...working],
        ["open", "main", "develop", ...working],
        ["open", "main", "main", ...working],
        ["merged", null, "develop", ...done],
        ["merged", null, "main", ...done],
        ["merged", "main", "develop", "staged", "In Dev Env"],
        ["merged", "main", "main", ...done],
        ["closed", null, "develop", ...closed],
        ["closed", null, "main", ...closed],
        ["closed", "main", "develop", ...closed],
        ["closed", "main", "main", ...closed],
    ] as const)("%s, production %s, base %s: %s, written as %s",
        async (state, production, base, stage, written) => {
            const config: LinearConfig = production === null
                ? { team: KNIT.team, labels: {}, states: KNIT.states }
                : KNIT;
            set_pr(dir, "backend", 7, state);
            // The ticket starts in a state no stage maps to, so each row is a write.
            const ticket = await old_ticket("feat: backend 7", "In Review");
            store.write(dir, { prs: { [url_of("backend", 7)]: ticket }, parents: {} });
            merged_into("backend", 7, base, "sha-7");
            await round(config);
            const read = store.read(dir);
            expect(read === null ? [] : wanted_tickets(read, config).map((want) => want.stage))
                .toEqual([stage]);
            expect(linear.moves()).toEqual([`${ticket.identifier} ${written}`]);
            expect(ticket_of(dir, "backend", 7).state).toBe(written);
            // GitHub is asked where a pull request was merged only when it is merged and
            // the project names a production branch.
            const asked = state === "merged" && production !== null;
            expect(github.paths("pulls")).toEqual(asked ? ["repos/acme/backend/pulls/7"] : []);
            // Nothing moved since: the next rounds send Linear nothing.
            linear.calls = [];
            await round(config);
            await round(config);
            expect(linear.calls).toEqual([]);
            expect(github.paths("pulls")).toHaveLength(asked ? 1 : 0);
        });
});

describe("the project's block", () => {
    it("loads the state keys of an older spec: draft and open are working, merged is staged",
        () => {
            const notes: string[] = [];
            const note = (line: string): void => {
                notes.push(line);
            };
            const old = { draft: "Doing", open: "Reviewing", merged: "On Dev" };
            expect(linear_config({ team: "GKA", states: old }, note)?.states).toEqual({
                working: "Reviewing", staged: "On Dev", done: "Done", closed: "Canceled",
                hold: "Canceled",
            });
            // The two differ, so the load says which one it took.
            expect(notes).toHaveLength(1);
            expect(notes[0]).toContain('`states.draft` "Doing" and `states.open` "Reviewing"');
            notes.length = 0;
            // One of the two, or both the same, needs no sentence.
            expect(linear_config({ team: "GKA", states: { draft: "Doing" } }, note)?.states)
                .toMatchObject({ working: "Doing", staged: "Doing" });
            const same = { draft: "Doing", open: "Doing", closed: "Dropped", hold: "Parked" };
            expect(linear_config({ team: "GKA", states: same }, note)?.states).toEqual({
                working: "Doing", staged: "Doing", done: "Done", closed: "Dropped",
                hold: "Parked",
            });
            // A new key wins over an old one.
            const both = { working: "W", open: "O", draft: "D", staged: "S", merged: "M" };
            expect(linear_config({ team: "GKA", states: both }, note)?.states)
                .toMatchObject({ working: "W", staged: "S" });
            expect(notes).toEqual([]);
        });

    it("fills the defaults of Linear's own workflow, and has no staged state of its own", () => {
        expect(linear_config({ team: "GKA" })).toEqual({
            team: "GKA", labels: {},
            states: {
                working: "In Progress", staged: "In Progress", done: "Done",
                closed: "Canceled", hold: "Canceled",
            },
        });
    });

    it("reads the production branch as one name, or as a name by repo", () => {
        const one = linear_config({ team: "GKA", production: "main" });
        expect(one?.production).toBe("main");
        expect(one === undefined ? null : linear_production(one, "backend")).toBe("main");
        const by_repo = linear_config({
            team: "GKA", production: { backend: "main", web: "release", admin: 3 },
        });
        expect(by_repo?.production).toEqual({ backend: "main", web: "release" });
        expect(by_repo === undefined ? "" : linear_production(by_repo, "web")).toBe("release");
        expect(by_repo === undefined ? "" : linear_production(by_repo, "admin")).toBeNull();
        for (const junk of ["", 3, [], {}, { backend: "" }]) {
            const config = linear_config({ team: "GKA", production: junk });
            expect(config).toBeDefined();
            expect(config?.production).toBeUndefined();
        }
    });

    it("puts the mapping on the project's summary, for the integrations row", () => {
        const hooks = linear_plugin({ api: linear }).start(bed.context(linear_plugin()));
        const block = { team: "GKA", production: "main", states: { staged: "In Dev Env" } };
        expect(hooks.project_summary?.(block)).toEqual({
            team: "GKA", labels: {},
            mapping: "working In Progress \u00b7 staged In Dev Env \u00b7 done Done " +
                "\u00b7 production main",
        });
    });

    it("says the mapping in one line", () => {
        expect(linear_mapping_line(KNIT)).toBe(
            "working In Progress \u00b7 staged In Dev Env \u00b7 done Done \u00b7 production main",
        );
        expect(linear_mapping_line(SIMPLE)).toBe(
            "working In Progress \u00b7 done Done \u00b7 no production branch",
        );
        expect(linear_mapping_line({ ...KNIT, production: { backend: "main", web: "live" } }))
            .toContain("production backend: main, web: live");
    });
});

describe("a release found on the production branch", () => {
    it("finds a cherry-picked change by the pull request's reference in the subject",
        async () => {
            // The fixture's shape: the commit on `main` is another commit than the merge
            // commit on `dev`, and keeps the subject that ends with `(#10010)`.
            const id = await staged(dir, "web", 10010, "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c");
            github.merges.set("acme/web#10010", {
                base: "dev", commit: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c",
                at: "2026-11-28T10:15:00Z",
            });
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`]);
            expect(stored_waiting()).toEqual([id]);
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`]);
            github.branches.set("acme/web#main", fixture_commits());
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
            expect(ticket_of(dir, "web", 10010)).toMatchObject({
                state: "Done", released: "c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7",
            });
            expect(stored_waiting()).toEqual([]);
            // The fixture's history diverged: no compare call could have said so, and none
            // was needed.
            expect(github.paths("compare")).toEqual([]);
            // Once done, GitHub is not asked again.
            const calls = github.calls.length;
            await round();
            expect(github.calls).toHaveLength(calls);
        });

    it("finds a merged release by the merge commit itself, whatever its subject says",
        async () => {
            const id = await staged(dir, "backend", 6265, "sha-6265");
            await round();
            release("backend", "sha-6265", "fix: the report (subject edited by hand)");
            release("backend", "sha-release", "Merge branch 'develop' into main", true);
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
            expect(ticket_of(dir, "backend", 6265).released).toBe("sha-6265");
            expect(github.paths("compare")).toEqual([]);
        });

    it("asks once whether the branch contains the merge commit, when a merge reached it",
        async () => {
            const id = await staged(dir, "backend", 6265, "sha-6265");
            await round();
            // A commit by itself brings no other branch's history: nothing to compare.
            release("backend", "sha-hotfix", "fix: a hotfix on main");
            await round();
            expect(github.paths("compare")).toEqual([]);
            // A merge does. The branch does not contain the commit yet.
            release("backend", "sha-merge-1", "Merge branch 'release/1' into main", true);
            await round();
            expect(github.paths("compare")).toEqual([
                "repos/acme/backend/compare/main...sha-6265?per_page=1",
            ]);
            // The same head is not compared again.
            await round();
            await round();
            expect(github.paths("compare")).toHaveLength(1);
            expect(linear.moves()).toEqual([`${id} In Dev Env`]);
            // The next release merges `develop`; the squash commit is older than the
            // listing, and its subject names no pull request.
            release("backend", "sha-merge-2", "Merge branch 'develop' into main", true);
            github.contained.add("acme/backend#main#sha-6265");
            await round();
            expect(github.paths("compare")).toHaveLength(2);
            expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
            expect(ticket_of(dir, "backend", 6265).released).toBe("sha-6265");
        });

    it("takes the reference as a whole token: (#12) is not in (#123)", async () => {
        const id = await staged(dir, "web", 12, "sha-12");
        await round();
        release("web", "sha-a", "feat: another change (#123)");
        release("web", "sha-b", "feat: see #12 for the reason (#120)");
        release("web", "sha-c", "feat: a third (#312)");
        await round();
        expect(linear.moves()).toEqual([`${id} In Dev Env`]);
        release("web", "sha-d", "feat: web 12 [GKA-1] (#12)");
        await round();
        expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
        expect(ticket_of(dir, "web", 12).released).toBe("sha-d");
        const entry = waiting_store({
            waiting: [{
                id: "i", identifier: "GKA-1", session: "s", pr: url_of("web", 12),
                slug: "acme/web", number: 12, production: "main", merge_commit: "sha-12",
                merged_at: MERGED_AT, team: "GKA", done_state: "Done",
            }],
        }, () => undefined).waiting[0];
        const subject = (text: string) => ({ sha: "x", subject: text, joins: false });
        expect(entry === undefined ? null : [
            carries(subject("fix (#12)"), entry), carries(subject("fix (#12) (#40)"), entry),
            carries(subject("fix (#123)"), entry), carries(subject("fix #12"), entry),
            carries(subject("fix (#112)"), entry),
            carries({ sha: "sha-12", subject: "anything", joins: false }, entry),
        ]).toEqual([true, true, false, false, false, true]);
    });

    it("lists each production branch once a round, however many tickets wait on it",
        async () => {
            const ids: string[] = [];
            const dirs = [dir, bed.create_session("Second"), bed.create_session("Third")];
            for (const [index, session] of dirs.entries()) {
                ids.push(await staged(session, "backend", 11 + index, `sha-${11 + index}`));
            }
            const fourth = bed.create_session("Fourth");
            ids.push(await staged(fourth, "web", 21, "sha-21"));
            const all = [...dirs, fourth];
            await round(KNIT, all);
            expect(stored_waiting()).toEqual(ids);
            // Three tickets wait on backend and one on web: two listings, one page each.
            expect(github.paths("commits")).toHaveLength(2);
            expect(github.paths("commits").filter((path) => path.includes("page=1")))
                .toHaveLength(2);
            await round(KNIT, all);
            expect(github.paths("commits")).toHaveLength(4);
            // One commit on `main` can carry several of them.
            release("backend", "sha-x", "release: the rule (#11) (#13)");
            await round(KNIT, all);
            expect(github.paths("commits")).toHaveLength(6);
            expect(linear.moves().slice(-2)).toEqual([`${ids[0]} Done`, `${ids[2]} Done`]);
            expect(stored_waiting()).toEqual([ids[1], ids[3]]);
        });

    it("reads a long listing over several rounds, from the page where it stopped", async () => {
        const id = await staged(dir, "backend", 7, "sha-7");
        const count = RELEASE_PAGES_PER_ROUND_MAX * RELEASE_PAGE_COMMITS + 20;
        const commits = Array.from({ length: count }, (_, index) =>
            commit_of(`sha-other-${index}`, `chore: other work ${index}`, RELEASED_AT));
        // The release is past the page bound of one round.
        commits[count - 10] = commit_of("sha-picked", "feat: backend 7 (#7)", RELEASED_AT);
        github.branches.set("acme/backend#main", commits);
        await round();
        const pages = () => github.paths("commits")
            .map((path) => new URLSearchParams(path.split("?")[1]).get("page"));
        expect(pages()).toEqual(["1", "2", "3"]);
        expect(linear.moves()).toEqual([`${id} In Dev Env`]);
        const said = logged.filter((line) => line.includes("commits to read"));
        expect(said).toEqual([
            "linear: main of acme/backend has more than 300 commits to read; the next round " +
                "goes on from page 4",
        ]);
        expect(waiting_store(waiting.read(), () => undefined).pages)
            .toEqual({ "acme/backend#main": 4 });
        await round();
        expect(pages()).toEqual(["1", "2", "3", "4"]);
        expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
        expect(waiting_store(waiting.read(), () => undefined).pages).toEqual({});
    });

    it("compares a bounded number of tickets a round, and the others in the next", async () => {
        const dirs = [dir];
        const count = RELEASE_COMPARES_PER_ROUND_MAX + 2;
        for (let number = 1; number <= count; number += 1) {
            const session = dirs[number - 1] ?? bed.create_session(`Session ${number}`);
            dirs[number - 1] = session;
            await staged(session, "backend", number, `sha-${number}`);
        }
        release("backend", "sha-merge", "Merge branch 'develop' into main", true);
        github.contained.add(`acme/backend#main#sha-${count}`);
        await round(KNIT, dirs);
        expect(github.paths("compare")).toHaveLength(RELEASE_COMPARES_PER_ROUND_MAX);
        expect(logged.filter((line) => line.includes("were compared"))).toEqual([
            "linear: 5 tickets were compared with their production branch in this round; " +
                "2 more wait for the next",
        ]);
        expect(linear.moves().filter((move) => move.endsWith("Done"))).toEqual([]);
        await round(KNIT, dirs);
        expect(github.paths("compare")).toHaveLength(count);
        // The last ticket's commit is in the branch; the others were asked once each.
        expect(linear.moves().filter((move) => move.endsWith("Done"))).toHaveLength(1);
        await round(KNIT, dirs);
        expect(github.paths("compare")).toHaveLength(count);
        expect(github.paths("commits")).toHaveLength(3);
    });

    it("asks GitHub nothing while no ticket is staged", async () => {
        set_pr(dir, "backend", 7, "open");
        await round();
        await round();
        expect(linear.board()).toEqual(["GKA-1 In Progress feat: backend 7"]);
        set_pr(dir, "backend", 7, "closed");
        await round();
        expect(github.calls).toEqual([]);
        expect(existsSync(join(bed.home.root, "plugins"))).toBe(false);
    });

    it("asks where each merged pull request went once, a bounded number a round", async () => {
        const count = LINEAR_MERGE_READS_PER_ROUND_MAX + 2;
        const dirs: string[] = [];
        for (let number = 1; number <= count; number += 1) {
            const session = bed.create_session(`Session ${number}`);
            dirs.push(session);
            await staged(session, "backend", number, `sha-${number}`);
        }
        await round(KNIT, dirs);
        expect(github.paths("pulls")).toHaveLength(LINEAR_MERGE_READS_PER_ROUND_MAX);
        expect(logged.filter((line) => line.includes("were asked about"))).toHaveLength(1);
        // A ticket whose merge is not read yet is not moved on a guess.
        expect(linear.moves()).toHaveLength(LINEAR_MERGE_READS_PER_ROUND_MAX);
        await round(KNIT, dirs);
        expect(github.paths("pulls")).toHaveLength(count);
        expect(linear.moves()).toHaveLength(count);
        await round(KNIT, dirs);
        expect(github.paths("pulls")).toHaveLength(count);
        expect(new Set(github.paths("pulls")).size).toBe(count);
    });

    it("goes on with the other repositories when GitHub fails for one", async () => {
        const web = bed.create_session("Web");
        const open = bed.create_session("Open");
        const backend_id = await staged(dir, "backend", 7, "sha-7");
        const web_id = await staged(web, "web", 3, "sha-3");
        set_pr(open, "admin", 5, "open");
        const dirs = [dir, web, open];
        github.failing.add("acme/backend");
        await round(KNIT, dirs);
        // The merge of the backend pull request is not known: its ticket waits. The web
        // ticket and the ticket of the open pull request are written as ever.
        expect(linear.moves()).toEqual([`${web_id} In Dev Env`]);
        expect(linear.board().at(-1)).toBe("GKA-3 In Progress feat: admin 5");
        expect(logged.filter((line) => line.includes("acme/backend"))).toEqual([
            "linear: GitHub did not say where the pull requests of acme/backend were merged " +
                "(gh: API rate limit exceeded | (repos/acme/backend/pulls/7)); it is asked " +
                "again in the next round",
        ]);
        github.failing.clear();
        await round(KNIT, dirs);
        expect(linear.moves()).toEqual([`${web_id} In Dev Env`, `${backend_id} In Dev Env`]);
        // The listing of one repository fails: the other's release is still found.
        release("backend", "sha-b", "feat: backend 7 (#7)");
        release("web", "sha-w", "feat: web 3 (#3)");
        github.failing.add("acme/backend");
        logged.length = 0;
        await round(KNIT, dirs);
        expect(linear.moves().slice(2)).toEqual([`${web_id} Done`]);
        expect(logged.filter((line) => line.includes("did not answer"))).toHaveLength(1);
        github.failing.clear();
        await round(KNIT, dirs);
        expect(linear.moves().slice(2)).toEqual([`${web_id} Done`, `${backend_id} Done`]);
    });

    it("makes each of its three calls as a GET of a path and nothing else", async () => {
        await staged(dir, "backend", 6265, "sha-6265");
        release("backend", "sha-merge", "Merge branch 'develop' into main", true);
        await round();
        expect(github.calls.map((args) => args[1])).toEqual([
            "repos/acme/backend/pulls/6265",
            "repos/acme/backend/commits?sha=main&since=2026-11-29T10%3A00%3A00.000Z" +
                "&per_page=100&page=1",
            "repos/acme/backend/compare/main...sha-6265?per_page=1",
        ]);
        expect_reads_only(github.calls);
        // The walk is a real one: it fails on a call that names a method or a field.
        expect(() => expect_reads_only([["api", "-X", "POST", "repos/acme/backend/pulls/1"]]))
            .toThrow();
        expect(() => expect_reads_only([["api", "repos/acme/backend/pulls/1", "-f", "a=b"]]))
            .toThrow();
    });
});

describe("a ticket whose session was archived", () => {
    it("gives up after its age bound, in one line, and asks GitHub no more", async () => {
        const id = await staged(dir, "backend", 7, "sha-7");
        await round();
        bed.archive_session(dir);
        await round(KNIT, []);
        expect(stored_waiting()).toEqual([id]);
        const calls = github.calls.length;
        now = new Date(Date.parse(MERGED_AT) + (LINEAR_WAITING_DAYS_MAX + 1) * DAY_MS);
        await round(KNIT, []);
        expect(logged.filter((line) => line.includes("no longer looked for"))).toEqual([
            `linear ${dir}: ${id} was merged over 90 days ago and is not on main of ` +
                "acme/backend; " +
                "it is no longer looked for",
        ]);
        expect(stored_waiting()).toEqual([]);
        expect(github.calls).toHaveLength(calls);
        // The change arrives after all: nobody looks, and the ticket stays as it is.
        release("backend", "sha-late", "feat: backend 7 (#7)");
        await round(KNIT, []);
        expect(github.calls).toHaveLength(calls);
        expect(linear.moves()).toEqual([`${id} In Dev Env`]);
    });

    it("does not mark a parent done when one of its tickets was given up", async () => {
        set_pr(dir, "backend", 7, "open");
        set_pr(dir, "web", 3, "open");
        await round();
        set_pr(dir, "backend", 7, "merged");
        set_pr(dir, "web", 3, "merged");
        merged_into("backend", 7, "develop", "sha-7");
        const later = new Date(Date.parse(MERGED_AT) + 30 * DAY_MS).toISOString();
        github.merges.set("acme/web#3", { base: "dev", commit: "sha-3", at: later });
        now = new Date(Date.parse(later) + DAY_MS);
        await round();
        expect(linear.moves()).toEqual([
            "GKA-1 In Dev Env", "GKA-2 In Dev Env", "GKA-3 In Dev Env",
        ]);
        bed.archive_session(dir);
        // The backend ticket passes its age; the web ticket still waits, and is found.
        now = new Date(Date.parse(MERGED_AT) + (LINEAR_WAITING_DAYS_MAX + 1) * DAY_MS);
        await round(KNIT, []);
        expect(stored_waiting()).toEqual(["GKA-3"]);
        const key = "acme/web#main";
        github.branches.set(key, [commit_of("sha-w", "feat: web 3 (#3)", now.toISOString())]);
        await round(KNIT, []);
        expect(linear.moves().slice(3)).toEqual(["GKA-3 Done"]);
        expect(linear.named("GKA-1").state.name).toBe("In Dev Env");
        expect(stored_waiting()).toEqual([]);
    });

    it("leaves a ticket that a person ended as it is when the release is found", async () => {
        const id = await staged(dir, "backend", 7, "sha-7");
        await round();
        bed.archive_session(dir);
        linear.named(id).state = { name: "Canceled", type: "canceled" };
        release("backend", "sha-b", "feat: backend 7 (#7)");
        await round(KNIT, []);
        expect(linear.moves()).toEqual([`${id} In Dev Env`]);
        expect(linear.named(id).state.name).toBe("Canceled");
        expect(stored_waiting()).toEqual([]);
    });
});

describe("a parent ticket", () => {
    /** A unit of two pull requests, in two repos, with its three tickets in progress. */
    async function unit(): Promise<void> {
        set_pr(dir, "backend", 7, "open");
        set_pr(dir, "web", 3, "open");
        await round();
        expect(linear.board()).toEqual([
            "GKA-1 In Progress Client-ready rule",
            "GKA-2 In Progress ^GKA-1 feat: backend 7",
            "GKA-3 In Progress ^GKA-1 feat: web 3",
        ]);
    }

    it("is as far as the least advanced of its pull requests", async () => {
        await unit();
        // One merged into the development branch, one open: the parent is in progress.
        set_pr(dir, "backend", 7, "merged");
        merged_into("backend", 7, "develop", "sha-7");
        await round();
        expect(linear.moves()).toEqual(["GKA-2 In Dev Env"]);
        // Both merged: the parent is staged.
        set_pr(dir, "web", 3, "merged");
        merged_into("web", 3, "dev", "sha-3");
        await round();
        expect(linear.moves()).toEqual([
            "GKA-2 In Dev Env", "GKA-1 In Dev Env", "GKA-3 In Dev Env",
        ]);
        // One released: the parent waits for the other.
        release("backend", "sha-b", "feat: backend 7 (#7)");
        await round();
        expect(linear.moves().slice(3)).toEqual(["GKA-2 Done"]);
        release("web", "sha-w", "feat: web 3 (#3)");
        await round();
        expect(linear.moves().slice(3)).toEqual(["GKA-2 Done", "GKA-1 Done", "GKA-3 Done"]);
        expect(stored_waiting()).toEqual([]);
    });

    it("is not held back by a dropped pull request, and closes when all were dropped",
        async () => {
            await unit();
            set_pr(dir, "backend", 7, "closed");
            set_pr(dir, "web", 3, "merged");
            merged_into("web", 3, "dev", "sha-3");
            await round();
            expect(linear.moves()).toEqual([
                "GKA-1 In Dev Env", "GKA-2 Canceled", "GKA-3 In Dev Env",
            ]);
            release("web", "sha-w", "feat: web 3 (#3)");
            await round();
            expect(linear.moves().slice(3)).toEqual(["GKA-1 Done", "GKA-3 Done"]);
        });

    it("is on hold with its unit, while a merged pull request keeps its stage", async () => {
        set_pr(dir, "backend", 7, "open");
        set_pr(dir, "web", 3, "open");
        bed.edit_session(dir, (current) =>
            assign_group(current, "c1", { name: "Price rule", purpose: "One rule" }));
        await round();
        expect(linear.board()[0]).toBe("GKA-1 In Progress Price rule");
        set_pr(dir, "web", 3, "merged");
        merged_into("web", 3, "dev", "sha-3");
        const hold = { by: "operator", reason: "other work first", at: "2026-12-01T12:00:00Z" };
        bed.edit_session(dir, (current) => hold_group(current, "g1", hold));
        await round();
        expect(linear.moves()).toEqual(["GKA-1 Canceled", "GKA-2 Canceled", "GKA-3 In Dev Env"]);
        bed.edit_session(dir, (current) => hold_group(current, "g1", null));
        await round();
        expect(linear.moves().slice(3)).toEqual(["GKA-1 In Progress", "GKA-2 In Progress"]);
    });

    it("closes when every pull request was dropped", async () => {
        await unit();
        set_pr(dir, "backend", 7, "closed");
        set_pr(dir, "web", 3, "closed");
        await round();
        expect(linear.moves()).toEqual(["GKA-1 Canceled", "GKA-2 Canceled", "GKA-3 Canceled"]);
    });
});

describe("a state the daemon did not set", () => {
    it("moves a ticket of an open pull request from the old In Review to In Progress, once",
        async () => {
            // The operator's session of 2026-12-01: two open pull requests under a parent,
            // all three written In Review by the build before.
            set_pr(dir, "backend", 6220, "open");
            set_pr(dir, "web", 9981, "open");
            const parent = await old_ticket("Client-ready rule", "In Review");
            const backend = await old_ticket("feat: backend 6220", "In Review", parent);
            const web = await old_ticket("feat: web 9981", "In Review", parent);
            store.write(dir, {
                prs: { [url_of("backend", 6220)]: backend, [url_of("web", 9981)]: web },
                parents: { c1: parent },
            });
            await round();
            expect(linear.moves()).toEqual([
                `${parent.identifier} In Progress`, `${backend.identifier} In Progress`,
                `${web.identifier} In Progress`,
            ]);
            linear.calls = [];
            await round();
            await round();
            expect(linear.calls).toEqual([]);
            // The team uses In Review for the review on the dev environment. A person who
            // puts an open ticket there again is not corrected a second time.
            linear.named(backend.identifier).state = { name: "In Review", type: "started" };
            set_pr(dir, "backend", 6220, "open", "feat: backend 6220, renamed");
            await round();
            expect(linear.moves()).toHaveLength(3);
            expect(linear.named(backend.identifier).state.name).toBe("In Review");
        });

    it("leaves In Review set by hand on a staged ticket, and writes Done at the release",
        async () => {
            const id = await staged(dir, "backend", 7, "sha-7");
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`]);
            // A person starts the review on the dev environment.
            linear.named(id).state = { name: "In Review", type: "started" };
            linear.calls = [];
            await round();
            await round();
            expect(linear.calls).toEqual([]);
            // A title edit is sent, and no state with it.
            set_pr(dir, "backend", 7, "merged", "feat: backend 7, with a better title");
            const sent = linear.updates.length;
            await round();
            expect(linear.updates.slice(sent)).toEqual([{
                identifier: id,
                change: expect.objectContaining({ title: "feat: backend 7, with a better title" }),
            }]);
            expect(linear.updates.at(-1)?.change.state_id).toBeUndefined();
            expect(linear.named(id).state.name).toBe("In Review");
            expect(ticket_of(dir, "backend", 7).state).toBe("In Review");
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`]);
            release("backend", "sha-b", "feat: backend 7 (#7)");
            await round();
            expect(linear.moves()).toEqual([`${id} In Dev Env`, `${id} Done`]);
            expect(linear.named(id).state.name).toBe("Done");
        });

    it("moves an adopted ticket forward by its state only, and never closes it", async () => {
        const made = await linear.create_issue({
            team_id: "team-1", title: "[Bug] Cards show without a price", description: "by Ana",
            state_id: "s-todo", assignee_id: "user-2", label_ids: [], parent_id: null,
        });
        linear.linked.set(url_of("backend", 7), made.id);
        set_pr(dir, "backend", 7, "open");
        await round();
        set_pr(dir, "backend", 7, "merged");
        merged_into("backend", 7, "develop", "sha-7");
        await round();
        release("backend", "sha-b", "feat: backend 7 (#7)");
        await round();
        expect(linear.moves()).toEqual(["GKA-1 In Progress", "GKA-1 In Dev Env", "GKA-1 Done"]);
        // Its words were never sent, and no ticket was made beside it.
        expect(linear.updates.every(({ change }) =>
            change.title === undefined && change.description === undefined)).toBe(true);
        expect(linear.board()).toEqual(["GKA-1 Done [Bug] Cards show without a price"]);
        expect(ticket_of(dir, "backend", 7)).toMatchObject({ adopted: true, state: "Done" });
    });
});

/** The session's `linear` block as its file holds it now. */
function linear_of_file(session: string): SessionLinear | undefined {
    return store.read(session)?.linear;
}

/**
 * A session's own copy of a spec whose `linear` block is `block`. A session that names no
 * project reads it at each poll round.
 */
function write_spec(session: string, block: string[]): void {
    const stack = join(bed.home.sessions, session, "stack");
    mkdirSync(stack, { recursive: true });
    writeFileSync(join(stack, "spinner.yaml"), [
        "name: acme", "base: develop", "repos: {}", "services: {}",
        "pipeline:", "  linear:", ...block.map((line) => `    ${line}`), "",
    ].join("\n"));
}

describe("the plugin on a daemon", () => {
    /** The bed again, with the plugin as the daemon runs it: on, with the two fakes. */
    async function plugged(): Promise<void> {
        await bed.close();
        bed = plugin_bed({
            plugins: [{ plugin: linear_plugin({ api: linear }), default_enabled: true }],
            gh: github.answer,
        });
        const ctx = bed.context(linear_plugin());
        store = ticket_store(ctx);
        waiting = ctx.store;
        dir = bed.create_session("Client-ready rule");
    }

    it("marks a ticket done after its session was archived and the daemon started again",
        async () => {
            await plugged();
            // An older spec: `merged` names the staging state, and `open` wins over `draft`.
            write_spec(dir, [
                "team: GKA", "production: main",
                "states: { draft: In Progress, open: In Review, merged: In Dev Env }",
            ]);
            set_pr(dir, "backend", 7, "merged");
            set_pr(dir, "web", 3, "merged");
            merged_into("backend", 7, "develop", "sha-7");
            merged_into("web", 3, "dev", "sha-3");
            const parent = await old_ticket("Client-ready rule", "In Review");
            const backend = await old_ticket("feat: backend 7", "In Review", parent);
            const web = await old_ticket("feat: web 3", "In Review", parent);
            store.write(dir, {
                prs: { [url_of("backend", 7)]: backend, [url_of("web", 3)]: web },
                parents: { c1: parent },
            });
            await bed.poll();
            await bed.poll();
            expect(linear.moves()).toEqual([
                "GKA-1 In Dev Env", "GKA-2 In Dev Env", "GKA-3 In Dev Env",
            ]);
            expect(bed.logged.filter((line) => line.includes("states.draft"))).toHaveLength(1);
            expect(stored_waiting()).toEqual(["GKA-2", "GKA-3"]);
            // The session ends before the release. The daemon is started again.
            bed.archive_session(dir);
            await bed.restart();
            await bed.poll();
            expect(linear.moves()).toHaveLength(3);
            expect(stored_waiting()).toEqual(["GKA-2", "GKA-3"]);
            // The backend change is released: its ticket is done, the parent waits.
            release("backend", "sha-b", "feat: backend 7 [GKA-2] (#7)");
            await bed.poll();
            expect(linear.moves().slice(3)).toEqual(["GKA-2 Done"]);
            expect(stored_waiting()).toEqual(["GKA-3"]);
            await bed.restart();
            await bed.poll();
            expect(linear.moves().slice(3)).toEqual(["GKA-2 Done"]);
            // The web change is released: the last ticket and the parent are done.
            release("web", "sha-w", "feat: web 3 [GKA-3] (#3)");
            await bed.poll();
            expect(linear.moves().slice(3)).toEqual(["GKA-2 Done", "GKA-3 Done", "GKA-1 Done"]);
            expect(stored_waiting()).toEqual([]);
            expect(bed.logged).toContain(
                `linear ${dir}: GKA-1 Done (the session is archived)`,
            );
            const calls = github.calls.length;
            await bed.poll();
            expect(github.calls).toHaveLength(calls);
        });

    it("follows the project's spec as it is now, in a session made before it was changed",
        async () => {
            await plugged();
            const adopted = await bed.adopt_pull_request();
            // The session took its copy of the spec before the project named a team.
            appendFileSync(adopted.spec_path, "  linear:\n    team: GKA\n");
            await bed.poll();
            expect(linear.board()).toEqual([
                "GKA-1 In Progress feat: example feature from a real PR, title scrubbed",
            ]);
            // The project's file gains state names and a production branch: the session
            // follows at the next round, with nothing done to it.
            appendFileSync(adopted.spec_path, "    states: { open: In Review }\n");
            appendFileSync(adopted.spec_path, "    production: main\n");
            await bed.poll();
            expect(linear.moves()).toEqual(["GKA-1 In Review"]);
            await bed.poll();
            expect(linear.moves()).toHaveLength(1);
            expect(bed.logged.filter((line) => line.includes("own copy"))).toEqual([]);
            // The project's file is gone: the session's copy is read, and that is said once.
            rmSync(adopted.spec_path);
            appendFileSync(
                adopted.session_spec_path,
                "  linear:\n    team: GKA\n    states: { working: In Dev Env }\n",
            );
            await bed.poll();
            await bed.poll();
            expect(linear.moves()).toEqual(["GKA-1 In Review", "GKA-1 In Dev Env"]);
            expect(bed.logged.filter((line) => line.includes("own copy"))).toHaveLength(1);
            expect(linear_of_file(adopted.dir)?.prs[FAKE_PR_URL]?.state).toBe("In Dev Env");
        });

    it("is the simple workflow for a project without a production branch: merged is done",
        async () => {
            await plugged();
            write_spec(dir, ["team: GKA"]);
            set_pr(dir, "backend", 7, "merged");
            const ticket = await old_ticket("feat: backend 7", "In Progress");
            store.write(dir, { prs: { [url_of("backend", 7)]: ticket }, parents: {} });
            const report = await bed.poll();
            expect(report.errors).toEqual([]);
            expect(linear.moves()).toEqual(["GKA-1 Done"]);
            await bed.poll();
            expect(linear.moves()).toEqual(["GKA-1 Done"]);
            // GitHub was asked nothing, and the plugin's store was never made.
            expect(github.calls).toEqual([]);
            expect(existsSync(join(bed.home.root, "plugins"))).toBe(false);
        });
});
