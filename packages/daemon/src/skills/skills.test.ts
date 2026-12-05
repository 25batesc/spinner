// The Skills routes through HTTP requests on real files in temporary directories: the list,
// the switch and what it writes, the remove, the sources from a local git repository, the
// review, the add, and pi's packages through the fake pi. No test reads the network.
import { execFileSync } from "node:child_process";
import {
    chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    Job, PiPackagesResponse, SkillAddResponse, SkillDetailResponse, SkillFileTextResponse,
    SkillRemoveResponse, SkillReviewResponse, SkillsChangedResponse, SkillSourcesResponse,
    SkillsResponse, SourceSkillsResponse,
} from "@spinner/protocol";
import { SKILL_ORIGIN_FILE, SKILL_SOURCES_DEFAULT } from "@spinner/protocol";
import { pi_idle_overlay } from "../agents/harness.js";
import { EventBus } from "../event-bus.js";
import { JobRunner } from "../jobs/jobs.js";
import { discover_skills } from "./discover.js";
import { read_pi_settings, splice_key, write_pi_key } from "./pi-settings.js";
import { mount_skill_routes } from "./routes.js";
import { rename_in_frontmatter, type CloneBounds } from "./sources.js";
import { temp_machine, write_settings_json, write_skill, type TempMachine } from "./testing.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let machine: TempMachine;
let app: Hono;
let jobs: JobRunner;
let revealed: string[];

function mount(bounds?: CloneBounds): void {
    app = new Hono();
    jobs = new JobRunner(new EventBus());
    revealed = [];
    mount_skill_routes(app, {
        home: machine.places.home,
        jobs,
        bus: new EventBus(),
        pi: () => FAKE_PI,
        places: machine.places,
        files: { reveal: (path) => Promise.resolve(void revealed.push(path)) },
        clone_bounds: bounds,
    });
}

beforeEach(() => {
    machine = temp_machine();
    mount();
});
afterEach(() => machine.close());

async function get<T>(path: string): Promise<T> {
    const reply = await app.request(path);
    expect(reply.status, path).toBe(200);
    return (await reply.json()) as T;
}

async function post(path: string, body: unknown = {}): Promise<{ status: number; body: unknown }> {
    const reply = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json() };
}

function error_of(reply: { body: unknown }): string {
    return (reply.body as { error: string }).error;
}

async function finished(reply: { status: number; body: unknown }): Promise<Job> {
    expect(reply.status).toBe(202);
    const id = (reply.body as { job: Job }).job.id;
    for (let tries = 0; tries < 400; tries += 1) {
        const job = jobs.get(id);
        if (job !== null && job.state !== "running") {
            return job;
        }
        await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`job ${id} did not end`);
}

/** `settings.json` of the machine's pi, parsed. */
function pi_json(): Record<string, unknown> {
    const path = join(machine.places.config_dir, "settings.json");
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** Switches the skill of that name through the route. */
function flip(
    list: SkillsResponse, name: string, on: boolean,
): Promise<{ status: number; body: unknown }> {
    return post(`/skills/installed/${skill_named(list, name).id}/switch`, { on });
}

/** The names and states of one group's skills in an answer. */
function states_of(reply: { body: unknown }, group: string): string[][] {
    return (reply.body as SkillsChangedResponse).skills.skills
        .filter((skill) => skill.group === group).map((skill) => [skill.name, skill.state]);
}

/** The text pi writes around the list of skills, typed out from pi's format. */
const FRAME = [
    "", "", "<skills>",
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load a skill's file when the task matches its description.",
    "Resolve relative paths against the skill's directory (parent of SKILL.md). "
        + "Use absolute paths in tool calls.",
    "", "<available_skills>", "</available_skills>", "</skills>",
].join("\n");

function skill_named(list: SkillsResponse, name: string): SkillsResponse["skills"][number] {
    const skill = list.skills.find((entry) => entry.name === name);
    if (skill === undefined) {
        throw new Error(`no skill ${name}`);
    }
    return skill;
}

/** The user's skills, a listed directory, `~/.agents/skills` and an npm package. */
function fill(): string {
    const { config_dir, user_home } = machine.places;
    write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Extract text from PDFs.");
    write_skill(
        join(config_dir, "skills", "release-notes"), "release-notes", "Write release notes.",
        "license: MIT\ndisable-model-invocation: true\n",
    );
    write_skill(join(config_dir, "shared", "sql-review"), "sql-review", "Review SQL changes.");
    write_skill(join(user_home, ".agents", "skills", "notes"), "notes", "Keep notes.");
    const pkg = join(config_dir, "npm", "node_modules", "@acme", "pi-tools");
    write_skill(join(pkg, "skills", "atlas-search"), "atlas-search", "Search the atlas.");
    write_skill(join(pkg, "skills", "atlas-map"), "atlas-map", "Draw the atlas.");
    mkdirSync(join(pkg, "extensions"));
    writeFileSync(join(pkg, "extensions", "tools.ts"), "export default () => {};\n");
    writeFileSync(
        join(pkg, "package.json"), JSON.stringify({ name: "@acme/pi-tools", version: "1.0.0" }),
    );
    const path = join(config_dir, "settings.json");
    // Hand-written text: a write must keep every byte outside the key it sets.
    writeFileSync(path, [
        "{",
        "    \"defaultModel\": \"atlas-large\",",
        "    \"retry\": { \"enabled\": true,  \"maxRetries\": 3.0 },",
        "    \"skills\": [\"shared\"],",
        "    \"packages\": [\"npm:@acme/pi-tools\"],",
        "    \"theme\": \"dark\"",
        "}",
        "",
    ].join("\n"));
    return path;
}

describe("the installed list", () => {
    it("shows every location with states, costs and what remove can do", async () => {
        fill();
        const list = await get<SkillsResponse>("/skills");
        expect(list.groups.map((group) => [group.kind, group.label])).toEqual([
            ["listed", "shared"], ["user", "Your skills"], ["agents", "~/.agents/skills"],
            ["package", "npm:@acme/pi-tools"],
        ]);
        expect(list.settings_error).toBeNull();
        const pdf = skill_named(list, "pdf-tools");
        expect(pdf).toMatchObject({ state: "on", removal: "move", group: "user" });
        // What pi writes for one skill, typed out here: five lines, each after a line break.
        const entry = [
            "", "  <skill>", "    <name>pdf-tools</name>",
            "    <description>Extract text from PDFs.</description>",
            `    <location>${pdf.file}</location>`, "  </skill>",
        ].join("\n");
        expect(pdf.cost).toBe(entry.length);
        expect(pdf.cost_parts).toEqual({
            name: 9, description: 23, path: pdf.file.length,
            markup: entry.length - 9 - 23 - pdf.file.length,
        });
        expect(pdf.cost_differs_in_agent).toBe(true);
        expect(skill_named(list, "notes").cost_differs_in_agent).toBe(false);
        expect(list.cost_frame).toBe(FRAME.length);
        const { home, config_dir } = machine.places;
        expect(list.agent_config).toEqual({
            pattern: join(home.sessions, "<session>", "agents", "<agent>", "pi", "idle-config"),
            extra: join(home.sessions, "s", "agents", "a", "pi", "idle-config").length - 2
                - config_dir.length,
        });
        // A skill with `disable-model-invocation` is not in the prompt and costs nothing.
        expect(skill_named(list, "release-notes")).toMatchObject({
            cost: 0, disable_model_invocation: true, cost_differs_in_agent: false,
            cost_parts: { name: 0, description: 0, path: 0, markup: 0 },
        });
        expect(skill_named(list, "sql-review")).toMatchObject({
            removal: "none", group: "listed:0",
        });
        expect(skill_named(list, "notes").removal_note).toContain("~/.agents/skills");
        expect(skill_named(list, "atlas-map").removal_note).toContain("npm:@acme/pi-tools");
    });

    it("draws the list of an empty machine and of an unreadable settings file", async () => {
        const empty = await get<SkillsResponse>("/skills");
        expect(empty.skills).toEqual([]);
        expect(empty.groups.map((group) => group.kind)).toEqual(["user"]);
        write_skill(join(machine.places.config_dir, "skills", "pdf-tools"), "pdf-tools", "Text.");
        writeFileSync(join(machine.places.config_dir, "settings.json"), "{ \"skills\": [ ");
        const list = await get<SkillsResponse>("/skills");
        expect(list.settings_error).toContain("not valid JSON");
        expect(list.skills.map((skill) => skill.state)).toEqual(["on"]);
    });

    it("says that a relative entry that leaves pi's directory reaches no agent", async () => {
        write_skill(join(machine.root, "outside", "sql-review"), "sql-review", "Review SQL.");
        write_settings_json(machine.places.config_dir, { skills: ["../outside", "../gone"] });
        const list = await get<SkillsResponse>("/skills");
        expect(list.groups[0]?.note).toContain("A Spinner agent does not");
        expect(list.groups[1]?.note).toContain("does not exist");
    });

    it("gives one skill with its body, fields, files and marked scripts", async () => {
        const { config_dir } = machine.places;
        const dir = join(config_dir, "skills", "pdf-tools");
        const fields = "license: Apache-2.0\nallowed-tools: read bash\n";
        write_skill(dir, "pdf-tools", "Extract text.", fields);
        mkdirSync(join(dir, "scripts"));
        writeFileSync(join(dir, "scripts", "extract.sh"), "#!/bin/sh\necho hi\n");
        writeFileSync(join(dir, "scripts", "run"), "#!/usr/bin/env python3\n");
        writeFileSync(join(dir, "notes.txt"), "plain");
        symlinkSync("/etc/hosts", join(dir, "outside"));
        symlinkSync("notes.txt", join(dir, "inside"));
        const list = await get<SkillsResponse>("/skills");
        const id = skill_named(list, "pdf-tools").id;
        const detail = await get<SkillDetailResponse>(`/skills/installed/${id}`);
        expect(detail.content.body).toBe("# pdf-tools\n\nSteps.");
        expect(detail.content).toMatchObject({ license: "Apache-2.0", allowed_tools: "read bash" });
        expect(detail.content.files.map((file) => [file.path, file.kind])).toEqual([
            ["SKILL.md", "file"], ["inside", "link"], ["notes.txt", "file"],
            ["outside", "link_outside"], ["scripts/extract.sh", "script"],
            ["scripts/run", "script"],
        ]);
        expect(detail.origin_differs).toBeNull();
        expect((await post(`/skills/installed/${id}/reveal`)).status).toBe(200);
        expect(revealed).toEqual([join(dir, "SKILL.md")]);
        expect((await app.request("/skills/installed/nope")).status).toBe(404);
    });
});

describe("the switch", () => {
    it("writes pi's exclusion, keeps every other byte, and backs the file up once", async () => {
        const path = fill();
        const before = readFileSync(path, "utf8");
        const list = await get<SkillsResponse>("/skills");
        const off = await flip(list, "pdf-tools", false);
        expect(off.status).toBe(200);
        const changed = off.body as SkillsChangedResponse;
        expect(skill_named(changed.skills, "pdf-tools").state).toBe("off");
        const after = readFileSync(path, "utf8");
        expect(after).toBe(before.replace(
            "[\"shared\"]",
            "[\n        \"shared\",\n        \"-skills/pdf-tools/SKILL.md\"\n    ]",
        ));
        expect(Object.keys(pi_json())).toEqual(Object.keys(JSON.parse(before) as object));
        expect(changed.backup).toBe(`${path}.spinner-backup`);
        expect(readFileSync(`${path}.spinner-backup`, "utf8")).toBe(before);

        // A listed skill outside nothing: it is inside pi's directory, so the path is relative.
        await flip(list, "sql-review", false);
        expect(pi_json()["skills"]).toEqual(
            ["shared", "-skills/pdf-tools/SKILL.md", "-shared/sql-review/SKILL.md"],
        );
        // The backup is the file before the first write, not before the second.
        expect(readFileSync(`${path}.spinner-backup`, "utf8")).toBe(before);

        for (const name of ["sql-review", "pdf-tools"]) {
            const on = await flip(list, name, true);
            expect(skill_named((on.body as SkillsChangedResponse).skills, name).state).toBe("on");
        }
        expect(pi_json()).toEqual(JSON.parse(before));
        expect(readdirSync(machine.places.config_dir).filter((name) => name.includes(".lock")))
            .toEqual([]);
    });

    it("uses the object form for a package's skill and folds it back", async () => {
        fill();
        const list = await get<SkillsResponse>("/skills");
        const off = await flip(list, "atlas-map", false);
        expect(pi_json()["packages"]).toEqual(
            [{ source: "npm:@acme/pi-tools", skills: ["-skills/atlas-map/SKILL.md"] }],
        );
        expect(states_of(off, "package:0"))
            .toEqual([["atlas-map", "off"], ["atlas-search", "on"]]);
        await flip(list, "atlas-map", true);
        expect(pi_json()["packages"]).toEqual(["npm:@acme/pi-tools"]);
    });

    it("switches one skill on in a package whose filter loads none", async () => {
        fill();
        const none = [{ source: "npm:@acme/pi-tools", skills: [], extensions: [] }];
        write_settings_json(machine.places.config_dir, { ...pi_json(), packages: none });
        const list = await get<SkillsResponse>("/skills");
        expect(skill_named(list, "atlas-map").state).toBe("off");
        const on = await flip(list, "atlas-map", true);
        expect(states_of(on, "package:0"))
            .toEqual([["atlas-map", "on"], ["atlas-search", "off"]]);
        await flip(list, "atlas-map", false);
        expect(pi_json()["packages"]).toEqual(none);
    });

    it("adds `+path` against a glob, and an absolute path outside pi's directory", async () => {
        const { config_dir, user_home } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Text.");
        write_skill(join(user_home, ".agents", "skills", "notes"), "notes", "Keep notes.");
        write_settings_json(config_dir, { skills: ["!skills/pdf-*"] });
        const list = await get<SkillsResponse>("/skills");
        expect(skill_named(list, "pdf-tools").state).toBe("off");
        await flip(list, "pdf-tools", true);
        await flip(list, "notes", false);
        expect(pi_json()["skills"]).toEqual([
            "!skills/pdf-*", "+skills/pdf-tools/SKILL.md",
            `-${join(user_home, ".agents", "skills", "notes", "SKILL.md")}`,
        ]);
        const after = await get<SkillsResponse>("/skills");
        expect(after.skills.map((skill) => [skill.name, skill.state])).toEqual(
            [["pdf-tools", "on"], ["notes", "off"]],
        );
    });

    it("creates the file when pi has none, and removes the key again", async () => {
        const { config_dir } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Text.");
        const list = await get<SkillsResponse>("/skills");
        const off = await flip(list, "pdf-tools", false);
        expect((off.body as SkillsChangedResponse).backup).toBeNull();
        expect(pi_json()).toEqual({ skills: ["-skills/pdf-tools/SKILL.md"] });
        await flip(list, "pdf-tools", true);
        expect(pi_json()).toEqual({});
    });

    it("refuses a file that does not parse and leaves it as it is", async () => {
        const { config_dir } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Text.");
        const path = join(config_dir, "settings.json");
        writeFileSync(path, "{ \"theme\": \"dark\", }");
        const list = await get<SkillsResponse>("/skills");
        const reply = await flip(list, "pdf-tools", false);
        expect(reply.status).toBe(409);
        expect(error_of(reply)).toContain("not valid JSON");
        expect(readFileSync(path, "utf8")).toBe("{ \"theme\": \"dark\", }");
        expect(existsSync(`${path}.spinner-backup`)).toBe(false);
    });

    it("does not overwrite an edit made between its read and its write", async () => {
        const path = fill();
        const read = read_pi_settings(machine.places.config_dir);
        const edited = readFileSync(path, "utf8").replace("atlas-large", "atlas-small");
        writeFileSync(path, edited);
        await expect(write_pi_key(read, "skills", ["shared", "-x"]))
            .rejects.toThrow(/changed while/);
        expect(readFileSync(path, "utf8")).toBe(edited);
        expect(existsSync(`${path}.lock`)).toBe(false);
    });

    it("writes through a settings file that is a link, and keeps the link", async () => {
        const { config_dir } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Text.");
        const real = join(machine.root, "dotfiles-settings.json");
        writeFileSync(real, "{\"theme\":\"dark\"}");
        symlinkSync(real, join(config_dir, "settings.json"));
        const list = await get<SkillsResponse>("/skills");
        await flip(list, "pdf-tools", false);
        expect(lstatSync(join(config_dir, "settings.json")).isSymbolicLink()).toBe(true);
        expect(readFileSync(real, "utf8")).toBe(
            "{\"theme\":\"dark\", \"skills\": [\"-skills/pdf-tools/SKILL.md\"]}",
        );
    });

    it("splices one key and leaves the text around it", () => {
        const text = "{\n\t\"a\": 1.0,\n\t\"skills\": [\"x\"],\n\t\"z\": \"\\u00e9}\"\n}\n";
        expect(splice_key(text, "skills", ["y"])).toBe(
            "{\n\t\"a\": 1.0,\n\t\"skills\": [\n\t\t\"y\"\n\t],\n\t\"z\": \"\\u00e9}\"\n}\n",
        );
        expect(splice_key(text, "skills", undefined)).toBe(
            "{\n\t\"a\": 1.0,\n\t\"z\": \"\\u00e9}\"\n}\n",
        );
        expect(splice_key(text, "packages", ["p"])).toBe(
            text.replace("\"\\u00e9}\"", "\"\\u00e9}\",\n\t\"packages\": [\n\t\t\"p\"\n\t]"),
        );
        expect(splice_key("{}", "skills", ["y"])).toBe("{\n  \"skills\": [\n    \"y\"\n  ]\n}");
        expect(splice_key("{\"skills\": [\"y\"], \"b\": 2}", "skills", undefined))
            .toBe("{\"b\": 2}");
    });

    it("reaches an agent that starts afterwards: its config copy holds the rule", async () => {
        fill();
        const list = await get<SkillsResponse>("/skills");
        await flip(list, "pdf-tools", false);
        const saved = process.env["PI_CODING_AGENT_DIR"];
        process.env["PI_CODING_AGENT_DIR"] = machine.places.config_dir;
        try {
            // What `pi_spawn_plan` gives each new agent as its `PI_CODING_AGENT_DIR`.
            const overlay = pi_idle_overlay(join(machine.root, "agent-pi"));
            const settings = JSON.parse(readFileSync(join(overlay, "settings.json"), "utf8")) as {
                skills: string[];
            };
            expect(settings.skills).toContain("-skills/pdf-tools/SKILL.md");
            const seen = discover_skills({ ...machine.places, config_dir: overlay }).response;
            expect(skill_named(seen, "pdf-tools").state).toBe("off");
            expect(skill_named(seen, "sql-review").state).toBe("on");
            expect(skill_named(seen, "atlas-map").state).toBe("on");
        } finally {
            process.env["PI_CODING_AGENT_DIR"] = saved;
        }
    });
});

describe("the remove", () => {
    it("moves the user's skill into Spinner's home and deletes nothing", async () => {
        fill();
        const list = await get<SkillsResponse>("/skills");
        const reply = await post(`/skills/installed/${skill_named(list, "pdf-tools").id}/remove`);
        expect(reply.status).toBe(200);
        const removed = reply.body as SkillRemoveResponse;
        expect(removed.moved_to).toMatch(/removed-skills\/pdf-tools-\d{8}T\d{6}Z$/);
        expect(readFileSync(join(removed.moved_to, "SKILL.md"), "utf8")).toContain("pdf-tools");
        expect(existsSync(join(machine.places.config_dir, "skills", "pdf-tools"))).toBe(false);
        expect(removed.skills.skills.map((skill) => skill.name)).not.toContain("pdf-tools");
    });

    it("refuses a skill of a package, of a listed directory and of ~/.agents", async () => {
        fill();
        const list = await get<SkillsResponse>("/skills");
        for (const name of ["atlas-map", "sql-review", "notes"]) {
            const skill = skill_named(list, name);
            const reply = await post(`/skills/installed/${skill.id}/remove`);
            expect(reply.status, name).toBe(409);
            expect(error_of(reply)).toContain("Switch it off");
            expect(existsSync(skill.file), name).toBe(true);
        }
    });

    it("moves a linked skill as a link and leaves what it points to", async () => {
        const { config_dir } = machine.places;
        const real = join(machine.root, "code", "sql-review");
        write_skill(real, "sql-review", "Review SQL.");
        symlinkSync(real, join(config_dir, "skills", "sql-review"));
        const list = await get<SkillsResponse>("/skills");
        const skill = skill_named(list, "sql-review");
        expect(skill).toMatchObject({ removal: "link", link_target: real });
        const reply = await post(`/skills/installed/${skill.id}/remove`);
        const removed = reply.body as SkillRemoveResponse;
        expect(lstatSync(removed.moved_to).isSymbolicLink()).toBe(true);
        expect(existsSync(join(real, "SKILL.md"))).toBe(true);
        expect(removed.skills.skills).toEqual([]);
    });
});

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
            ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
            GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
            GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
        },
    }).trim();
}

/** A bare repository that stands in for an online source, and the work tree that fills it. */
function source_repo(fill_tree: (tree: string) => void): { url: string; tree: string } {
    const tree = join(machine.root, "source-tree");
    const bare = join(machine.root, "source.git");
    mkdirSync(tree, { recursive: true });
    git(tree, "init", "-q", "-b", "main");
    fill_tree(tree);
    git(tree, "add", "-A");
    git(tree, "commit", "-q", "-m", "skills");
    git(machine.root, "clone", "-q", "--bare", tree, bare);
    return { url: bare, tree };
}

function push(tree: string): void {
    git(tree, "add", "-A");
    git(tree, "commit", "-q", "-m", "more");
    git(tree, "push", "-q", join(machine.root, "source.git"), "main");
}

async function add_source(url: string): Promise<string> {
    const reply = await post("/skills/sources", { url });
    expect(reply.status).toBe(200);
    const source = (reply.body as SkillSourcesResponse).sources.find((entry) => entry.url === url);
    return source?.id ?? "";
}

describe("the sources", { timeout: 60_000 }, () => {
    it("starts with the two collections, adds one, refuses a bad URL, removes one", async () => {
        const first = await get<SkillSourcesResponse>("/skills/sources");
        expect(first.sources.map((source) => source.url)).toEqual([...SKILL_SOURCES_DEFAULT]);
        expect(first.sources.map((source) => source.label)).toEqual(
            ["anthropics/skills", "badlogic/pi-skills"],
        );
        expect(first.sources.every((source) => source.cache === null)).toBe(true);
        const added = await post("/skills/sources", { url: "acme/webshop-skills" });
        expect((added.body as SkillSourcesResponse).sources.at(-1)).toMatchObject({
            url: "https://github.com/acme/webshop-skills", label: "acme/webshop-skills",
        });
        expect((await post("/skills/sources", { url: "acme/webshop-skills" })).status).toBe(409);
        for (const url of ["--upload-pack=x", "ext::sh -c x", "http://example.invalid/r", ""]) {
            expect((await post("/skills/sources", { url })).status, url).toBe(400);
        }
        const id = (added.body as SkillSourcesResponse).sources.at(-1)?.id ?? "";
        const reply = await app.request(`/skills/sources/${id}`, { method: "DELETE" });
        expect(((await reply.json()) as SkillSourcesResponse).sources).toHaveLength(2);
        expect(readFileSync(join(machine.places.home.root, "settings.yaml"), "utf8"))
            .toContain("skill_sources");
    });

    it("reads a repository, marks its skills, shows one for review and adds it", async () => {
        const { config_dir } = machine.places;
        write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "An older text.");
        const { url, tree } = source_repo((dir) => {
            write_skill(join(dir, "skills", "pdf-tools"), "pdf-tools", "Extract text from PDFs.");
            write_skill(join(dir, "skills", "csv-clean"), "csv-clean", "Clean CSV files.");
            mkdirSync(join(dir, "skills", "csv-clean", "scripts"));
            writeFileSync(join(dir, "skills", "csv-clean", "scripts", "clean.py"), "print('x')\n");
            writeFileSync(join(dir, "skills", "csv-clean", "run.sh"), "#!/bin/sh\n");
            chmodSync(join(dir, "skills", "csv-clean", "run.sh"), 0o755);
            write_skill(join(dir, "skills", "leaky"), "leaky", "Has a link that leaves.");
            symlinkSync("../../../outside.txt", join(dir, "skills", "leaky", "secrets"));
            writeFileSync(join(dir, "README.md"), "# skills\n");
        });
        const id = await add_source(url);
        expect((await app.request(`/skills/sources/${id}/skills`)).status).toBe(409);
        const job = await finished(await post(`/skills/sources/${id}/refresh`));
        expect(job.state).toBe("ok");
        expect(job.log.join("\n")).toMatch(/Cloning .*\nRead 3 skills at commit [0-9a-f]{7}/);
        const listing = await get<SourceSkillsResponse>(`/skills/sources/${id}/skills`);
        expect(listing.source.cache).toMatchObject({ skills: 3 });
        expect(listing.skills.map((skill) => [skill.path, skill.status])).toEqual([
            ["skills/csv-clean", "new"], ["skills/leaky", "new"], ["skills/pdf-tools", "different"],
        ]);
        expect(existsSync(join(machine.places.home.root, "skill-sources", id, "repo", ".git")))
            .toBe(false);

        const review = await get<SkillReviewResponse>(
            `/skills/sources/${id}/review?path=${encodeURIComponent("skills/csv-clean")}`,
        );
        expect(review.text).toContain("name: csv-clean");
        expect(review.content.files.map((file) => [file.path, file.kind])).toEqual([
            ["SKILL.md", "file"], ["run.sh", "script"], ["scripts/clean.py", "script"],
        ]);
        expect(review.blockers).toEqual([]);
        expect(review.target).toBe(join(config_dir, "skills", "csv-clean"));

        const add = { path: "skills/csv-clean", commit: review.commit };
        const unread = await post(`/skills/sources/${id}/add`, { ...add, read: false });
        expect(unread.status).toBe(400);
        expect(existsSync(review.target)).toBe(false);
        const added = await post(`/skills/sources/${id}/add`, { ...add, read: true });
        expect(added.status).toBe(200);
        const skill = skill_named((added.body as SkillsChangedResponse).skills, "csv-clean");
        expect(skill).toMatchObject({ state: "on", removal: "move" });
        expect(skill.origin).toMatchObject({
            source: url, path: "skills/csv-clean", commit: review.commit, name: "csv-clean",
        });
        expect(skill.origin?.tree).toMatch(/^[0-9a-f]{64}$/);
        expect(skill.update).toBeNull();
        expect(JSON.parse(readFileSync(join(review.target, SKILL_ORIGIN_FILE), "utf8")))
            .toMatchObject({ commit: review.commit });
        expect(lstatSync(join(review.target, "run.sh")).mode & 0o111).not.toBe(0);
        expect(readdirSync(join(config_dir, "skills")).sort()).toEqual(["csv-clean", "pdf-tools"]);
        const again = await get<SourceSkillsResponse>(`/skills/sources/${id}/skills`);
        expect(again.skills.find((entry) => entry.name === "csv-clean")?.status).toBe("installed");
        const detail = await get<SkillDetailResponse>(`/skills/installed/${skill.id}`);
        expect(detail.origin_differs).toBe(false);

        // A second add of the same skill conflicts; a link that leaves the skill is refused.
        const twice = await post(`/skills/sources/${id}/add`, { ...add, read: true });
        expect(twice.status).toBe(409);
        expect(error_of(twice)).toBe(
            `It conflicts. A skill named csv-clean is in your skills already (${review.target}).`,
        );
        const leaky = await get<SkillReviewResponse>(
            `/skills/sources/${id}/review?path=skills%2Fleaky`,
        );
        expect(leaky.content.files.find((file) => file.path === "secrets")?.kind)
            .toBe("link_outside");
        expect(leaky.blockers.join(" ")).toContain("a link that leaves the skill");
        const refused = await post(
            `/skills/sources/${id}/add`, { path: "skills/leaky", commit: leaky.commit, read: true },
        );
        expect(refused.status).toBe(409);
        expect(existsSync(join(config_dir, "skills", "leaky"))).toBe(false);
        expect((await app.request(`/skills/sources/${id}/review?path=..%2F..`)).status).toBe(404);

        // The source moves on: the installed copy is now different, and a stale review is refused.
        write_skill(join(tree, "skills", "csv-clean"), "csv-clean", "Clean CSV files, v2.");
        push(tree);
        expect((await finished(await post(`/skills/sources/${id}/refresh`))).state).toBe("ok");
        const moved = await get<SourceSkillsResponse>(`/skills/sources/${id}/skills`);
        expect(moved.skills.find((entry) => entry.name === "csv-clean")?.status).toBe("different");
        const after = await get<SkillDetailResponse>(`/skills/installed/${skill.id}`);
        expect(after.origin_differs).toBe(true);
        expect(after.skill.update).toMatchObject({ source: id, label: url });
        const stale = await post(
            `/skills/sources/${id}/add`, { path: "skills/leaky", commit: leaky.commit, read: true },
        );
        expect(error_of(stale)).toContain("refreshed after you read");
    });

    it("says why a source did not load, and reads a repository without skills", async () => {
        const missing = await add_source(join(machine.root, "no-such-repo.git"));
        const failed = await finished(await post(`/skills/sources/${missing}/refresh`));
        expect(failed.state).toBe("failed");
        expect(failed.error).toContain("git could not clone");
        const { url } = source_repo((dir) => writeFileSync(join(dir, "README.md"), "# none\n"));
        const id = await add_source(url);
        const job = await finished(await post(`/skills/sources/${id}/refresh`));
        expect(job.log.join("\n")).toContain("has no directory with a SKILL.md");
        const listing = await get<SourceSkillsResponse>(`/skills/sources/${id}/skills`);
        expect(listing.skills).toEqual([]);
    });

    it("stops a clone at the size bound and at the time bound", async () => {
        const { url } = source_repo((dir) => {
            write_skill(join(dir, "big"), "big", "Big.");
            const noise = Buffer.alloc(400_000);
            for (let at = 0; at < noise.length; at += 1) {
                noise[at] = (at * 7919) % 251;
            }
            writeFileSync(join(dir, "big", "blob.bin"), noise);
        });
        mount({ bytes_max: 100_000, ms_max: 30_000 });
        const id = await add_source(url);
        const large = await finished(await post(`/skills/sources/${id}/refresh`));
        expect(large.error).toContain("larger than 1 MiB");
        mount({ bytes_max: 100_000_000, ms_max: 1 });
        const late = await finished(await post(`/skills/sources/${id}/refresh`));
        expect(late.error).toContain("did not end within");
        const root = join(machine.places.home.root, "skill-sources", id);
        expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
    });
});

describe("pi's packages", { timeout: 60_000 }, () => {
    it("lists a package with what it carries", async () => {
        fill();
        const { packages, gallery } = await get<PiPackagesResponse>("/skills/packages");
        expect(gallery).toBe("https://pi.dev/packages");
        expect(packages).toEqual([{
            source: "npm:@acme/pi-tools", kind: "npm", filtered: false,
            path: join(machine.places.config_dir, "npm", "node_modules", "@acme", "pi-tools"),
            skills: ["skills/atlas-map/SKILL.md", "skills/atlas-search/SKILL.md"],
            extensions: ["extensions/tools.ts"], prompts: [], themes: [],
        }]);
    });

    it("installs and removes through pi, as jobs, after he said he knows", async () => {
        fill();
        const blind = await post("/skills/packages/install", { source: "npm:webshop-kit" });
        expect(blind.status).toBe(400);
        expect(error_of(blind)).toContain("code that runs inside pi");
        const option = await post("/skills/packages/install", { source: "-x", understood: true });
        expect(option.status).toBe(400);
        const job = await finished(
            await post("/skills/packages/install", { source: "npm:webshop-kit", understood: true }),
        );
        expect(job.state).toBe("ok");
        expect(job.log).toContain("Installed npm:webshop-kit");
        const listed = await get<PiPackagesResponse>("/skills/packages");
        expect(listed.packages.at(-1)).toMatchObject({
            source: "npm:webshop-kit", skills: ["skills/package-notes/SKILL.md"],
            extensions: ["extensions/index.ts"],
        });
        expect((await get<SkillsResponse>("/skills")).skills.map((skill) => skill.name))
            .toContain("package-notes");
        const failed = await finished(
            await post("/skills/packages/install", { source: "npm:will-fail", understood: true }),
        );
        expect(failed.error).toContain("npm error 404");
        const unknown = await post("/skills/packages/remove", { source: "npm:not-there" });
        expect(unknown.status).toBe(404);
        const removed = await finished(
            await post("/skills/packages/remove", { source: "npm:webshop-kit" }),
        );
        expect(removed.state).toBe("ok");
        expect((await get<PiPackagesResponse>("/skills/packages")).packages).toHaveLength(1);
    });
});

describe("a file's text", { timeout: 60_000 }, () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

    function fill_files(dir: string): void {
        write_skill(dir, "pdf-tools", "Extract text.");
        mkdirSync(join(dir, "scripts"));
        writeFileSync(join(dir, "scripts", "extract.sh"), "#!/bin/sh\npdftotext \"$1\" -\n");
        writeFileSync(join(dir, "logo.png"), PNG);
        // 300 KiB of two-byte characters: the cut at 256 KiB may fall inside one.
        writeFileSync(join(dir, "long.txt"), `a${"é".repeat(150 * 1024)}`);
        symlinkSync("/etc/hosts", join(dir, "outside"));
        symlinkSync("scripts", join(dir, "linked-dir"));
    }

    async function file(base: string, path: string): Promise<{ status: number; body: unknown }> {
        const reply = await app.request(`${base}path=${encodeURIComponent(path)}`);
        return { status: reply.status, body: await reply.json() };
    }

    async function check(base: string): Promise<void> {
        const script = await file(base, "scripts/extract.sh");
        expect(script.body).toEqual({
            path: "scripts/extract.sh", kind: "script", bytes: 27,
            text: "#!/bin/sh\npdftotext \"$1\" -\n", truncated: false, note: null,
        });
        const image = (await file(base, "logo.png")).body as SkillFileTextResponse;
        expect(image).toMatchObject({ text: null, truncated: false });
        expect(image.note).toBe(
            "logo.png is not text: 12 B, a PNG image. The page does not show it.",
        );
        const long = (await file(base, "long.txt")).body as SkillFileTextResponse;
        expect(long.truncated).toBe(true);
        expect(Buffer.byteLength(long.text ?? "")).toBe(256 * 1024 - 1);
        expect(long.text?.endsWith("é")).toBe(true);
        expect(long.note).toContain("long.txt has 300.0 KB. The page shows its first 256.0 KB");
        const link = await file(base, "outside");
        expect(link.status).toBe(400);
        expect(error_of(link)).toContain("The page does not follow a link");
        // A path through a linked directory, a path that climbs out, and no path: no file.
        for (const path of ["linked-dir/extract.sh", "../pdf-tools/SKILL.md", "/etc/hosts", ""]) {
            expect((await file(base, path)).status, path).toBe(404);
        }
    }

    it("shows a file of an installed skill, and refuses a link and a path outside", async () => {
        fill_files(join(machine.places.config_dir, "skills", "pdf-tools"));
        const list = await get<SkillsResponse>("/skills");
        await check(`/skills/installed/${skill_named(list, "pdf-tools").id}/file?`);
        expect((await app.request("/skills/installed/nope/file?path=SKILL.md")).status).toBe(404);
    });

    it("shows a file of a source's skill before it is added", async () => {
        const { url } = source_repo((dir) => fill_files(join(dir, "skills", "pdf-tools")));
        const id = await add_source(url);
        expect((await finished(await post(`/skills/sources/${id}/refresh`))).state).toBe("ok");
        await check(`/skills/sources/${id}/file?skill=${encodeURIComponent("skills/pdf-tools")}&`);
        const other = await app.request(`/skills/sources/${id}/file?skill=..&path=SKILL.md`);
        expect(other.status).toBe(404);
    });
});

describe("an add that conflicts", { timeout: 60_000 }, () => {
    /** A `SKILL.md` with a quoted name, a comment and Windows line ends, as bytes. */
    const ODD = Buffer.from(
        "---\r\n# kept\r\nname:  \"pdf-tools\"\r\ndescription: Extract text, v2. Caf\u00e9.\r\n"
        + "---\r\n\r\n# pdf-tools\r\n\r\nname: not this line\r\n",
    );

    /** Every kind of place on the machine, and a source with a skill of each name. */
    async function conflicted(): Promise<{ id: string; tree: string }> {
        const { config_dir } = machine.places;
        fill();
        write_skill(join(config_dir, "skills", "other-dir"), "csv-clean", "An older csv-clean.");
        mkdirSync(join(config_dir, "skills", "shell-lint", "nested"), { recursive: true });
        const { url, tree } = source_repo((dir) => {
            mkdirSync(join(dir, "skills", "pdf-tools", "scripts"), { recursive: true });
            writeFileSync(join(dir, "skills", "pdf-tools", "SKILL.md"), ODD);
            writeFileSync(join(dir, "skills", "pdf-tools", "scripts", "ocr.sh"), "#!/bin/sh\n");
            for (const name of ["csv-clean", "sql-review", "notes", "atlas-map", "shell-lint"]) {
                write_skill(join(dir, "skills", name), name, `The source's ${name}.`);
            }
            write_skill(join(dir, "skills", "invoice-reader"), "invoice-reader", "Read invoices.");
        });
        const id = await add_source(url);
        expect((await finished(await post(`/skills/sources/${id}/refresh`))).state).toBe("ok");
        return { id, tree };
    }

    function review(id: string, name: string): Promise<SkillReviewResponse> {
        return get<SkillReviewResponse>(
            `/skills/sources/${id}/review?path=${encodeURIComponent(`skills/${name}`)}`,
        );
    }

    async function add(
        id: string, name: string, more: Record<string, unknown> = {},
    ): Promise<{ status: number; body: unknown }> {
        const { commit } = await review(id, name);
        return post(
            `/skills/sources/${id}/add`, { path: `skills/${name}`, commit, read: true, ...more },
        );
    }

    it("finds each kind of conflict and says which skill pi would keep", async () => {
        const { id } = await conflicted();
        const { config_dir, user_home } = machine.places;
        const of = async (name: string): Promise<unknown[]> =>
            (await review(id, name)).conflicts.map(
                ({ effect, replaceable, place, reason }) => [effect, replaceable, place, reason],
            );
        const mine = join(config_dir, "skills");
        expect(await of("invoice-reader")).toEqual([]);
        expect(await of("pdf-tools")).toEqual([[
            "replace", true, "user",
            `A skill named pdf-tools is in your skills already (${join(mine, "pdf-tools")}).`,
        ]]);
        expect(await of("csv-clean")).toEqual([[
            "replace", true, "user",
            "A skill named csv-clean is in your skills already, in another directory "
            + `(${join(mine, "other-dir")}). pi keeps one skill of a name.`,
        ]]);
        expect(await of("shell-lint")).toEqual([[
            "replace", false, "user",
            `${join(mine, "shell-lint")} exists already and is not a skill of the list.`,
        ]]);
        expect(await of("sql-review")).toEqual([[
            "shadowed", false, "listed",
            `A skill named sql-review is in shared (${join(config_dir, "shared", "sql-review")}), `
            + "a directory that pi's settings list. pi reads that directory before your "
            + "skills, so pi would keep that one and the added skill would not load.",
        ]]);
        expect(await of("notes")).toEqual([[
            "shadows", false, "agents",
            "A skill named notes is in ~/.agents/skills "
            + `(${join(user_home, ".agents", "skills", "notes")}). pi reads your skills before `
            + "it, so pi would keep the added skill and that one would not load.",
        ]]);
        const package_reason = (await review(id, "atlas-map")).conflicts[0]?.reason ?? "";
        expect(package_reason).toContain("is in the package npm:@acme/pi-tools (");
        expect(package_reason).toContain("pi would keep the added skill");

        // An add as it is, and an override of a skill that is not his, are refused.
        for (const name of ["pdf-tools", "csv-clean", "shell-lint", "sql-review", "atlas-map"]) {
            const plain = await add(id, name);
            expect(plain.status, name).toBe(409);
            expect(error_of(plain), name).toContain("It conflicts. ");
        }
        const list = await get<SkillsResponse>("/skills");
        const theirs = skill_named(list, "atlas-map");
        const forced = await add(id, "atlas-map", { replace: [theirs.id] });
        expect(forced.status).toBe(409);
        expect(error_of(forced)).toContain("is not in your skills directory");
        expect(existsSync(theirs.file)).toBe(true);
        const stranger = await add(id, "invoice-reader", { replace: [theirs.id] });
        expect(error_of(stranger)).toContain("not in the way of this one");

        // The other one switched off: the conflict is gone and the add goes through.
        await flip(list, "atlas-map", false);
        expect((await review(id, "atlas-map")).conflicts).toEqual([]);
        const added = await add(id, "atlas-map");
        expect(added.status).toBe(200);
        const states = (added.body as SkillAddResponse).skills.skills
            .filter((skill) => skill.name === "atlas-map")
            .map((skill) => [skill.group, skill.state]);
        expect(states).toEqual([["user", "on"], ["package:0", "off"]]);
    });

    it("overrides: the installed one moves to removed-skills, then the new one is in", async () => {
        const { id } = await conflicted();
        const { config_dir, home } = machine.places;
        const list = await get<SkillsResponse>("/skills");
        const old = skill_named(list, "pdf-tools");
        const old_text = readFileSync(old.file, "utf8");
        const done = await add(id, "pdf-tools", { replace: [old.id] });
        expect(done.status).toBe(200);
        const answer = done.body as SkillAddResponse;
        expect(answer.added).toBe(join(config_dir, "skills", "pdf-tools"));
        expect(answer.replaced).toHaveLength(1);
        expect(answer.replaced[0]).toMatch(/removed-skills\/pdf-tools-\d{8}T\d{6}Z$/);
        expect(readFileSync(join(answer.replaced[0] ?? "", "SKILL.md"), "utf8")).toBe(old_text);
        expect(readdirSync(join(home.root, "removed-skills"))).toHaveLength(1);
        expect(readFileSync(join(answer.added, "SKILL.md"))).toEqual(ODD);
        expect(existsSync(join(answer.added, "scripts", "ocr.sh"))).toBe(true);
        const now = skill_named(answer.skills, "pdf-tools");
        expect(now).toMatchObject({ state: "on", description: "Extract text, v2. Café." });
        expect(now.origin).toMatchObject({ path: "skills/pdf-tools", name: "pdf-tools" });

        // A skill of the same name in another directory is replaced the same way.
        const other = skill_named(answer.skills, "csv-clean");
        const again = await add(id, "csv-clean", { replace: [other.id] });
        const second = again.body as SkillAddResponse;
        expect(second.replaced[0]).toMatch(/removed-skills\/other-dir-/);
        expect(existsSync(join(config_dir, "skills", "other-dir"))).toBe(false);
        expect(skill_named(second.skills, "csv-clean").path)
            .toBe(join(config_dir, "skills", "csv-clean"));
    });

    it("renames to add: only the name line of the copy changes, and both are on", async () => {
        const { id } = await conflicted();
        const { config_dir } = machine.places;
        const done = await add(id, "pdf-tools", { name: "pdf-tools-2" });
        expect(done.status).toBe(200);
        const answer = done.body as SkillAddResponse;
        expect(answer.added).toBe(join(config_dir, "skills", "pdf-tools-2"));
        expect(answer.replaced).toEqual([]);
        const copy = readFileSync(join(answer.added, "SKILL.md"));
        const wanted = Buffer.from(
            ODD.toString("latin1").replace("name:  \"pdf-tools\"", "name:  pdf-tools-2"), "latin1",
        );
        expect(copy.equals(wanted)).toBe(true);
        expect(copy.length).toBe(ODD.length);
        const both = answer.skills.skills
            .filter((skill) => skill.name.startsWith("pdf-tools"))
            .map((skill) => [skill.name, skill.state, skill.origin?.name ?? null]);
        expect(both).toEqual([["pdf-tools", "on", null], ["pdf-tools-2", "on", "pdf-tools"]]);
        // The copy is known as this source's skill, and it differs in nothing.
        const again = await review(id, "pdf-tools");
        expect(again.copies).toEqual([{
            id: skill_named(answer.skills, "pdf-tools-2").id, name: "pdf-tools-2",
            path: answer.added, commit: again.commit,
            diff: { added: [], removed: [], changed: [] },
        }]);

        const refusals: [string, number, string][] = [
            ["Bad_Name", 400, "lowercase letters, digits and hyphens"],
            ["-lead", 400, "must not start or end with a hyphen"],
            ["a--b", 400, "two hyphens in a row"],
            ["x".repeat(65), 400, "the limit is 64"],
            ["", 400, "The name is empty"],
            ["pdf-tools-2", 409, "The name pdf-tools-2 is taken. A skill named pdf-tools-2"],
            ["sql-review", 409, "is taken. A skill named sql-review is in shared"],
            ["other-dir", 409, "is taken. Your skills already have the directory"],
            ["shell-lint", 409, "The name shell-lint is taken."],
        ];
        for (const [name, status, reason] of refusals) {
            const refused = await add(id, "pdf-tools", { name });
            expect(refused.status, name).toBe(status);
            expect(error_of(refused), name).toContain(reason);
        }
    });

    it("changes the name in a frontmatter and nothing else, or refuses", () => {
        const renamed = (text: string): string =>
            rename_in_frontmatter(Buffer.from(text), "new-name").toString();
        expect(renamed("---\nname: old\ndescription: D\n---\nname: old\n"))
            .toBe("---\nname: new-name\ndescription: D\n---\nname: old\n");
        expect(renamed("\uFEFF---\ndescription: D\nname : 'old' # why\n---\n"))
            .toBe("\uFEFF---\ndescription: D\nname : new-name\n---\n");
        // Without a name pi takes the directory's, so the file stays as it is.
        expect(renamed("---\ndescription: D\nmetadata:\n  name: inner\n---\n"))
            .toBe("---\ndescription: D\nmetadata:\n  name: inner\n---\n");
        expect(() => renamed("---\nname: >\n  old\ndescription: D\n---\n"))
            .toThrow(/could not change the name/);
    });

    it("updates a skill whose source moved on, and keeps the name of a renamed copy", async () => {
        const { id, tree } = await conflicted();
        const { config_dir, home } = machine.places;
        const first = (await add(id, "invoice-reader")).body as SkillAddResponse;
        const second = (
            await add(id, "invoice-reader", { name: "invoice-reader-eu" })
        ).body as SkillAddResponse;
        expect(second.skills.skills.filter((skill) => skill.update !== null)).toEqual([]);
        const before = await get<SourceSkillsResponse>(`/skills/sources/${id}/skills`);
        expect(before.skills.find((skill) => skill.name === "invoice-reader")?.status)
            .toBe("installed");

        write_skill(join(tree, "skills", "invoice-reader"), "invoice-reader", "Read invoices, v2.");
        writeFileSync(join(tree, "skills", "invoice-reader", "fields.md"), "# Fields\n");
        push(tree);
        expect((await finished(await post(`/skills/sources/${id}/refresh`))).state).toBe("ok");
        const list = await get<SkillsResponse>("/skills");
        const newer = list.skills.filter((skill) => skill.update !== null);
        expect(newer.map((skill) => skill.name)).toEqual(["invoice-reader", "invoice-reader-eu"]);
        const shown = await review(id, "invoice-reader");
        const { label } = shown.source;
        expect(newer[0]?.update).toEqual({ source: id, label, commit: shown.commit });
        const differs = { added: ["fields.md"], removed: [], changed: ["SKILL.md"] };
        expect(shown.copies.map((copy) => [copy.name, copy.commit === shown.commit, copy.diff]))
            .toEqual([["invoice-reader", false, differs], ["invoice-reader-eu", false, differs]]);

        const plain = skill_named(list, "invoice-reader");
        const updated = (
            await add(id, "invoice-reader", { replace: [plain.id] })
        ).body as SkillAddResponse;
        expect(updated.added).toBe(first.added);
        expect(updated.replaced[0]).toMatch(/removed-skills\/invoice-reader-\d{8}T/);
        expect(skill_named(updated.skills, "invoice-reader")).toMatchObject({
            description: "Read invoices, v2.", update: null,
        });
        const renamed = skill_named(list, "invoice-reader-eu");
        const kept = (
            await add(id, "invoice-reader", { replace: [renamed.id], name: renamed.name })
        ).body as SkillAddResponse;
        expect(kept.added).toBe(join(config_dir, "skills", "invoice-reader-eu"));
        expect(skill_named(kept.skills, "invoice-reader-eu")).toMatchObject({
            description: "Read invoices, v2.", update: null, state: "on",
        });
        expect(existsSync(join(kept.added, "fields.md"))).toBe(true);
        expect(readdirSync(join(home.root, "removed-skills"))).toHaveLength(2);
        const after = await review(id, "invoice-reader");
        expect(after.copies.map((copy) => copy.diff)).toEqual([
            { added: [], removed: [], changed: [] }, { added: [], removed: [], changed: [] },
        ]);
    });
});
