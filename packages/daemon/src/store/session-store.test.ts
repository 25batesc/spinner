// Goal: a created session directory has exactly the layout docs/SESSION_PROTOCOL.md describes,
// and the store reads back what it wrote. Method: point SPINNER_HOME at a fresh temporary
// directory, create sessions, and inspect the files and the listing.
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolve_home, type SpinnerHome } from "../home.js";
import { render_agents_file } from "./mission-template.js";
import {
    SESSION_FILES,
    SESSION_SUBDIRS,
    create_session,
    focus_summary,
    list_sessions,
    next_session_id,
    read_session,
    session_numbers_in_other_homes,
    slugify,
    write_session,
    write_session_field,
} from "./session-store.js";

let home: SpinnerHome;

beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), "spinner-home-"));
    home = resolve_home({ SPINNER_HOME: root });
});

afterEach(() => {
    rmSync(home.root, { recursive: true, force: true });
});

describe("create_session", () => {
    it("creates the protocol layout", () => {
        const now = new Date(2026, 9, 26, 17, 30, 0);
        const summary = create_session(home, { title: "Payments: refund flow", now });

        expect(summary.dir).toBe("s001-payments-refund-flow");
        expect(summary.path).toBe(join(home.sessions, "s001-payments-refund-flow"));
        for (const subdir of SESSION_SUBDIRS) {
            expect(existsSync(join(summary.path, subdir)), subdir).toBe(true);
        }
        for (const file of SESSION_FILES) {
            expect(existsSync(join(summary.path, file)), file).toBe(true);
        }
        const entries = readdirSync(summary.path).sort();
        expect(entries).toEqual([...SESSION_SUBDIRS, ...SESSION_FILES].sort());

        const yaml = parse(readFileSync(join(summary.path, "session.yaml"), "utf8"));
        expect(yaml).toMatchObject({
            version: 1,
            id: "s001",
            slug: "payments-refund-flow",
            title: "Payments: refund flow",
            stage: "planned",
            // Dogfood #2: a session being created asks nothing of the operator.
            needs_human: null,
            branch: "feat/payments-refund-flow",
            base: "main",
            repos: {},
            stack: { state: "none" },
            agents: {},
        });
        expect(yaml.created).toMatch(/^2026-10-26T17:30:00[+-]\d\d:\d\d$/);

        const mission = readFileSync(join(summary.path, "MISSION.md"), "utf8");
        expect(mission.startsWith("# s001 · Payments: refund flow\n")).toBe(true);
        for (const heading of ["Goal", "Done when", "Plan", "Roster", "Contracts & decisions",
            "Log"]) {
            expect(mission, heading).toContain(`\n## ${heading}\n`);
        }
        expect(mission).not.toContain("## Open questions");
        expect(mission).toContain("- 17:30 operator: session created");
    });

    it("numbers sessions after the highest existing id", () => {
        create_session(home, { title: "first" });
        mkdirSync(join(home.sessions, "s041-handmade"));
        expect(next_session_id(home)).toBe("s042");
        const third = create_session(home, { title: "third", slug: "custom" });
        expect(third.dir).toBe("s042-custom");
    });

    it("sees the sessions of other homes the proxy's route files name", () => {
        const proxy = join(home.root, "proxy");
        const other = join(home.root, "other-home");
        mkdirSync(join(other, "sessions", "s007-theirs"), { recursive: true });
        mkdirSync(join(other, "archive", "s009-closed"), { recursive: true });
        mkdirSync(proxy, { recursive: true });
        writeFileSync(join(proxy, "spinner-s003.yaml"), `# home: ${other}\nhttp: {}\n`);
        writeFileSync(join(proxy, "spinner-s002.yaml"), `# home: ${home.root}\nhttp: {}\n`);
        const machine: SpinnerHome = { ...home, proxy, ids_scope: "machine" };
        expect(session_numbers_in_other_homes(machine)).toEqual([9]);
        // Machine scope also asks Docker, which may know higher ids on this machine.
        expect(Number.parseInt(next_session_id(machine).slice(1), 10)).toBeGreaterThanOrEqual(10);
        expect(session_numbers_in_other_homes({ ...machine, proxy: join(home.root, "x") })).toEqual(
            [],
        );
    });

    it("refuses an empty title and a home inside a git repo", () => {
        expect(() => create_session(home, { title: "   " })).toThrow(/title/);
        mkdirSync(join(home.root, ".git"));
        expect(() => create_session(home, { title: "x" })).toThrow(/inside a git repository/);
    });
});

describe("list_sessions and read_session", () => {
    it("returns an empty list when the sessions directory does not exist", () => {
        expect(list_sessions(home)).toEqual({ sessions: [], errors: [] });
    });

    it("lists created sessions sorted and reports unreadable ones", () => {
        create_session(home, { title: "Beta" });
        create_session(home, { title: "Alpha" });
        mkdirSync(join(home.sessions, "s999-broken"));
        writeFileSync(join(home.sessions, "s999-broken", "session.yaml"), "version: 1\n");
        mkdirSync(join(home.sessions, "not-a-session"));

        const result = list_sessions(home);
        expect(result.sessions.map((entry) => entry.dir)).toEqual(["s001-beta", "s002-alpha"]);
        expect(result.errors.map((entry) => entry.dir)).toEqual(["not-a-session", "s999-broken"]);
        expect(result.errors[1]?.error).toMatch(/missing string `id`/);
    });

    it("rejects a session.yaml from a newer version", () => {
        mkdirSync(join(home.sessions, "s007-future"), { recursive: true });
        writeFileSync(
            join(home.sessions, "s007-future", "session.yaml"),
            "version: 99\nid: s007\nslug: future\ntitle: t\nstage: planned\n",
        );
        const read = read_session(home, "s007-future");
        expect(read.ok).toBe(false);
        if (!read.ok) {
            expect(read.error).toMatch(/newer than supported/);
        }
    });
});

describe("the kinds of session that were removed", () => {
    const rewrite = (dir: string, edit: (text: string) => string): void => {
        const file = join(home.sessions, dir, "session.yaml");
        writeFileSync(file, edit(readFileSync(file, "utf8")));
    };

    it("reads an old planning session as an ordinary session", () => {
        const plan = create_session(home, { title: "Plan" });
        rewrite(plan.dir, (text) => `kind: plan\n${text}`);
        const read = read_session(home, plan.dir);
        expect(read.ok && read.summary.session.kind).toBeUndefined();
        expect(list_sessions(home).sessions.map((entry) => entry.dir)).toEqual([plan.dir]);
    });

    it("leaves an old review session out of the list, keeps its files, and numbers past it", () => {
        const kept = create_session(home, { title: "Kept" });
        const review = create_session(home, { title: "Review" });
        rewrite(review.dir, (text) => `kind: review\n${text}`);
        const listed = list_sessions(home);
        expect(listed.sessions.map((entry) => entry.dir)).toEqual([kept.dir]);
        // Not a session and not an error: the poller must not report it at every round.
        expect(listed.errors).toEqual([]);
        const read = read_session(home, review.dir);
        expect(read.ok).toBe(false);
        expect(!read.ok && read.error).toMatch(/review sessions were removed on 2026-11-30/);
        expect(existsSync(join(home.sessions, review.dir, "session.yaml"))).toBe(true);
        // Its id stays taken, so a new session cannot land on its directory.
        expect(next_session_id(home)).toBe("s003");
    });
});

describe("a focused write", () => {
    it("stores the change's fields into the file as it is now, and nothing else", () => {
        const created = create_session(home, { title: "Focus" });
        // A job takes the session, focused on its one change.
        const held = focus_summary(created, "c1");
        // Meanwhile the daemon records an agent in the file.
        const fresh = read_session(home, created.dir);
        expect(fresh.ok).toBe(true);
        if (!fresh.ok) {
            return;
        }
        fresh.summary.session.agents = { lead: { harness: "tty", model: "m", process: "idle" } };
        write_session(fresh.summary);
        // The job finishes and writes what it saw of the change; a spread keeps the focus.
        write_session({ ...held, session: { ...held.session, stage: "building", agents: {} } });
        const after = read_session(home, created.dir);
        expect(after.ok && after.summary.session.stage).toBe("building");
        expect(after.ok && Object.keys(after.summary.session.agents)).toEqual(["lead"]);
        expect(() => focus_summary(held, "c1")).toThrow(/focused already/);
        // A job that owns one field (the stack) stores that field alone.
        const stale = { ...created, session: { ...created.session, title: "stale" } };
        stale.session.stack = { state: "up" };
        write_session_field(stale, "stack");
        const last = read_session(home, created.dir);
        expect(last.ok && last.summary.session.stack.state).toBe("up");
        expect(last.ok && last.summary.session.title).toBe("Focus");
        expect(last.ok && last.summary.session.stage).toBe("building");
        expect(() => focus_summary(created, "c9")).toThrow(/no change "c9"/);
    });
});

describe("render_agents_file", () => {
    it("names the mission and the briefs by path, and no EGM directory", () => {
        const input = { id: "s040", dir: "s040-flag", path: "/home/sessions/s040-flag" };
        const text = render_agents_file(input);
        expect(text).toContain("The mission is `/home/sessions/s040-flag/MISSION.md`.");
        expect(text).toContain("`/home/sessions/s040-flag/agents/<your-name>/BRIEF.md`");
        expect(text).not.toContain("EGM");
        expect(render_agents_file({ id: "s040", dir: "s040-flag" })).toContain(
            "The mission is `MISSION.md`.",
        );
    });

    it("adds one section for each context file above a repo, after the stack", () => {
        const text = render_agents_file({
            id: "s040",
            dir: "s040-flag",
            hosts: { web: "web.s040.localhost" },
            inherited: [
                { path: "/Users/op/acme/AGENTS.md", text: "# acme\n\nUse the dev database.\n\n" },
                { path: "/Users/op/acme/payments/AGENTS.md", text: null },
            ],
        });
        const copied = text.indexOf("## Instructions from `/Users/op/acme/AGENTS.md`");
        const named = text.indexOf("## Instructions from `/Users/op/acme/payments/AGENTS.md`");
        expect(text.indexOf("## Stack")).toBeGreaterThan(0);
        expect(copied).toBeGreaterThan(text.indexOf("## Stack"));
        expect(named).toBeGreaterThan(copied);
        expect(text).toContain("# acme\n\nUse the dev database.\n\n## Instructions from");
        expect(text.slice(named)).toContain("It is too large for Spinner to copy.");
        expect(render_agents_file({ id: "s040", dir: "s040-flag" })).not.toContain(
            "Instructions from",
        );
    });
});

describe("slugify", () => {
    it("lower-cases and collapses punctuation", () => {
        expect(slugify("Payments: refund flow!")).toBe("payments-refund-flow");
        expect(slugify("  --Already-slug--  ")).toBe("already-slug");
    });
});
