import { describe, expect, it } from "vitest";

import type { InstalledSkill, SkillsResponse } from "@spinner/protocol";

import {
    cacheLine, carriesLine, characters, costWords, fileKindWords, filesLine, fileSize,
    firstLine, groupLine, groupName, groupRows, headLine, matchesFilter, NO_FILTER, originLine,
    promptWords, removeWords, shownLine, skillTotals, sourceLabel, stateWords, statusWords,
    switchNotice,
} from "./skills.ts";

function skill(over: Partial<InstalledSkill>): InstalledSkill {
    return {
        id: over.name ?? "id", group: "user", name: "pdf-tools",
        description: "Extract text from PDF files.", path: "/cfg/skills/pdf-tools",
        file: "/cfg/skills/pdf-tools/SKILL.md", state: "on", reason: null, cost: 37,
        disable_model_invocation: false, link_target: null, removal: "move",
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
        expect(promptWords(skill({ cost: 37 }))).toBe("37 characters (name and description)");
        expect(promptWords(skill({ disable_model_invocation: true })))
            .toContain("only /skill:name runs it");
    });

    it("says what a package carries", () => {
        expect(carriesLine({ skills: ["a", "b"], extensions: ["x"], prompts: [], themes: [] }))
            .toBe("2 skills, 1 extension");
        expect(carriesLine({ skills: [], extensions: [], prompts: [], themes: [] }))
            .toBe("nothing the page can read");
    });
});
