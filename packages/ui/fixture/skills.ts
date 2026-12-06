// The fixture's side of the Skills page: an invented machine with skills in every kind of
// place, two sources and one package, so each state of the page shows without a daemon and
// without pi. `POST /fixture/skills` `{ scenario }` switches the machine: `full` (the
// default), `empty` (a first run) and `broken` (a settings file that does not parse). A
// switch, a remove, an add and the jobs change the fixture's own state as the daemon would.
import type { ServerResponse } from "node:http";

import type {
    InstalledSkill, Job, JobAction, PiPackage, PiPackagesResponse, SkillAddResponse,
    SkillConflict, SkillContent, SkillCopy, SkillCostParts, SkillDetailResponse,
    SkillFileTextResponse, SkillGroup, SkillRemoveResponse, SkillReviewResponse,
    SkillsChangedResponse, SkillSource, SkillSourcesResponse, SkillsResponse, SkillUsage,
    SkillUsageDetailResponse, SkillUseLine, SourceSkill, SourceSkillsResponse, UsedSkill,
} from "@spinner/protocol";

/** The part of the fixture daemon these routes use. */
export interface SkillsHost {
    start(
        action: JobAction,
        dir: string | null,
        work: (log: (line: string) => void) => Promise<string | null>,
    ): Job;
}

export type SkillsScenario = "full" | "empty" | "broken";

const HOME = "/home/fixture";
const CONFIG = `${HOME}/.pi/agent`;
const REMOVED = `${HOME}/.spinner/removed-skills`;
const COMMIT = "4f9c2d17a0b35e6c8d1f2a3b4c5d6e7f80912345";
/** The commit the installed pdf-tools was added from: the source moved on since. */
const OLD_COMMIT = "1b7e90c2d4f5a6b7c8d9e0f1a2b3c4d5e6f70812";

const GROUPS: SkillGroup[] = [
    {
        id: "listed:0", kind: "listed", label: "team-skills", path: `${CONFIG}/team-skills`,
        note: null,
    },
    {
        id: "listed:1", kind: "listed", label: "../atlas/skills", path: `${HOME}/.pi/atlas/skills`,
        note: "pi in a terminal loads this. A Spinner agent does not: the entry is relative and "
            + "leaves pi's config directory. Write it as an absolute path to have both.",
    },
    { id: "user", kind: "user", label: "Your skills", path: `${CONFIG}/skills`, note: null },
    {
        id: "agents", kind: "agents", label: "~/.agents/skills", path: `${HOME}/.agents/skills`,
        note: null,
    },
    {
        id: "package:0", kind: "package", label: "npm:@acme/pi-tools",
        path: `${CONFIG}/npm/node_modules/@acme/pi-tools`, note: null,
    },
];

const CSV_CLEAN = "Clean a CSV file by trimming cells, fixing encodings and dropping empty rows. "
    + "Use before importing data.";

/** The text pi writes around its list of skills: the daemon's `SKILLS_PROMPT_FRAME_CHARS`. */
const COST_FRAME = 323;

/** What pi writes for one skill, as the daemon counts it; the fixture has no `&` or `<`. */
function costParts(name: string, description: string, file: string): SkillCostParts {
    const markup = "\n  <skill>\n    <name></name>\n    <description></description>\n"
        + "    <location></location>\n  </skill>";
    return {
        name: name.length, description: description.length, path: file.length,
        markup: markup.length,
    };
}

const NO_COST: SkillCostParts = { name: 0, description: 0, path: 0, markup: 0 };

const NO_USAGE: SkillUsage = {
    days_7: 0, days_30: 0, days_90: 0, all: 0, commands: 0, last: null,
};

function daysAgo(days: number): string {
    return new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
}

/**
 * The uses of the fixture's skills, by name: 7, 30, 90 days, all, by command, and how many
 * days ago the last one was. A skill that is not here was never used.
 */
const USES: Record<string, [number, number, number, number, number, number]> = {
    "sql-review": [3, 12, 30, 41, 0, 0.1],
    "pdf-tools": [0, 2, 9, 9, 0, 12],
    "csv-clean": [0, 0, 1, 1, 0, 48],
    "atlas-search": [1, 5, 5, 5, 0, 3],
    "deploy-check": [0, 1, 2, 2, 2, 20],
    notes: [1, 4, 4, 4, 0, 2],
};

function usageOf(name: string): SkillUsage {
    const uses = USES[name];
    if (uses === undefined) {
        return NO_USAGE;
    }
    const [days_7, days_30, days_90, all, commands, last] = uses;
    return { days_7, days_30, days_90, all, commands, last: daysAgo(last) };
}

/** Used skills that are not installed: one that was removed, one of a session. */
function otherUsed(): UsedSkill[] {
    return [
        {
            dir: `${CONFIG}/skills/invoice-reader`, name: "invoice-reader", place: "user",
            source: "Your skills",
            usage: { days_7: 0, days_30: 0, days_90: 3, all: 7, commands: 0, last: daysAgo(40) },
        },
        {
            dir: `${HOME}/.spinner/sessions/s012-checkout/skills/handoff`, name: "handoff",
            place: "session", source: "s012-checkout",
            usage: { days_7: 1, days_30: 1, days_90: 1, all: 1, commands: 0, last: daysAgo(5) },
        },
    ];
}

/** The last uses of one skill, in invented sessions: a live one, an archived one, a gone one. */
function usageDetail(dir: string, usage: SkillUsage): SkillUsageDetailResponse {
    const lines: SkillUseLine[] = [
        {
            ts: usage.last ?? daysAgo(1), session: "s017-refund-flow", title: "Refund flow",
            where: "live", agent: "lead", how: "read",
        },
        {
            ts: daysAgo(34), session: "s012-checkout", title: "Checkout", where: "archived",
            agent: "worker", how: "read",
        },
        {
            ts: daysAgo(80), session: "s003-invoices", title: null, where: "gone",
            agent: "lead", how: "command",
        },
    ];
    const recent = lines.slice(0, Math.min(lines.length, usage.all));
    return {
        dir, usage, recent,
        sessions: recent.map(({ session, title, where }, index) => ({
            session, title, where, uses: Math.max(1, usage.all - index * 2),
        })),
    };
}

function skill(
    group: string, dir: string, name: string, description: string,
    over: Partial<InstalledSkill> = {},
): InstalledSkill {
    const root = GROUPS.find((entry) => entry.id === group)?.path ?? CONFIG;
    const path = group.startsWith("package") ? `${root}/skills/${dir}` : `${root}/${dir}`;
    const user = group === "user";
    const quiet = over.disable_model_invocation === true || over.state === "not_loaded";
    const parts = quiet ? NO_COST : costParts(name, description, `${path}/SKILL.md`);
    return {
        id: `${group}-${dir}`.replace(/[^a-z0-9-]/g, "-"), group, name, description, path,
        file: `${path}/SKILL.md`, state: "on", reason: null,
        cost: parts.name + parts.description + parts.path + parts.markup, cost_parts: parts,
        cost_differs_in_agent: !quiet && path.startsWith(CONFIG), update: null,
        usage: NO_USAGE, added: daysAgo(200),
        disable_model_invocation: false,
        link_target: null, removal: user ? "move" : "none",
        removal_note: user ? null : "It is not in your skills directory. Switch it off instead.",
        origin: null, notes: [], ...over,
    };
}

function fullSkills(): InstalledSkill[] {
    return [
        skill("listed:0", "sql-review", "sql-review",
            "Review a SQL migration for locks, missing indexes and unsafe defaults. "
            + "Use before a migration is merged."),
        skill("listed:0", "release-notes", "release-notes",
            "Write release notes from merged pull requests. Use when a release is cut."),
        skill("listed:1", "atlas-search", "atlas-search",
            "Search the atlas index for a symbol or a route. "
            + "Use when you need where something is defined."),
        skill("user", "pdf-tools", "pdf-tools",
            "Extract text and tables from PDF files. "
            + "Use when reading, converting, or inspecting PDFs.", {
                origin: {
                    source: "https://github.com/acme/webshop-skills", path: "skills/pdf-tools",
                    commit: OLD_COMMIT, added: "2026-11-28T09:14:00.000Z", name: "pdf-tools",
                },
                update: { source: "cccccccccccc", label: "acme/webshop-skills", commit: COMMIT },
            }),
        skill("user", "csv-clean", "csv-clean",
            CSV_CLEAN),
        skill("user", "changelog", "changelog",
            "Keep CHANGELOG.md under Unreleased in the house style. "
            + "Use after a change that a user sees.",
            { state: "off" }),
        skill("user", "release-notes", "release-notes",
            "An older copy of the release notes skill.", {
                state: "shadowed",
                reason: `pi finds ${CONFIG}/team-skills/release-notes/SKILL.md first and keeps `
                    + "that one under this name.",
            }),
        skill("user", "draft-idea", "draft-idea", "", {
            state: "not_loaded", cost: 0,
            reason: "The file has no description, so pi does not load it.",
        }),
        skill("user", "deploy-check", "deploy-check",
            "Run the checks of a deploy by hand, step by step. Only on request.",
            { cost: 0, disable_model_invocation: true }),
        skill("user", "Screenshot_Diff", "Screenshot_Diff",
            "Compare two screenshots and describe what changed. "
            + "Use when a visual change is reviewed.", {
                link_target: "/home/fixture/code/screenshot-diff", removal: "link",
                notes: ["The name must have only lowercase letters, digits and hyphens."],
            }),
        skill("agents", "notes", "notes",
            "Keep working notes in NOTES.md. Use when a task spans more than one session."),
        skill("package:0", "atlas-map", "atlas-map",
            "Draw a module map of a repository. "
            + "Use when you need the shape of an unknown codebase."),
        skill("package:0", "atlas-trace", "atlas-trace",
            "Trace one request through the services. Use when a bug crosses a service boundary.",
            { state: "off" }),
    ];
}

const BODY = [
    "# PDF tools",
    "",
    "Read `references/formats.md` before you convert a document.",
    "",
    "1. Run `scripts/extract.sh <file>` to get the text.",
    "2. Check the page count against the document.",
    "3. Report tables as Markdown.",
    "",
    "| Format | Tool |",
    "|---|---|",
    "| text | `pdftotext` |",
    "| tables | `scripts/tables.py` |",
].join("\n");

const CONTENT: SkillContent = {
    body: BODY, body_truncated: false, license: "MIT", compatibility: "Needs poppler on PATH.",
    allowed_tools: null,
    files: [
        { path: "SKILL.md", kind: "file", bytes: 1184, target: null },
        { path: "assets/sample.pdf", kind: "file", bytes: 48213, target: null },
        { path: "assets/template.json", kind: "file", bytes: 412, target: null },
        { path: "references/all-formats.md", kind: "file", bytes: 412000, target: null },
        { path: "references/formats.md", kind: "file", bytes: 3260, target: null },
        { path: "scripts/extract.sh", kind: "script", bytes: 642, target: null },
        { path: "scripts/tables.py", kind: "script", bytes: 2890, target: null },
    ],
    files_truncated: false, bytes: 468601,
};

/** The text of the files the fixture's skills have; any other file is one plain line. */
const FILE_TEXTS: Record<string, string> = {
    "scripts/extract.sh": [
        "#!/bin/sh", "# Prints the text of one PDF, page by page.", "set -eu", "",
        "file=\"$1\"", "pages=$(pdfinfo \"$file\" | awk '/^Pages:/ { print $2 }')",
        "for page in $(seq 1 \"$pages\"); do",
        "    printf '== page %s ==\\n' \"$page\"",
        "    pdftotext -f \"$page\" -l \"$page\" -layout \"$file\" -", "done", "",
    ].join("\n"),
    "scripts/tables.py": [
        "#!/usr/bin/env python3", "\"\"\"Print the tables of a PDF as Markdown.\"\"\"",
        "import subprocess", "import sys", "", "",
        "def rows(path: str) -> list[list[str]]:",
        "    text = subprocess.run(", "        [\"pdftotext\", \"-layout\", path, \"-\"],",
        "        check=True, capture_output=True, text=True,", "    ).stdout",
        "    return [line.split() for line in text.splitlines() if \"  \" in line]", "", "",
        "for row in rows(sys.argv[1]):", "    print(\"| \" + \" | \".join(row) + \" |\")", "",
    ].join("\n"),
    "assets/template.json": "{\n    \"title\": \"\",\n    \"pages\": 0,\n    \"tables\": []\n}\n",
};

function fileText(path: string): SkillFileTextResponse | null {
    const file = CONTENT.files.find((entry) => entry.path === path);
    if (file === undefined) {
        return null;
    }
    const base = { path, kind: file.kind, bytes: file.bytes };
    if (path.endsWith(".pdf")) {
        return {
            ...base, text: null, truncated: false,
            note: `${path} is not text: 47.1 KB, a PDF document. The page does not show it.`,
        };
    }
    if (path === "references/all-formats.md") {
        return {
            ...base,
            text: "# Every format\n\n| Format | Tool |\n|---|---|\n".padEnd(4000, "| x | y |\n"),
            truncated: true,
            note: `${path} has 402.3 KB. The page shows its first 256.0 KB; read the rest in `
                + "the file itself.",
        };
    }
    const text = FILE_TEXTS[path] ?? `The fixture's ${path}.\n`;
    return { ...base, text, truncated: false, note: null };
}

const SOURCES: SkillSource[] = [
    {
        id: "aaaaaaaaaaaa", url: "https://github.com/anthropics/skills", label: "anthropics/skills",
        cache: null,
    },
    {
        id: "bbbbbbbbbbbb", url: "https://github.com/badlogic/pi-skills",
        label: "badlogic/pi-skills", cache: null,
    },
    {
        id: "cccccccccccc", url: "https://github.com/acme/webshop-skills",
        label: "acme/webshop-skills",
        cache: { commit: COMMIT, fetched: "2026-12-04T08:30:00.000Z", skills: 7 },
    },
];

function sourceSkills(installed: readonly InstalledSkill[]): SourceSkill[] {
    const has = (name: string): boolean => installed.some(
        (entry) => entry.name === name || entry.origin?.path === `skills/${name}`,
    );
    const one = (name: string, description: string, different: boolean): SourceSkill => {
        const parts = costParts(name, description, `${CONFIG}/skills/${name}/SKILL.md`);
        const copy = installed.find((entry) => entry.origin?.path === `skills/${name}`);
        const moved = copy === undefined ? different : copy.origin?.commit !== COMMIT;
        return {
            path: `skills/${name}`, name, description,
            cost: parts.name + parts.description + parts.path + parts.markup,
            status: !has(name) ? "new" : moved ? "different" : "installed", problem: null,
        };
    };
    return [
        one(
            "atlas-map",
            "Draw a module map of a repository, with its entry points. Use on a new codebase.",
            true,
        ),
        one(
            "changelog",
            "Keep CHANGELOG.md under Unreleased, one line per change a user sees.",
            true,
        ),
        one("csv-clean", CSV_CLEAN, false),
        one(
            "invoice-reader",
            "Read an invoice PDF into fields. Use when an invoice must be checked or booked.",
            false,
        ),
        one(
            "pdf-tools",
            "Extract text and tables from PDF files, with OCR for scans. Use when reading PDFs.",
            true,
        ),
        one(
            "shell-lint",
            "Lint shell scripts and explain each finding. Use when a script is added or changed.",
            false,
        ),
        one(
            "sql-review",
            "Review a SQL migration for locks and missing indexes. Use before a merge.",
            true,
        ),
    ];
}

/** The conflicts of an add of `name` into `skills/<name>`, as the daemon words them. */
function conflictsOf(
    installed: readonly InstalledSkill[], name: string, skip: readonly string[],
): SkillConflict[] {
    const conflicts: SkillConflict[] = [];
    for (const entry of installed) {
        const group = GROUPS.find((candidate) => candidate.id === entry.group);
        const user = entry.group === "user";
        const same = entry.name === name || (user && entry.path === `${CONFIG}/skills/${name}`);
        const live = user || entry.state === "on" || entry.state === "shadowed";
        if (group === undefined || !same || !live || skip.includes(entry.id)) {
            continue;
        }
        const where = group.kind === "package" ? `the package ${group.label}` : group.label;
        const reason = user
            ? `A skill named ${name} is in your skills already (${entry.path}).`
            : group.kind === "listed"
                ? `A skill named ${name} is in ${where} (${entry.path}), a directory that pi's `
                    + "settings list. pi reads that directory before your skills, so pi would "
                    + "keep that one and the added skill would not load."
                : `A skill named ${name} is in ${where} (${entry.path}). pi reads your skills `
                    + "before it, so pi would keep the added skill and that one would not load.";
        conflicts.push({
            skill: entry.id, name: entry.name, path: entry.path, place: group.kind,
            effect: user ? "replace" : group.kind === "listed" ? "shadowed" : "shadows",
            replaceable: user && entry.removal !== "none", reason,
        });
    }
    return conflicts;
}

const PACKAGE: PiPackage = {
    source: "npm:@acme/pi-tools", kind: "npm", filtered: true,
    path: `${CONFIG}/npm/node_modules/@acme/pi-tools`,
    skills: ["skills/atlas-map/SKILL.md", "skills/atlas-trace/SKILL.md"],
    extensions: ["extensions/atlas.ts"], prompts: ["prompts/trace.md"], themes: [],
};

function sendJson(response: ServerResponse, body: unknown, status = 200): true {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
    return true;
}

function refuse(response: ServerResponse, error: string, status: number): true {
    return sendJson(response, { error }, status);
}

function wait(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms));
}

export class SkillsFixture {
    scenario: SkillsScenario = "full";
    skills: InstalledSkill[] = fullSkills();
    sources: SkillSource[] = SOURCES.map((source) => ({ ...source }));
    packages: PiPackage[] = [{ ...PACKAGE }];

    constructor(private readonly host: SkillsHost) {}

    /** `POST /fixture/skills`: the machine of one scenario, as new. */
    reset(scenario: SkillsScenario): void {
        this.scenario = scenario;
        this.skills = scenario === "empty" ? [] : fullSkills();
        this.sources = SOURCES.map((source) => ({ ...source }));
        this.packages = scenario === "empty" ? [] : [{ ...PACKAGE }];
    }

    list(): SkillsResponse {
        const empty = this.scenario === "empty";
        return {
            config_dir: CONFIG,
            settings_path: `${CONFIG}/settings.json`,
            settings_error: this.scenario === "broken"
                ? `${CONFIG}/settings.json is not valid JSON (Unexpected token } at position 212). `
                    + "The page changes nothing until the file is repaired."
                : null,
            groups: empty ? GROUPS.filter((group) => group.kind === "user") : GROUPS,
            skills: this.skills.map((entry) => ({ ...entry, usage: usageOf(entry.name) })),
            truncated: false,
            removed_dir: REMOVED,
            usage: {
                recorded: empty ? 0 : 76, now: new Date().toISOString(), backfill: "done",
                others: empty ? [] : otherUsed(),
            },
            cost_frame: COST_FRAME,
            agent_config: {
                pattern: `${HOME}/.spinner/sessions/<session>/agents/<agent>/pi/idle-config`,
                extra: `${HOME}/.spinner/sessions//agents//pi/idle-config`.length - CONFIG.length,
            },
        };
    }

    private changed(): SkillsChangedResponse {
        return { skills: this.list(), backup: `${CONFIG}/settings.json.spinner-backup` };
    }

    private detail(skill: InstalledSkill): SkillDetailResponse {
        const body = skill.name === "pdf-tools"
            ? BODY
            : `# ${skill.name}\n\n${skill.description}\n\nFollow the steps in order.`;
        return {
            skill,
            content: { ...CONTENT, body, license: skill.name === "pdf-tools" ? "MIT" : null },
            origin_differs: skill.origin === null ? null : skill.origin.commit !== COMMIT,
        };
    }

    private review(source: SkillSource, path: string): SkillReviewResponse | null {
        const skill = sourceSkills(this.skills).find((entry) => entry.path === path);
        if (skill === undefined) {
            return null;
        }
        const copies: SkillCopy[] = this.skills
            .filter((entry) => entry.origin?.source === source.url && entry.origin.path === path)
            .map((entry) => ({
                id: entry.id, name: entry.name, path: entry.path,
                commit: entry.origin?.commit ?? "",
                diff: entry.origin?.commit === COMMIT
                    ? { added: [], removed: [], changed: [] }
                    : {
                        added: ["references/all-formats.md"], removed: ["scripts/ocr.sh"],
                        changed: ["SKILL.md", "scripts/extract.sh"],
                    },
            }));
        return {
            source, skill, commit: COMMIT,
            text: `---\nname: ${skill.name}\ndescription: ${skill.description}\n`
                + `license: MIT\n---\n\n# ${skill.name}\n\n`
                + "Run `scripts/extract.sh` first, then read the output.\n",
            text_truncated: false,
            content: CONTENT,
            target: `${CONFIG}/skills/${skill.name}`,
            blockers: [],
            conflicts: conflictsOf(this.skills, skill.name, []),
            copies,
        };
    }

    /** An add, an override (`replace`) or a rename to add (`name`), as the daemon answers. */
    private add(
        source: SkillSource, review: SkillReviewResponse, body: Record<string, unknown>,
        response: ServerResponse,
    ): true {
        const replace = Array.isArray(body["replace"]) ? body["replace"].map(String) : [];
        const asked = typeof body["name"] === "string" ? body["name"] : null;
        const name = asked ?? review.skill.name;
        if (asked !== null && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(asked)) {
            return refuse(
                response, "The name must have only lowercase letters, digits and hyphens.", 400,
            );
        }
        const open = conflictsOf(this.skills, name, replace)[0];
        if (open !== undefined) {
            const said = asked === null ? "It conflicts." : `The name ${asked} is taken.`;
            return refuse(response, `${said} ${open.reason}`, 409);
        }
        const replaced = this.skills.filter((entry) => replace.includes(entry.id));
        this.skills = this.skills.filter((entry) => !replace.includes(entry.id));
        this.skills.push(skill("user", name, name, review.skill.description, {
            added: new Date().toISOString(),
            origin: {
                source: source.url, path: review.skill.path, commit: COMMIT,
                added: new Date().toISOString(), name: review.skill.name,
            },
        }));
        const answer: SkillAddResponse = {
            skills: this.list(), backup: null, added: `${CONFIG}/skills/${name}`,
            replaced: replaced.map((entry) => `${REMOVED}/${entry.name}-20261204T101500Z`),
        };
        return sendJson(response, answer);
    }

    private job(response: ServerResponse, lines: string[], done: () => void): true {
        const job = this.host.start("skills", null, async (log) => {
            for (const line of lines) {
                log(line);
                await wait(150);
            }
            done();
            return null;
        });
        return sendJson(response, { job }, 202);
    }

    /** True when the request was one of the Skills routes and is answered. */
    handle(
        method: string, path: string, query: URLSearchParams, body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        if (method === "POST" && path === "/fixture/skills") {
            const scenario = body["scenario"];
            this.reset(scenario === "empty" || scenario === "broken" ? scenario : "full");
            return sendJson(response, { ok: true });
        }
        if (!path.startsWith("/skills")) {
            return false;
        }
        if (method === "GET" && path === "/skills") {
            return sendJson(response, this.list());
        }
        if (method === "GET" && path === "/skills/usage") {
            const dir = query.get("dir") ?? "";
            const known = this.skills.find((entry) => entry.path === dir);
            const other = otherUsed().find((entry) => entry.dir === dir);
            const usage = known === undefined ? other?.usage : usageOf(known.name);
            return sendJson(response, usageDetail(dir, usage ?? NO_USAGE));
        }
        const installed = /^\/skills\/installed\/([^/]+)(?:\/(switch|remove|reveal|file))?$/
            .exec(path);
        if (installed !== null) {
            const skill = this.skills.find((entry) => entry.id === installed[1]);
            if (skill === undefined) {
                return refuse(
                    response, "This skill is not on the machine any more. Refresh the list.", 404,
                );
            }
            const verb = installed[2];
            if (method === "GET" && verb === undefined) {
                return sendJson(response, this.detail(skill));
            }
            if (method === "GET" && verb === "file") {
                const text = fileText(query.get("path") ?? "");
                return text === null
                    ? refuse(response, "This skill has no such file.", 404)
                    : sendJson(response, text);
            }
            if (method === "POST" && verb === "switch") {
                skill.state = body["on"] === true ? "on" : "off";
                return sendJson(response, this.changed());
            }
            if (method === "POST" && verb === "reveal") {
                return sendJson(response, { ok: true });
            }
            if (method === "POST" && verb === "remove") {
                if (skill.removal === "none") {
                    return sendJson(response, { error: skill.removal_note }, 409);
                }
                this.skills = this.skills.filter((entry) => entry !== skill);
                const moved: SkillRemoveResponse = {
                    skills: this.list(), moved_to: `${REMOVED}/${skill.name}-20261204T101500Z`,
                };
                return sendJson(response, moved);
            }
        }
        const sources: SkillSourcesResponse = { sources: this.sources };
        if (path === "/skills/sources") {
            if (method === "POST") {
                const url = typeof body["url"] === "string" ? body["url"].trim() : "";
                const short = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url);
                if (!short && !url.startsWith("https://")) {
                    return refuse(
                        response,
                        "A source is `owner/repo` on GitHub, an https or ssh URL, "
                        + "or a path on this machine.",
                        400,
                    );
                }
                const full = url.startsWith("https://") ? url : `https://github.com/${url}`;
                this.sources.push({
                    id: `${this.sources.length}`.padStart(12, "d"), url: full,
                    label: full.replace("https://github.com/", ""), cache: null,
                });
            }
            return sendJson(response, sources);
        }
        const source = /^\/skills\/sources\/([^/]+)(?:\/(refresh|skills|review|add|file))?$/
            .exec(path);
        if (source !== null) {
            const found = this.sources.find((entry) => entry.id === source[1]);
            if (found === undefined) {
                return refuse(response, "This source is not in the list any more.", 404);
            }
            const verb = source[2];
            if (method === "DELETE" && verb === undefined) {
                this.sources = this.sources.filter((entry) => entry !== found);
                return sendJson(response, { sources: this.sources });
            }
            if (method === "POST" && verb === "refresh") {
                if (found.label === "badlogic/pi-skills") {
                    const job = this.host.start("skills", null, async (log) => {
                        log(`Cloning ${found.url}`);
                        await wait(300);
                        throw new Error(
                            `git could not clone ${found.url}: fatal: unable to access the `
                            + "repository: Could not resolve host: github.com",
                        );
                    });
                    return sendJson(response, { job }, 202);
                }
                return this.job(
                    response,
                    [`Cloning ${found.url}`, `Read 7 skills at commit ${COMMIT.slice(0, 7)}`],
                    () => {
                        const fetched = new Date().toISOString();
                        found.cache = { commit: COMMIT, fetched, skills: 7 };
                    },
                );
            }
            if (found.cache === null) {
                return refuse(response, "This source is not read yet. Refresh it first.", 409);
            }
            if (method === "GET" && verb === "skills") {
                const listing: SourceSkillsResponse = {
                    source: found, skills: sourceSkills(this.skills), truncated: false,
                };
                return sendJson(response, listing);
            }
            if (method === "GET" && verb === "file") {
                const text = fileText(query.get("path") ?? "");
                return text === null
                    ? refuse(response, "This skill has no such file.", 404)
                    : sendJson(response, text);
            }
            const asked = method === "GET" ? query.get("path") : body["path"];
            const review = this.review(found, typeof asked === "string" ? asked : "");
            if (review === null) {
                return refuse(response, "This source has no skill at that path. Refresh it.", 404);
            }
            if (method === "GET" && verb === "review") {
                return sendJson(response, review);
            }
            if (method === "POST" && verb === "add") {
                if (body["read"] !== true) {
                    return refuse(response, "Read the skill's files first, then say so.", 400);
                }
                return this.add(found, review, body, response);
            }
        }
        if (method === "GET" && path === "/skills/packages") {
            const answer: PiPackagesResponse = {
                packages: this.packages, gallery: "https://pi.dev/packages",
            };
            return sendJson(response, answer);
        }
        const name = typeof body["source"] === "string" ? body["source"] : "";
        if (method === "POST" && path === "/skills/packages/install") {
            return this.job(
                response,
                [`Running pi install ${name}`, `Installing ${name}...`, `Installed ${name}`],
                () => {
                    this.packages.push({
                        source: name, kind: "npm", filtered: false,
                        path: `${CONFIG}/npm/node_modules/x`,
                        skills: ["skills/package-notes/SKILL.md"],
                        extensions: ["extensions/index.ts"], prompts: [], themes: [],
                    });
                },
            );
        }
        if (method === "POST" && path === "/skills/packages/remove") {
            return this.job(response, [`Running pi remove ${name}`, `Removed ${name}`], () => {
                this.packages = this.packages.filter((entry) => entry.source !== name);
                this.skills = this.skills.filter((entry) => !entry.group.startsWith("package"));
            });
        }
        return sendJson(response, { error: `no fixture route ${method} ${path}` }, 404);
    }
}
