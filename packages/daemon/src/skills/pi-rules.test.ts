// pi's rules, as cases derived from pi's source (each `describe` names the function), and
// one comparison with the real pi on a temporary config directory, without a model call.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discover_skills } from "./discover.js";
import {
    collect_skill_entries, is_enabled, name_notes, package_skill_files, package_source,
    parse_frontmatter, read_skill_file, skill_prompt_cost, skill_prompt_entry,
    SKILLS_PROMPT_FRAME_CHARS, skills_prompt_text,
} from "./pi-rules.js";
import { temp_machine, write_settings_json, write_skill, type TempMachine } from "./testing.js";

let machine: TempMachine;
beforeEach(() => {
    machine = temp_machine();
});
afterEach(() => machine.close());

describe("parseFrontmatter and loadSkillFromFile", () => {
    it("reads the YAML between the first two `---` lines and trims the body", () => {
        const parsed = parse_frontmatter("---\r\nname: a\r\ndescription: B c\r\n---\r\n\r\nBody\n");
        expect(parsed.fields).toEqual({ name: "a", description: "B c" });
        expect(parsed.body).toBe("Body");
        expect(parse_frontmatter("# no frontmatter").fields).toEqual({});
    });

    it("does not load a file without a description or with YAML that does not parse", () => {
        const dir = join(machine.root, "bad");
        mkdirSync(dir);
        writeFileSync(join(dir, "SKILL.md"), "---\nname: bad\n---\nbody\n");
        expect(read_skill_file(join(dir, "SKILL.md"))?.problem).toContain("no description");
        writeFileSync(join(dir, "SKILL.md"), "---\nname: [unclosed\n---\nbody\n");
        expect(read_skill_file(join(dir, "SKILL.md"))?.problem).toContain("not valid YAML");
        // A loose Markdown file without a description is not a skill and is passed by.
        writeFileSync(join(dir, "notes.md"), "# notes\n");
        expect(read_skill_file(join(dir, "notes.md"))).toBeNull();
    });

    it("takes the directory's name when the frontmatter has none, and notes the rules", () => {
        const file = write_skill(join(machine.root, "Release_Notes"), "", "Write notes.");
        const read = read_skill_file(file);
        expect(read?.name).toBe("Release_Notes");
        expect(read?.problem).toBeNull();
        expect(read?.notes.join(" ")).toContain("lowercase");
        expect(name_notes("a--b-")).toHaveLength(2);
        expect(name_notes("x".repeat(65))[0]).toContain("65");
        const long = write_skill(join(machine.root, "long"), "long", "d".repeat(1025));
        expect(read_skill_file(long)?.notes.join(" ")).toContain("1025");
        const other = write_skill(join(machine.root, "dir-name"), "other-name", "Text.");
        expect(read_skill_file(other)?.notes.join(" ")).toContain("not the directory's name");
    });
});

describe("collectSkillEntries", () => {
    it("stops at a SKILL.md, skips dot entries and node_modules, follows links", () => {
        const root = join(machine.root, "walk");
        write_skill(join(root, "a"), "a", "A.");
        write_skill(join(root, "a", "nested"), "nested", "Never found: a is a skill.");
        write_skill(join(root, "group", "b"), "b", "B.");
        write_skill(join(root, ".hidden"), "hidden", "Skipped.");
        write_skill(join(root, "node_modules", "dep"), "dep", "Skipped.");
        write_skill(join(machine.root, "elsewhere", "c"), "c", "C.");
        symlinkSync(join(machine.root, "elsewhere", "c"), join(root, "linked"));
        symlinkSync(join(machine.root, "missing"), join(root, "broken"));
        writeFileSync(join(root, "loose.md"), "---\ndescription: Loose.\n---\n");
        writeFileSync(join(root, "group", "deep.md"), "---\ndescription: Deep.\n---\n");
        const names = (mode: "pi" | "agents"): string[] =>
            collect_skill_entries(root, mode).files
                .map((file) => file.slice(root.length + 1)).sort();
        expect(names("pi")).toEqual(
            ["a/SKILL.md", "group/b/SKILL.md", "linked/SKILL.md", "loose.md"],
        );
        // An `.agents` location takes loose Markdown below its root, not at it.
        expect(names("agents")).toEqual(
            ["a/SKILL.md", "group/b/SKILL.md", "group/deep.md", "linked/SKILL.md"],
        );
        writeFileSync(join(root, ".gitignore"), "a\n");
        expect(collect_skill_entries(root, "pi").ignore_files).toBe(true);
    });
});

describe("isEnabledByOverrides and applyPatterns", () => {
    const base = "/cfg";
    const file = "/cfg/skills/pdf-tools/SKILL.md";
    const on = (patterns: string[], includes = false): boolean =>
        is_enabled(file, patterns, base, "/home/op", includes);

    it("excludes by an exact path of the file or of its directory, relative or absolute", () => {
        expect(on([])).toBe(true);
        expect(on(["-skills/pdf-tools/SKILL.md"])).toBe(false);
        expect(on(["-skills/pdf-tools"])).toBe(false);
        expect(on(["-./skills/pdf-tools"])).toBe(false);
        expect(on(["-/cfg/skills/pdf-tools/SKILL.md"])).toBe(false);
        expect(on(["-skills/pdf"])).toBe(true);
        expect(on(["-pdf-tools"])).toBe(true);
    });

    it("lets `!glob` exclude, `+path` include again, and `-path` win over both", () => {
        expect(on(["!skills/*"])).toBe(false);
        expect(on(["!pdf-*"])).toBe(false);
        expect(on(["!skills/*", "+skills/pdf-tools/SKILL.md"])).toBe(true);
        expect(on(["+skills/pdf-tools", "!skills/*", "-skills/pdf-tools"])).toBe(false);
    });

    it("narrows by plain globs only where applyPatterns is used", () => {
        expect(on(["skills/sql-*"], true)).toBe(false);
        expect(on(["skills/sql-*"], false)).toBe(true);
        expect(on(["skills/sql-*", "+skills/pdf-tools/SKILL.md"], true)).toBe(true);
    });
});

describe("a package's skills", () => {
    it("finds the install directory of each kind of source", () => {
        const at = (source: string): string => package_source(source, "/cfg", "/home/op").path;
        expect(at("npm:@acme/pi-tools@1.2.0")).toBe("/cfg/npm/node_modules/@acme/pi-tools");
        expect(at("npm:atlas-skills")).toBe("/cfg/npm/node_modules/atlas-skills");
        expect(at("git:github.com/acme/pi-tools@v1")).toBe("/cfg/git/github.com/acme/pi-tools");
        expect(at("https://github.com/acme/pi-tools.git"))
            .toBe("/cfg/git/github.com/acme/pi-tools");
        expect(at("./local-package")).toBe("/cfg/local-package");
        expect(package_source("~/code/pkg", "/cfg", "/home/op").kind).toBe("local");
    });

    it("reads the manifest's list, its exclusions, or the skills directory", () => {
        const root = join(machine.root, "pkg");
        write_skill(join(root, "skills", "one"), "one", "One.");
        write_skill(join(root, "resources", "two"), "two", "Two.");
        write_skill(join(root, "resources", "three"), "three", "Three.");
        const names = (form: "string" | "default" | "filter"): string[] =>
            package_skill_files(root, "/home/op", form).files.map(
                (file) => file.slice(root.length + 1),
            );
        expect(names("string")).toEqual(["skills/one/SKILL.md"]);
        writeFileSync(join(root, "package.json"), JSON.stringify({
            pi: { skills: ["./resources", "!resources/three"] },
        }));
        expect(names("string")).toEqual(["resources/two/SKILL.md"]);
        expect(names("filter")).toEqual(["resources/two/SKILL.md"]);
        // A manifest that lists only extensions offers no skill to a string entry, and the
        // `skills/` directory to an object entry.
        writeFileSync(join(root, "package.json"), JSON.stringify({
            pi: { extensions: ["./index.ts"] },
        }));
        expect(names("string")).toEqual([]);
        expect(names("default")).toEqual(["skills/one/SKILL.md"]);
    });
});

describe("formatSkillsForPrompt", () => {
    // A part of pi 1.5.2's system prompt in pi's format: the lines around the list and the
    // first skill's shape and escapes are copied from a run of the real pi on a temporary
    // config directory; the paths and the second skill are invented. The test at the end of
    // this file makes that run again when `pi` is on PATH.
    const PI_PROMPT_PART = [
        "</docs>",
        "",
        "<skills>",
        "The following skills provide specialized instructions for specific tasks.",
        "Use the read tool to load a skill's file when the task matches its description.",
        "Resolve relative paths against the skill's directory (parent of SKILL.md). "
            + "Use absolute paths in tool calls.",
        "",
        "<available_skills>",
        "  <skill>",
        "    <name>pdf-tools</name>",
        "    <description>Extract &quot;text&quot; &amp; &lt;tables&gt; from PDFs.</description>",
        "    <location>/cfg/skills/pdf-tools/SKILL.md</location>",
        "  </skill>",
        "  <skill>",
        "    <name>notes</name>",
        "    <description>Keep a writer&apos;s notes.</description>",
        "    <location>/home/op/.agents/skills/notes/SKILL.md</location>",
        "  </skill>",
        "</available_skills>",
        "</skills>",
        "",
        "<cwd>",
    ].join("\n");
    const skills = [
        {
            name: "pdf-tools", description: "Extract \"text\" & <tables> from PDFs.",
            file: "/cfg/skills/pdf-tools/SKILL.md",
        },
        {
            name: "notes", description: "Keep a writer's notes.",
            file: "/home/op/.agents/skills/notes/SKILL.md",
        },
    ];

    it("writes what pi writes, and the parts add up to its length", () => {
        const text = skills_prompt_text(skills);
        expect(`</docs>${text}\n\n<cwd>`).toBe(PI_PROMPT_PART);
        const costs = skills.map(skill_prompt_cost);
        expect(costs[0]).toEqual({
            name: 9, description: "Extract &quot;text&quot; &amp; &lt;tables&gt; from PDFs.".length,
            path: 30, markup: "\n  <skill>\n    <name></name>\n    <description></description>"
                .length + "\n    <location></location>\n  </skill>".length,
        });
        const sum = costs.reduce(
            (total, cost) => total + cost.name + cost.description + cost.path + cost.markup, 0,
        );
        expect(SKILLS_PROMPT_FRAME_CHARS + sum).toBe(text.length);
        // pi writes no section at all when no skill is in the prompt.
        expect(skills_prompt_text([])).toBe("");
    });
});

/** Every kind of location at once, with a collision, exclusions and a malformed file. */
function fill(machine: TempMachine): void {
    const { config_dir, user_home } = machine.places;
    write_skill(join(config_dir, "skills", "pdf-tools"), "pdf-tools", "Extract text from PDFs.");
    write_skill(join(config_dir, "skills", "release-notes"), "release-notes", "Write notes.");
    write_skill(join(config_dir, "skills", "off-one"), "off-one", "Switched off.");
    write_skill(join(config_dir, "skills", "marks"), "marks", "Compare a < b & \"c\" > 'd'.");
    write_skill(
        join(config_dir, "skills", "quiet"), "quiet", "Only by its command.",
        "disable-model-invocation: true\n",
    );
    write_skill(join(config_dir, "skills", "nested", "deep-skill"), "deep-skill", "Nested.");
    mkdirSync(join(config_dir, "skills", "broken"), { recursive: true });
    writeFileSync(join(config_dir, "skills", "broken", "SKILL.md"), "---\nname: broken\n---\n");
    write_skill(join(config_dir, "listed", "sql-review"), "sql-review", "Review SQL.");
    write_skill(join(config_dir, "listed", "pdf-copy"), "pdf-tools", "A second pdf-tools.");
    write_skill(join(user_home, ".agents", "skills", "notes"), "notes", "Keep notes.");
    const pkg = join(config_dir, "npm", "node_modules", "@acme", "pi-tools");
    write_skill(join(pkg, "skills", "atlas-search"), "atlas-search", "Search the atlas.");
    write_skill(join(pkg, "skills", "atlas-off"), "atlas-off", "Off by the filter.");
    // pi reinstalls an npm package whose `package.json` has no version
    // (`installedNpmMatchesConfiguredVersion`), so the stand-in has one.
    writeFileSync(
        join(pkg, "package.json"), JSON.stringify({ name: "@acme/pi-tools", version: "1.0.0" }),
    );
    write_settings_json(config_dir, {
        theme: "dark",
        skills: ["listed", "-skills/off-one/SKILL.md"],
        packages: [{ source: "npm:@acme/pi-tools", skills: ["-skills/atlas-off/SKILL.md"] }],
    });
}

describe("discovery", () => {
    it("orders the groups as pi does and gives each skill its state", () => {
        fill(machine);
        const { response } = discover_skills(machine.places);
        expect(response.groups.map((group) => group.kind)).toEqual(
            ["listed", "user", "agents", "package"],
        );
        const states = Object.fromEntries(response.skills.map(
            (skill) => [`${skill.group}/${skill.path.split("/").at(-1)}`, skill.state],
        ));
        expect(states).toEqual({
            "listed:0/sql-review": "on",
            // The entry of `settings.skills` is found before `skills/`: its pdf-tools wins.
            "listed:0/pdf-copy": "on",
            "user/pdf-tools": "shadowed",
            "user/release-notes": "on",
            "user/off-one": "off",
            "user/marks": "on",
            "user/quiet": "on",
            "user/deep-skill": "on",
            "user/broken": "not_loaded",
            "agents/notes": "on",
            "package:0/atlas-search": "on",
            "package:0/atlas-off": "off",
        });
        const shadowed = response.skills.find((skill) => skill.state === "shadowed");
        expect(shadowed?.reason).toContain(join("listed", "pdf-copy", "SKILL.md"));
        expect(response.skills.find((skill) => skill.name === "broken")?.reason)
            .toContain("no description");
    });

    it("lets a skill that is off take no part in a collision", () => {
        const { config_dir } = machine.places;
        write_skill(join(config_dir, "skills", "first"), "same-name", "First.");
        write_skill(join(config_dir, "listed", "second"), "same-name", "Second.");
        write_settings_json(config_dir, { skills: ["listed", "-listed/second/SKILL.md"] });
        const states = discover_skills(machine.places).response.skills.map(
            (skill) => [skill.description, skill.state],
        );
        expect(states).toEqual([["Second.", "off"], ["First.", "on"]]);
    });
});

/** A `pi` that runs under a temporary HOME, or null: a wrapper script may need the real one. */
function usable_pi(home: string): string | null {
    const probe = spawnSync("pi", ["--version"], {
        env: { PATH: process.env["PATH"] ?? "", HOME: home, PI_OFFLINE: "1" },
        timeout: 15_000,
    });
    return probe.status === 0 ? "pi" : null;
}

/** The skills the real pi loaded, from `get_commands` of its RPC mode. No model is called. */
/**
 * An extension for the real pi that writes pi's own system prompt to a file when the session
 * starts (`ctx.getSystemPrompt()`, pi's docs/extensions.md). Nothing is sent to a model.
 */
const PROMPT_EXTENSION = [
    "import { writeFileSync } from \"node:fs\";",
    "export default function (pi) {",
    "    pi.on(\"session_start\", async (_event, ctx) => {",
    "        writeFileSync(process.env.SPINNER_TEST_PROMPT_OUT, ctx.getSystemPrompt());",
    "    });",
    "}",
    "",
].join("\n");

interface PiLoaded {
    /** The files of the skills pi loaded, in pi's order. */
    files: string[];
    /** pi's system prompt. */
    prompt: string;
}

function pi_loaded(pi: string, config_dir: string, home: string, cwd: string): Promise<PiLoaded> {
    const extension = join(cwd, "prompt-out.mjs");
    const prompt_out = join(cwd, "prompt.txt");
    writeFileSync(extension, PROMPT_EXTENSION);
    return new Promise((done, reject) => {
        const child = spawn(
            pi,
            ["--mode", "rpc", "--offline", "--no-extensions", "-e", extension, "--no-session"],
            {
                cwd,
                env: {
                    PATH: process.env["PATH"] ?? "", HOME: home, PI_OFFLINE: "1",
                    PI_CODING_AGENT_DIR: config_dir, SPINNER_TEST_PROMPT_OUT: prompt_out,
                },
                stdio: ["pipe", "pipe", "ignore"],
            },
        );
        let out = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        child.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString("utf8");
            if (out.includes("\"get_commands\"") && out.endsWith("\n")) {
                child.kill("SIGTERM");
            }
        });
        child.on("error", reject);
        child.on("close", () => {
            clearTimeout(timer);
            const line = out.split("\n").find((text) => text.includes("\"get_commands\""));
            if (line === undefined) {
                reject(new Error("pi did not answer get_commands"));
                return;
            }
            const reply = JSON.parse(line) as {
                data: { commands: { source: string; sourceInfo: { path: string } }[] };
            };
            const files = reply.data.commands
                .filter((command) => command.source === "skill")
                .map((command) => command.sourceInfo.path);
            done({ files, prompt: readFileSync(prompt_out, "utf8") });
        });
        child.stdin.write("{\"id\":\"1\",\"type\":\"get_commands\"}\n");
    });
}

describe("against the real pi", { timeout: 60_000 }, () => {
    it("lists as `on` the skills pi loads, and counts the text pi writes", async (context) => {
        const pi = usable_pi(machine.places.user_home);
        if (pi === null) {
            context.skip();
            return;
        }
        fill(machine);
        const cwd = join(machine.root, "work");
        mkdirSync(cwd);
        const { files, prompt } = await pi_loaded(
            pi, machine.places.config_dir, machine.places.user_home, cwd,
        );
        const { skills, cost_frame } = discover_skills(machine.places).response;
        const on = skills.filter((skill) => skill.state === "on");
        expect(on.map((skill) => skill.file)).toEqual(files);
        // The prompt holds, once, exactly the text this module says pi writes for the
        // skills that are on, and the page's total is that text's length.
        const shown = on.filter((skill) => !skill.disable_model_invocation);
        const text = skills_prompt_text(shown);
        expect(prompt.split(text)).toHaveLength(2);
        expect(prompt).not.toContain("<name>quiet</name>");
        expect(cost_frame + on.reduce((sum, skill) => sum + skill.cost, 0)).toBe(text.length);
        for (const skill of shown) {
            expect(prompt, skill.name).toContain(skill_prompt_entry(skill));
        }
    });
});
