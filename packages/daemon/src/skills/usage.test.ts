// The ledger of skill uses, through pi session files written into temporary homes and
// through a daemon with the fake pi: what is a use, which skill a path is, that no way of
// seeing a use counts it twice, the bound, and the windows of days.
import {
    chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    ContextResponse, SkillUsageDetailResponse, SkillsResponse, SpinnerEvent,
} from "@spinner/protocol";
import { SKILL_USAGE_FILE } from "@spinner/protocol";
import { start_daemon, type Daemon } from "../server.js";
import { restore_archived } from "../store/archive.js";
import { create_session, type SessionSummary } from "../store/session-store.js";
import { discover_skills } from "./discover.js";
import { temp_machine, write_settings_json, write_skill, type TempMachine } from "./testing.js";
import { SkillUsageLedger, transcript_uses } from "./usage.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const NOW = new Date("2026-12-01T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60_000;

let machine: TempMachine;
beforeEach(() => {
    machine = temp_machine();
});
afterEach(() => machine.close());

const ago = (days: number): string => new Date(NOW.getTime() - days * DAY_MS).toISOString();

/** A `read` tool call as an assistant message's part. */
function read(id: string, path: string): Record<string, unknown> {
    return { type: "toolCall", id, name: "read", arguments: { path } };
}

/** One entry of a pi session file, as docs/session-format.md of pi has it. */
function entry(ts: string, role: string, content: unknown, id = `e-${ts}`): string {
    const message = { role, content, timestamp: Date.parse(ts) };
    return JSON.stringify({ type: "message", id, parentId: null, timestamp: ts, message });
}

function write_transcript(
    session_path: string, agent: string, lines: string[], cwd = "/work",
): string {
    const dir = join(session_path, "agents", agent, "pi");
    mkdirSync(dir, { recursive: true });
    const head = { type: "session", version: 3, id: agent, timestamp: ago(100), cwd };
    const file = join(dir, `${agent}.jsonl`);
    writeFileSync(file, `${[JSON.stringify(head), ...lines].join("\n")}\n`);
    return file;
}

/** The agent's copy of pi's config directory, as a path: the links are not needed here. */
function copy_of(session: SessionSummary, agent: string): string {
    return join(session.path, "agents", agent, "pi", "idle-config");
}

function ledger_of(lines_max?: number): SkillUsageLedger {
    return new SkillUsageLedger(machine.places.home, {
        places: () => machine.places, now: () => NOW,
        ...(lines_max === undefined ? {} : { lines_max }),
    });
}

function ledger_lines(): Record<string, unknown>[] {
    const file = join(machine.places.home.root, SKILL_USAGE_FILE);
    return readFileSync(file, "utf8").trim().split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Skills in every place, and a live and an archived session that read them. */
function fill(): { live: SessionSummary; archived: SessionSummary } {
    const { config_dir, user_home, home } = machine.places;
    write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Extract text.");
    write_skill(join(config_dir, "shared", "sql-review"), "sql-review", "Review SQL.");
    write_skill(join(user_home, ".agents", "skills", "notes"), "notes", "Keep notes.");
    const pkg = join(config_dir, "npm", "node_modules", "@acme", "pi-tools");
    write_skill(join(pkg, "skills", "atlas-map"), "atlas-map", "Draw a map.");
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
    write_settings_json(config_dir, { skills: ["shared"], packages: ["npm:@acme/pi-tools"] });
    const live = create_session(home, { title: "Checkout flow" });
    write_skill(join(live.path, "skills", "handoff"), "handoff", "Hand a session over.");
    const copy = copy_of(live, "lead");
    const work = join(machine.root, "work");
    const command = `<skill name="sql-review" location="${copy}/shared/sql-review/SKILL.md">\n`
        + `References are relative to ${copy}/shared/sql-review.\n\nThe body.\n</skill>\n\nnow`;
    write_transcript(live.path, "lead", [
        entry(ago(1), "assistant", [read("c1", `${copy}/skills/pdf-tools/SKILL.md`)]),
        // A reference file of the skill is not a second use.
        entry(ago(1), "assistant", [read("c2", `${copy}/skills/pdf-tools/references/a.md`)]),
        entry(ago(2), "assistant", [
            read("c3", join(user_home, ".agents", "skills", "notes", "SKILL.md")),
            read("c4", "~/.agents/skills/notes/SKILL.md"),
        ]),
        entry(ago(3), "assistant", [
            read("c5", `${copy}/npm/node_modules/@acme/pi-tools/skills/atlas-map/SKILL.md`),
        ]),
        entry(ago(4), "assistant", [read("c6", join(live.path, "skills", "handoff", "SKILL.md"))]),
        // A SKILL.md of some project, by an absolute and by a relative path: no skill.
        entry(ago(5), "assistant", [
            read("c7", join(work, "docs", "SKILL.md")), read("c8", "docs/SKILL.md"),
        ]),
        // A shell that prints the file is not the read tool.
        entry(ago(5), "assistant", [{
            type: "toolCall", id: "c9", name: "bash",
            arguments: { command: `cat ${copy}/skills/pdf-tools/SKILL.md` },
        }]),
        entry(ago(6), "user", [{ type: "text", text: command }], "u1"),
        entry(ago(6), "user", [{ type: "text", text: "use /skill:pdf-tools please" }], "u2"),
    ], work);
    const archived = create_session(home, { title: "Old invoices" });
    // The path as it was while the session was live: it does not exist any more.
    const then = `${copy_of(archived, "worker")}/skills/pdf-tools/SKILL.md`;
    write_transcript(archived.path, "worker", [
        entry(ago(40), "assistant", [read("a1", then)]),
    ]);
    mkdirSync(home.archive, { recursive: true });
    renameSync(archived.path, join(home.archive, archived.dir));
    return { live, archived };
}

describe("the backfill", () => {
    it("counts a load once, by each form of path, and nothing that is no load", async () => {
        const { live, archived } = fill();
        const { config_dir, user_home } = machine.places;
        const ledger = ledger_of();
        expect(ledger.backfill_done()).toBe(false);
        expect(await ledger.fold()).toBe(7);
        expect(ledger.backfill_done()).toBe(true);
        const uses = ledger_lines().map((line) => [
            line["call"], line["how"], line["name"], line["place"], line["source"], line["dir"],
        ]);
        const pdf = join(config_dir, "skills", "pdf-tools");
        const pkg = join(config_dir, "npm", "node_modules", "@acme", "pi-tools");
        expect(uses).toEqual([
            ["c1", "read", "pdf-tools", "user", "Your skills", pdf],
            ["c3", "read", "notes", "agents", "~/.agents/skills",
                join(user_home, ".agents", "skills", "notes")],
            ["c4", "read", "notes", "agents", "~/.agents/skills",
                join(user_home, ".agents", "skills", "notes")],
            ["c5", "read", "atlas-map", "package", "npm:@acme/pi-tools",
                join(pkg, "skills", "atlas-map")],
            ["c6", "read", "handoff", "session", live.dir, join(live.path, "skills", "handoff")],
            ["entry:u1", "command", "sql-review", "listed", "shared",
                join(config_dir, "shared", "sql-review")],
            ["a1", "read", "pdf-tools", "user", "Your skills", pdf],
        ]);
        // A line holds these fields and no text of a prompt or of a file.
        expect(Object.keys(ledger_lines()[0] ?? {}).sort()).toEqual(
            ["agent", "call", "dir", "how", "name", "place", "session", "source", "ts"],
        );
        expect(ledger_lines().map((line) => [line["session"], line["agent"]]).at(-1))
            .toEqual([archived.dir, "worker"]);

        const list = ledger.with_usage(discover_skills(machine.places).response);
        const usage = Object.fromEntries(list.skills.map((skill) => [skill.name, skill.usage]));
        expect(usage["pdf-tools"]).toEqual({
            days_7: 1, days_30: 1, days_90: 2, all: 2, commands: 0, last: ago(1),
        });
        expect(usage["notes"]).toMatchObject({ days_7: 2, all: 2, last: ago(2) });
        expect(usage["sql-review"]).toMatchObject({ days_7: 1, all: 1, commands: 1 });
        expect(usage["atlas-map"]).toMatchObject({ all: 1 });
        // The session's own skill is not in the installed list: it is among the others.
        expect(list.usage).toMatchObject({ recorded: 7, backfill: "done", now: NOW.toISOString() });
        expect(list.usage.others.map((skill) => [skill.name, skill.place, skill.usage.all]))
            .toEqual([["handoff", "session", 1]]);
        expect(ledger.skills_read(live.dir, "lead"))
            .toEqual(["pdf-tools", "notes", "atlas-map", "handoff", "sql-review"]);
        expect(ledger.skills_read(live.dir, "worker")).toEqual([]);
    });

    it("does not count a use twice: a second read, a restart, an archive, a restore", async () => {
        const { live, archived } = fill();
        const { home } = machine.places;
        const first = ledger_of();
        await first.fold();
        expect(await first.fold()).toBe(0);
        // A transcript that grew is read again from its start.
        const file = join(live.path, "agents", "lead", "pi", "lead.jsonl");
        const more = entry(ago(0.5), "assistant", [
            read("c10", `${copy_of(live, "lead")}/skills/pdf-tools/SKILL.md`),
        ]);
        writeFileSync(file, `${readFileSync(file, "utf8")}${more}\n`);
        expect(await first.fold()).toBe(1);
        // A new daemon reads the file of the ledger and every transcript again.
        const second = ledger_of();
        expect(second.recorded()).toBe(8);
        expect(await second.fold()).toBe(0);
        renameSync(live.path, join(home.archive, live.dir));
        expect(await ledger_of().fold()).toBe(0);
        restore_archived(home, archived.dir);
        const last = ledger_of();
        expect(await last.fold()).toBe(0);
        expect(last.recorded()).toBe(8);
        expect(ledger_lines()).toHaveLength(8);
    });

    it("keeps the uses of a skill that was removed, under the name it had", async () => {
        const { live } = fill();
        const { config_dir } = machine.places;
        const ledger = ledger_of();
        await ledger.fold();
        rmSync(join(config_dir, "skills", "pdf-tools"), { recursive: true });
        // A read of the removed skill that is found only now still names its place.
        const session = create_session(machine.places.home, { title: "Later" });
        write_transcript(session.path, "lead", [entry(ago(0.2), "assistant", [
            read("d1", `${copy_of(session, "lead")}/skills/pdf-tools/SKILL.md`),
        ])]);
        expect(await ledger.fold()).toBe(1);
        const list = ledger.with_usage(discover_skills(machine.places).response);
        expect(list.skills.map((skill) => skill.name)).not.toContain("pdf-tools");
        expect(list.usage.others[0]).toEqual({
            dir: join(config_dir, "skills", "pdf-tools"), name: "pdf-tools", place: "user",
            source: "Your skills",
            usage: { days_7: 2, days_30: 2, days_90: 3, all: 3, commands: 0, last: ago(0.2) },
        });
        const detail = ledger.detail(machine.places.home, join(config_dir, "skills", "pdf-tools"));
        expect(detail.recent.map((use) => [use.ts, use.title, use.where, use.agent])).toEqual([
            [ago(0.2), "Later", "live", "lead"],
            [ago(1), "Checkout flow", "live", "lead"],
            [ago(40), "Old invoices", "archived", "worker"],
        ]);
        expect(detail.sessions.map((entry_) => entry_.uses)).toEqual([1, 1, 1]);
        expect(live.dir).toBe(detail.recent[1]?.session);
    });
});

describe("the windows and the bound", () => {
    function many(days: number[]): void {
        const { config_dir, home } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Extract text.");
        const session = create_session(home, { title: "Many" });
        const path = `${copy_of(session, "lead")}/skills/pdf-tools/SKILL.md`;
        write_transcript(session.path, "lead", days.map(
            (day, index) => entry(ago(day), "assistant", [read(`m${index}`, path)]),
        ));
    }

    it("counts the last 7, 30 and 90 days from a fixed clock", async () => {
        many([1, 6.9, 8, 29, 31, 89, 91]);
        const ledger = ledger_of();
        await ledger.fold();
        const [skill] = ledger.with_usage(discover_skills(machine.places).response).skills;
        expect(skill?.usage).toEqual({
            days_7: 2, days_30: 4, days_90: 6, all: 7, commands: 0, last: ago(1),
        });
    });

    it("folds the oldest lines into monthly totals at the bound, and the count stays", async () => {
        many([400, 399, 300, 200, 100, 50, 20, 10, 5, 1]);
        const ledger = ledger_of(4);
        expect(await ledger.fold()).toBe(10);
        const lines = ledger_lines();
        const months = lines.filter((line) => typeof line["month"] === "string");
        expect(months.map((line) => [line["month"], line["uses"]])).toEqual([
            ["2025-10", 2], ["2026-02", 1], ["2026-05", 1], ["2026-08", 1], ["2026-10", 1],
            ["2026-11", 2],
        ]);
        expect(lines.filter((line) => typeof line["call"] === "string")).toHaveLength(2);
        expect(lines.some((line) => line["folded_through"] === ago(10))).toBe(true);
        const usage = (from: SkillUsageLedger): unknown =>
            from.with_usage(discover_skills(machine.places).response).skills[0]?.usage;
        const wanted = { days_7: 2, days_30: 2, days_90: 2, all: 10, commands: 0, last: ago(1) };
        expect(usage(ledger)).toEqual(wanted);
        // A new daemon reads the same transcripts again: the folded uses are not new.
        const again = ledger_of(4);
        expect(again.recorded()).toBe(10);
        expect(await again.fold()).toBe(0);
        expect(usage(again)).toEqual(wanted);
    });

    it("says since when a skill is here: its file's time, or the time of its add", () => {
        const { config_dir } = machine.places;
        const old = write_skill(join(config_dir, "skills", "old-one"), "old-one", "Old.");
        utimesSync(old, Date.parse(ago(60)) / 1000, Date.parse(ago(60)) / 1000);
        write_skill(join(config_dir, "skills", "new-one"), "new-one", "New.");
        const added = join(config_dir, "skills", "added-one");
        write_skill(added, "added-one", "Added.");
        const origin = { source: "s", path: "p", commit: "c", added: ago(3) };
        writeFileSync(join(added, ".spinner-origin.json"), JSON.stringify(origin));
        const { skills } = discover_skills(machine.places).response;
        const since = Object.fromEntries(skills.map((skill) => [skill.name, skill.added ?? ""]));
        expect(since["old-one"]).toBe(ago(60));
        expect(since["added-one"]).toBe(ago(3));
        expect(Date.now() - Date.parse(since["new-one"] ?? "")).toBeLessThan(60_000);
    });
});

describe("a pi session file", () => {
    it("gives the reads of Markdown files and the skill commands, and its cwd", () => {
        const tag = "<skill name=\"a\" location=\"/a/SKILL.md\">";
        const text = [
            JSON.stringify({ type: "session", version: 3, id: "x", cwd: "/work/web" }),
            entry(ago(1), "assistant", [
                { type: "text", text: "I read SKILL.md" }, read("r1", "/a/SKILL.md"),
                read("r2", "/a/notes.txt"),
            ]),
            entry(ago(2), "toolResult", [{ type: "text", text: "\"toolCall\" x.md" }]),
            "not json .md \"toolCall\"",
            entry(ago(3), "user", `${tag}\nReferences are relative to /a.\n`, "u9"),
            entry(ago(3), "user", `${tag} typed by hand`, "u8"),
        ].join("\n");
        expect(transcript_uses(text)).toEqual({
            cwd: "/work/web",
            uses: [
                { ts: ago(1), how: "read", call: "r1", path: "/a/SKILL.md" },
                { ts: ago(1), how: "read", call: "r2", path: "/a/notes.txt" },
                { ts: ago(3), how: "command", call: "entry:u9", path: "/a/SKILL.md" },
            ],
        });
    });
});

describe("a live read", { timeout: 60_000 }, () => {
    let daemon: Daemon;
    let events: SpinnerEvent[];
    let saved: string | undefined;

    async function boot(): Promise<void> {
        daemon = await start_daemon({
            home: machine.places.home, port: 0, log: () => undefined, poll_seconds: 0,
            notify: async () => undefined, ui_dir: null, observe_interval_ms: 60_000,
            pi: FAKE_PI, extension: null, cwd: machine.root,
            user_home: machine.places.user_home,
        });
        events = [];
        daemon.bus.subscribe((event) => events.push(event));
    }

    beforeEach(() => {
        chmodSync(FAKE_PI, 0o755);
        saved = process.env["PI_CODING_AGENT_DIR"];
        process.env["PI_CODING_AGENT_DIR"] = machine.places.config_dir;
    });
    afterEach(async () => {
        await daemon.close();
        process.env["PI_CODING_AGENT_DIR"] = saved;
    });

    function call(method: string, path: string, body?: unknown): Promise<Response> {
        return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
            method,
            headers: { "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    }

    async function until(check: () => boolean | Promise<boolean>): Promise<void> {
        for (let poll = 0; poll < 1000; poll += 1) {
            if (await check()) {
                return;
            }
            await new Promise((done) => setTimeout(done, 10));
        }
        throw new Error("condition not met in time");
    }

    async function pdf_usage(): Promise<SkillsResponse["skills"][number]["usage"] | undefined> {
        const list = (await (await call("GET", "/skills")).json()) as SkillsResponse;
        return list.skills.find((skill) => skill.name === "pdf-tools")?.usage;
    }

    it("is counted once: by its event, by its file, and after a restart", async () => {
        const { config_dir, home } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Extract text.");
        const session = create_session(home, { title: "Live" });
        mkdirSync(join(session.path, "agents", "ui"), { recursive: true });
        writeFileSync(join(session.path, "agents", "ui", "BRIEF.md"), "# ui\n");
        await boot();
        expect((await call("POST", `/sessions/${session.dir}/agents`, { name: "ui" })).status)
            .toBe(201);
        expect(await pdf_usage()).toMatchObject({ all: 0, last: null });
        // The path pi gives the model: through the agent's copy of the config directory.
        const copy = join(session.path, "agents", "ui", "pi", "idle-config");
        expect(existsSync(join(copy, "skills", "pdf-tools", "SKILL.md"))).toBe(true);
        const text = `read-skill ${copy}/skills/pdf-tools/SKILL.md`;
        const base = `/sessions/${session.dir}/agents/ui`;
        expect((await call("POST", `${base}/prompt`, { text })).status).toBe(200);
        await until(() => events.some((event) => event.type === "skill.used"));
        expect(events.filter((event) => event.type === "skill.used")).toMatchObject([
            { session: session.dir, agent: "ui", skill: "pdf-tools" },
        ]);
        expect(await pdf_usage()).toMatchObject({ days_7: 1, all: 1 });
        // The fake pi wrote the same call into its session file; the settled turn has the
        // daemon read that file, and the use is still one.
        await until(() => events.some((event) => event.type === "agent.settled"));
        const file = join(session.path, "agents", "ui", "pi", "ui.jsonl");
        expect(readFileSync(file, "utf8")).toContain("\"toolCall\"");
        await until(() => daemon.skill_usage.backfill_done());
        expect(await daemon.skill_usage.fold()).toBe(0);
        expect(await pdf_usage()).toMatchObject({ all: 1 });
        const context = (await (await call("GET", `${base}/context`)).json()) as ContextResponse;
        expect(context.skills_read).toEqual(["pdf-tools"]);
        const dir = encodeURIComponent(join(config_dir, "skills", "pdf-tools"));
        const detail = (await (await call("GET", `/skills/usage?dir=${dir}`)).json()) as
            SkillUsageDetailResponse;
        expect(detail.recent).toMatchObject([
            { session: session.dir, title: "Live", where: "live", agent: "ui", how: "read" },
        ]);

        await daemon.close();
        await boot();
        await until(() => daemon.skill_usage.backfill_done());
        expect(await pdf_usage()).toMatchObject({ all: 1 });
        // A second read is a second use.
        await until(() => daemon.agents.running(session.dir).includes("ui"));
        expect((await call("POST", `${base}/prompt`, { text })).status).toBe(200);
        await until(async () => (await pdf_usage())?.all === 2);
        expect(ledger_lines()).toHaveLength(2);
    });
});
