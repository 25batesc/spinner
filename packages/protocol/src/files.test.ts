// Goal: the Files view and the daemon agree on which session paths Spinner keeps by name.
// Method: the pure rule, one path at a time, including a child and a neighbour of each.
import { describe, expect, it } from "vitest";
import {
    session_file_fixed,
    session_file_sealed,
    session_file_trash_restore,
} from "./files.js";

describe("session_file_trash_restore", () => {
    it("reads the path a stamp recorded, and nothing else", () => {
        expect(session_file_trash_restore(".trash/2026-12-01T000000.000Z/a.md")).toBe("a.md");
        const nested = ".trash/2026-12-01T000000.000Z-2/artifacts/specs/note.txt";
        expect(session_file_trash_restore(nested)).toBe("artifacts/specs/note.txt");
        expect(session_file_trash_restore("artifacts/a.md")).toBeNull();
        expect(session_file_trash_restore(".trash/stamp")).toBeNull();
        expect(session_file_trash_restore(".trash/stamp/../a.md")).toBeNull();
        expect(session_file_trash_restore(".trash/.hidden/a.md")).toBeNull();
        expect(session_file_trash_restore(".trash/stamp/a.md\0")).toBeNull();
    });
});

describe("session_file_fixed", () => {
    it("keeps the files and folders Spinner names, and not the documents beside them", () => {
        const fixed = [
            "MISSION.md",
            "AGENTS.md",
            "session.yaml",
            "agents",
            "agents/lead/BRIEF.md",
            "inbox",
            "inbox/note.md",
            "threads",
            "threads/review.md",
            "skills",
            "skills/egm/SKILL.md",
            "stack",
            "stack/compose.yaml",
            "artifacts/comments",
            "artifacts/comments/c1.json",
            "artifacts/uploads",
            "artifacts/uploads/a.png",
            "artifacts",
            "design",
            "worktrees",
            "worktrees/app/README.md",
            "egm-runs",
            "log",
            "log/web.log",
            "diff",
        ];
        for (const path of fixed) {
            expect([path, session_file_fixed(path)]).toEqual([path, true]);
        }
        const open = [
            "",
            "egm/concepts_brief.md",
            "artifacts/team-writeup.md",
            "artifacts/specs",
            "design/export-button.md",
            "notes.md",
        ];
        for (const path of open) {
            expect([path, session_file_fixed(path)]).toEqual([path, false]);
        }
    });

    it("seals the directories Spinner owns, and leaves artifacts and design open", () => {
        expect(session_file_sealed("")).toBe(false);
        expect(session_file_sealed("artifacts")).toBe(false);
        expect(session_file_sealed("design")).toBe(false);
        expect(session_file_sealed("artifacts/specs")).toBe(false);
        expect(session_file_sealed("agents")).toBe(true);
        expect(session_file_sealed("agents/lead")).toBe(true);
        expect(session_file_sealed("artifacts/comments")).toBe(true);
        expect(session_file_sealed("artifacts/uploads/a.png")).toBe(true);
        expect(session_file_sealed("inbox")).toBe(true);
        expect(session_file_sealed("MISSION.md")).toBe(true);
        expect(session_file_sealed("worktrees")).toBe(true);
        expect(session_file_sealed("log")).toBe(true);
    });
});
