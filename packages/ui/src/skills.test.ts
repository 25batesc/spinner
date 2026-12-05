import { describe, expect, it } from "vitest";

import type { InstalledSkill, SkillConflict, SkillsResponse } from "@spinner/protocol";

import {
    addedNotice, agentCostWords, cacheLine, carriesLine, characters, conflictChoices,
    costSentence, costWords, diffLines, fileKindWords, filesLine, fileSize, firstLine,
    groupLine, groupName, groupRows, headLine, matchesFilter, NO_FILTER, originLine,
    promptWords, removeWords, replaceWords, rowStateWords, scriptsLine, shownLine, skillTotals,
    sourceLabel, stateWords, statusWords, switchNotice,
} from "./skills.ts";

function skill(over: Partial<InstalledSkill>): InstalledSkill {
    return {
        id: over.name ?? "id", group: "user", name: "pdf-tools",
        description: "Extract text from PDF files.", path: "/cfg/skills/pdf-tools",
        file: "/cfg/skills/pdf-tools/SKILL.md", state: "on", reason: null, cost: 37,
        cost_parts: { name: 9, description: 28, path: 30, markup: 99 },
        cost_differs_in_agent: true, update: null, disable_model_invocation: false,
        link_target: null, removal: "move",
        removal_note: null, origin: null, notes: [], ...over,
    };
}

const SKILLS: InstalledSkill[] = [
    skill({ name: "pdf-tools", cost: 37 }),
    skill({ name: "release-notes", description: "Write release notes.\nLong.", cost: 40 }),
    skill({ name: "sql-review", state: "off", cost: 30 }),
    skill({ name: "atlas-map", group: "package:0", cost: 20, removal: "none" }),
    skill({ name: "quiet", cost: 0, disable_model_invocation: true }),
];

const RESPONSE: SkillsResponse = {
    config_dir: "/cfg", settings_path: "/cfg/settings.json", settings_error: null,
    groups: [
        { id: "user", kind: "user", label: "Your skills", path: "/cfg/skills", note: null },
        { id: "agents", kind: "agents", label: "~/.agents/skills", path: "/h/a", note: null },
        { id: "package:0", kind: "package", label: "npm:@acme/pi-tools", path: "/p", note: null },
    ],
    skills: SKILLS, truncated: false, removed_dir: "/home/.spinner/removed-skills",
    cost_frame: 323,
    agent_config: { pattern: "/h/sessions/<session>/agents/<agent>/pi/idle-config", extra: 41 },
};

describe("rows and words", () => {
    it("shows the first line of a description, cut at a word", () => {
        expect(firstLine("Write release notes.\nLong.")).toBe("Write release notes.");
        const long = firstLine(`${"word ".repeat(40)}end`);
        expect(long.length).toBeLessThanOrEqual(161);
        expect(long.endsWith("word…")).toBe(true);
        expect(firstLine("")).toBe("");
    });

    it("names each state in plain words", () => {
        expect(["on", "off", "shadowed", "not_loaded"].map(
            (state) => stateWords(state as InstalledSkill["state"]),
        )).toEqual(["on", "off", "shadowed", "not loaded"]);
        expect(statusWords("different")).toBe("installed, different");
    });

    it("counts the cost of the skills that are on only", () => {
        const totals = skillTotals(SKILLS);
        expect(totals).toEqual({ on: 4, all: 5, cost: 97 });
        expect(headLine(totals)).toBe("4 of 5 on · 97 characters in every prompt");
        // The text around the list counts once, and only while a skill is in the prompt.
        expect(skillTotals(SKILLS, 323).cost).toBe(97 + 323);
        expect(skillTotals([SKILLS[2] ?? skill({}), SKILLS[4] ?? skill({})], 323).cost).toBe(0);
        expect(costSentence(323)).toContain("The text around the list (323) counts once");
        expect(headLine(skillTotals([]))).toBe("No skills yet");
        expect(characters(1)).toBe("1 character");
        expect(characters(12345)).toBe("12,345 characters");
        expect(costWords(SKILLS[4] ?? skill({}))).toBe("by command only");
        expect(costWords(skill({ cost: 1204 }))).toBe("1,204");
        expect(costWords(skill({ cost: 10, state: "not_loaded" }))).toBe("");
    });
});

describe("filters and groups", () => {
    it("searches the name and the description, and filters by state and source", () => {
        const names = (filter: Partial<typeof NO_FILTER>): string[] =>
            SKILLS.filter((entry) => matchesFilter(entry, { ...NO_FILTER, ...filter }))
                .map((entry) => entry.name);
        expect(names({ query: "RELEASE" })).toEqual(["release-notes"]);
        expect(names({ query: "extract" }))
            .toEqual(["pdf-tools", "sql-review", "atlas-map", "quiet"]);
        expect(names({ state: "off" })).toEqual(["sql-review"]);
        expect(names({ group: "package:0" })).toEqual(["atlas-map"]);
    });

    it("keeps an empty group without a filter and drops it with one", () => {
        const all = groupRows(RESPONSE, NO_FILTER);
        expect(all.map((row) => [row.group.id, row.skills.map((entry) => entry.name)])).toEqual([
            ["user", ["pdf-tools", "quiet", "release-notes", "sql-review"]],
            ["agents", []],
            ["package:0", ["atlas-map"]],
        ]);
        expect(groupLine(all[0]?.totals ?? skillTotals([]))).toBe("3 of 4 on · 77 characters");
        expect(groupLine(skillTotals([]))).toBe("no skills");
        const off = groupRows(RESPONSE, { ...NO_FILTER, state: "off" });
        expect(off.map((row) => row.group.id)).toEqual(["user"]);
        // The group's line counts its own skills, not the ones the filter left.
        expect(off[0]?.totals.all).toBe(4);
        expect(groupRows(RESPONSE, { ...NO_FILTER, group: "agents" })).toHaveLength(1);
        expect(shownLine(1, 5)).toBe("1 of 5 shown");
        expect(shownLine(5, 5)).toBeNull();
    });

    it("names a group by where it comes from", () => {
        expect(RESPONSE.groups.map(groupName)).toEqual(
            ["Your skills", "~/.agents/skills", "Package npm:@acme/pi-tools"],
        );
        const listed = { id: "listed:0", kind: "listed" as const, label: "../shared" };
        expect(groupName({ ...listed, path: "/s", note: null }))
            .toBe("Listed in pi's settings: ../shared");
    });
});

describe("one skill", () => {
    it("says the sizes and marks the scripts", () => {
        const files = [
            { path: "SKILL.md", kind: "file" as const, bytes: 900, target: null },
            { path: "scripts/run.sh", kind: "script" as const, bytes: 2048, target: null },
            { path: "data", kind: "link_outside" as const, bytes: 0, target: "/etc" },
        ];
        expect(filesLine(files, 2948)).toBe("3 files, 1 script, 2.9 KB");
        expect(files.map(fileKindWords))
            .toEqual(["", "script", "link that leaves the skill: /etc"]);
        expect([512, 2048, 3 * 1024 * 1024].map(fileSize)).toEqual(["512 B", "2.0 KB", "3.0 MB"]);
    });

    it("says where an added skill came from and if the source moved on", () => {
        const origin = {
            source: "https://github.com/acme/webshop-skills", path: "skills/csv-clean",
            commit: "0123456789abcdef", added: "2026-12-04T10:00:00.000Z",
        };
        expect(originLine(origin, null)).toBe(
            "From acme/webshop-skills, skills/csv-clean, commit 0123456, added 2026-12-04.",
        );
        expect(originLine(origin, true)).toContain("is different now");
        expect(sourceLabel("/tmp/repo.git")).toBe("/tmp/repo.git");
        expect(cacheLine({ id: "a", url: "u", label: "u", cache: null })).toBe("Not read yet");
        expect(cacheLine({
            id: "a", url: "u", label: "u",
            cache: { commit: "abcdef0123", fetched: "2026-12-04T10:00:00Z", skills: 1 },
        })).toBe("1 skill · commit abcdef0 · read 2026-12-04");
    });

    it("names exactly what a remove moves, and offers none for a package's skill", () => {
        const words = removeWords(SKILLS[0] ?? skill({}), "/home/.spinner/removed-skills");
        expect(words?.title).toBe("Remove pdf-tools?");
        expect(words?.body[0])
            .toBe("/cfg/skills/pdf-tools moves to /home/.spinner/removed-skills.");
        const link = removeWords(skill({ removal: "link", link_target: "/code/x" }), "/r");
        expect(link?.body.join(" ")).toContain("Only the link moves");
        expect(removeWords(SKILLS[3] ?? skill({}), "/r")).toBeNull();
    });

    it("says what a switch did and what a skill costs in the prompt", () => {
        expect(switchNotice("pdf-tools", false, null))
            .toBe("pdf-tools is off for every pi that starts from now.");
        expect(switchNotice("pdf-tools", true, "/cfg/settings.json.spinner-backup"))
            .toContain("before the page's first change: /cfg/settings.json.spinner-backup");
        expect(promptWords(skill({ cost: 166 })))
            .toBe("166 characters: name 9, description 28, path 30, markup 99");
        const quiet = skill({ disable_model_invocation: true });
        expect(promptWords(quiet)).toContain("pi leaves it out of the prompt");
        const agent = RESPONSE.agent_config;
        expect(agentCostWords(quiet, agent)).toBeNull();
        expect(agentCostWords(skill({ cost_differs_in_agent: false }), agent))
            .toBe("The same in a Spinner agent.");
        expect(agentCostWords(skill({}), agent)).toContain(
            "(/h/sessions/<session>/agents/<agent>/pi/idle-config): 41 more characters, plus",
        );
        expect(agentCostWords(skill({}), { ...agent, extra: -3 }))
            .toContain("3 fewer characters");
    });

    it("counts the scripts he opened", () => {
        const files = [
            { path: "SKILL.md", kind: "file" as const, bytes: 1, target: null },
            { path: "run.sh", kind: "script" as const, bytes: 1, target: null },
            { path: "scripts/a.py", kind: "script" as const, bytes: 1, target: null },
        ];
        expect(scriptsLine(files, new Set())).toBe("2 scripts, 0 opened");
        expect(scriptsLine(files, new Set(["SKILL.md", "run.sh"]))).toBe("2 scripts, 1 opened");
        expect(scriptsLine(files.slice(0, 2), new Set(["run.sh"]))).toBe("1 script, 1 opened");
        expect(scriptsLine(files.slice(0, 1), new Set())).toBe("no scripts");
    });

    it("says what differs, what an override moves and which ways a conflict has", () => {
        expect(diffLines({ added: ["a.md"], removed: [], changed: ["SKILL.md", "run.sh"] }))
            .toEqual(["Changed in the source: SKILL.md, run.sh", "New in the source: a.md"]);
        expect(diffLines({ added: [], removed: [], changed: [] }))
            .toEqual(["Its files are the same as the source's."]);
        const conflict = (
            effect: SkillConflict["effect"], replaceable: boolean,
        ): SkillConflict => ({
            skill: `id-${effect}`, name: "pdf-tools", path: `/x/${effect}`, place: "user", effect,
            replaceable, reason: "Why.",
        });
        const mine = conflictChoices([conflict("replace", true)]);
        expect(mine.replace.map((entry) => entry.skill)).toEqual(["id-replace"]);
        expect(mine.noOverride).toBeNull();
        const theirs = conflictChoices([conflict("shadows", false)]);
        expect(theirs.replace).toEqual([]);
        expect(theirs.switchOff).toHaveLength(1);
        expect(theirs.noOverride).toContain("is not in your skills directory");
        expect(conflictChoices([conflict("replace", false)]).noOverride)
            .toBe("/x/replace is not the page's to move. Add under another name.");
        const words = replaceWords("pdf-tools", ["/cfg/old"], "/cfg/new", "/r", false);
        expect(words.title).toBe("Replace pdf-tools?");
        expect(words.body.slice(0, 2)).toEqual([
            "/cfg/old moves to /r.", "The source's copy goes to /cfg/new.",
        ]);
        expect(replaceWords("x", ["/a"], "/a", "/r", true).button).toBe("Update");
        expect(addedNotice("x", [])).toBe("x is in your skills. pi loads it at its next start.");
        expect(addedNotice("x", ["/r/x-1"])).toContain("What it replaced is in /r/x-1");
        const update = { source: "s", label: "acme/webshop-skills", commit: "c" };
        expect(rowStateWords(skill({ update }))).toBe("on · newer");
        expect(rowStateWords(skill({ state: "off" }))).toBe("off");
    });

    it("says what a package carries", () => {
        expect(carriesLine({ skills: ["a", "b"], extensions: ["x"], prompts: [], themes: [] }))
            .toBe("2 skills, 1 extension");
        expect(carriesLine({ skills: [], extensions: [], prompts: [], themes: [] }))
            .toBe("nothing the page can read");
    });
});
