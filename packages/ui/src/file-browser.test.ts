// The file browser's pure half. Method: a flat listing, then the rows, the sort and the places.
import { describe, expect, it } from "vitest";
import type { SessionFileEntry } from "@spinner/protocol";

import {
    childCounts,
    childrenOf,
    compareRows,
    defaultPlace,
    arrowSelection,
    clampMenu,
    collapsedCrumbs,
    dragDropWhy,
    dropRefusal,
    emptyLine,
    folderReason,
    kindLabel,
    pathsToDrag,
    placeItems,
    placeTitle,
    rowAfterRemoval,
    rowsFor,
    selectGesture,
    selectRows,
    sortRows,
    spareName,
    restoreNote,
    trashConfirmLine,
    trashNote,
    trashTarget,
    UNDO_OFFER_MS,
    type BrowserRow,
    type Sort,
} from "./file-browser.ts";
import { viewerOf } from "./session-files.ts";

function entry(
    path: string,
    kind: "file" | "dir" = "file",
    bytes = 10,
    mtime = "2026-11-20T00:00:00.000Z",
): SessionFileEntry {
    return { path, kind, bytes, mtime };
}

const ENTRIES: SessionFileEntry[] = [
    entry("MISSION.md", "file", 20, "2026-11-01T00:00:00.000Z"),
    entry("agents", "dir"),
    entry("agents/lead", "dir"),
    entry("agents/lead/BRIEF.md", "file", 8),
    entry("artifacts", "dir"),
    entry("artifacts/a2.md", "file", 30, "2026-11-28T00:00:00.000Z"),
    entry("artifacts/a10.md", "file", 4000, "2026-11-30T00:00:00.000Z"),
    entry("artifacts/shot.png", "file", 900, "2026-11-29T00:00:00.000Z"),
    entry("artifacts/specs", "dir"),
    entry("artifacts/specs/plan.md", "file", 100, "2026-11-22T00:00:00.000Z"),
    entry("artifacts/rows.json", "file", 50),
    entry("design", "dir"),
    entry("design/button.html", "file", 70, "2026-11-21T00:00:00.000Z"),
    entry("inbox", "dir"),
    entry("notes.txt", "file", 4, "2026-11-19T00:00:00.000Z"),
];

function names(rows: readonly BrowserRow[]): string[] {
    return rows.map((row) => row.entry.path);
}

describe("file browser rows", () => {
    it("lists a folder's own entries and counts what each folder holds", () => {
        const folder = { kind: "folder" as const, path: "artifacts" };
        const counts = childCounts(ENTRIES);
        expect(names(rowsFor(ENTRIES, folder, "", counts))).toEqual([
                "artifacts/a2.md",
                "artifacts/a10.md",
                "artifacts/shot.png",
                "artifacts/specs",
                "artifacts/rows.json",
            ]);
        expect(childrenOf(ENTRIES, "").map((item) => item.path)).toContain("artifacts");
        expect(childCounts(ENTRIES).get("artifacts")).toBe(5);
        expect(childCounts(ENTRIES).get("")).toBe(6);
        const specs = rowsFor(ENTRIES, folder, "", counts)
            .find((row) => row.entry.path === "artifacts/specs");
        expect(specs).toMatchObject({ size: 1, sizeText: "1", kindLabel: "Folder" });
    });

    it("names kinds, and searches a folder flat", () => {
        expect(kindLabel("artifacts/a2.md", "file")).toBe("Markdown");
        expect(kindLabel("design/button.html", "file")).toBe("Web page");
        expect(kindLabel("artifacts/shot.png", "file")).toBe("Image");
        expect(kindLabel("artifacts/rows.json", "file")).toBe("JSON");
        expect(kindLabel("notes.txt", "file")).toBe("Text");
        expect(kindLabel("artifacts", "dir")).toBe("Folder");
        const found = rowsFor(
            ENTRIES, { kind: "folder", path: "artifacts" }, "plan", childCounts(ENTRIES),
        );
        expect(names(found)).toEqual(["artifacts/specs/plan.md"]);
        expect(found[0]?.folder).toBe("artifacts/specs");
    });

    it("sorts folders first, and names with their numbers", () => {
        const counts = childCounts(ENTRIES);
        const rows = rowsFor(ENTRIES, { kind: "folder", path: "artifacts" }, "", counts);
        const byName: Sort = { key: "name", dir: "asc" };
        expect(names(sortRows(rows, byName))).toEqual([
            "artifacts/specs",
            "artifacts/a2.md",
            "artifacts/a10.md",
            "artifacts/rows.json",
            "artifacts/shot.png",
        ]);
        const bySize: Sort = { key: "size", dir: "desc" };
        const sized = names(sortRows(rows, bySize));
        expect(sized[0]).toBe("artifacts/specs");
        expect(sized.slice(1)).toEqual([
            "artifacts/a10.md",
            "artifacts/shot.png",
            "artifacts/rows.json",
            "artifacts/a2.md",
        ]);
        const reversed = sortRows(rows, { key: "name", dir: "desc" });
        expect(reversed[0]?.entry.kind).toBe("dir");
        expect(compareRows(rows[0] as BrowserRow, rows[0] as BrowserRow, byName)).toBe(0);
    });

    it("opens on Recent when there is a document, and lists the places", () => {
        expect(defaultPlace(ENTRIES)).toEqual({ kind: "recent", path: "" });
        expect(defaultPlace([entry("MISSION.md")])).toEqual({ kind: "folder", path: "" });
        const places = placeItems(ENTRIES);
        expect(places.map((item) => item.label)).toEqual([
            "Recent", "Documents", "Comments", "Session folder", "artifacts", "design",
            "Spinner files",
        ]);
        // The Code root: one entry per repo with a worktree, under the session's own folders.
        const repos = ["web", "api"].map((key) => ({ key, worktree: `worktrees/${key}` }));
        expect(placeItems(ENTRIES, repos).map((item) => item.id)).toEqual([
            "recent", "documents", "comments", "folder:", "folder:artifacts", "folder:design",
            "code:web", "code:api", "plumbing",
        ]);
        expect(rowsFor(ENTRIES, { kind: "code", path: "web" }, "", childCounts(ENTRIES)))
            .toEqual([]);
        expect(places.find((item) => item.label === "artifacts")?.nested).toBe(true);
        expect(places.find((item) => item.label === "Spinner files")?.quiet).toBe(true);
        const recent = names(rowsFor(
            ENTRIES, { kind: "recent", path: "" }, "", childCounts(ENTRIES),
        ));
        expect(recent[0]).toBe("artifacts/a10.md");
        expect(recent).not.toContain("MISSION.md");
        expect(recent).not.toContain("notes.txt");
        const plumbing = names(rowsFor(
            ENTRIES, { kind: "plumbing", path: "" }, "", childCounts(ENTRIES),
        ));
        expect(plumbing).toEqual(["MISSION.md", "agents", "inbox"]);
    });

    it("selects one row, a range, and a spare name", () => {
        const order = ["a", "b", "c", "d"];
        const plain = selectRows(order, [], null, "b", "plain");
        expect(plain).toEqual({ selected: ["b"], anchor: "b" });
        const range = selectRows(order, plain.selected, plain.anchor, "d", "range");
        expect(range.selected).toEqual(["b", "c", "d"]);
        const toggle = selectRows(order, range.selected, "b", "c", "toggle");
        expect(toggle.selected).toEqual(["b", "d"]);
        expect(dropRefusal(["MISSION.md"], "artifacts")).toMatch(/keeps/);
        expect(dropRefusal(["artifacts/a.md"], "agents")).toMatch(/written into/);
        expect(dropRefusal(["artifacts/a.md"], "design")).toBeNull();
        const taken = new Set(["note.txt"]);
        expect(spareName("note.txt", taken)).toBe("note 2.txt");
        expect(spareName("fresh.txt", taken)).toBe("fresh.txt");
    });

    it("turns a modified click into a gesture and steps a single selection", () => {
        expect(selectGesture(true, true, false)).toBe("range");
        expect(selectGesture(false, true, false)).toBe("toggle");
        expect(selectGesture(false, false, true)).toBe("toggle");
        expect(selectGesture(false, false, false)).toBe("plain");
        const order = ["a", "b", "c"];
        expect(arrowSelection(order, "b", 1)).toBe("c");
        expect(arrowSelection(order, "a", -1)).toBe("a");
        expect(arrowSelection(order, null, 1)).toBe("a");
        expect(arrowSelection([], "a", 1)).toBeNull();
        expect(pathsToDrag(["a", "b"], "b")).toEqual(["a", "b"]);
        expect(pathsToDrag(["a"], "c")).toEqual(["c"]);
    });

    it("says why a drop or a new folder is refused, and what an empty place shows", () => {
        expect(dragDropWhy(["note.txt"], "agents", false)).toMatch(/written into/);
        expect(dragDropWhy(["note.txt"], "design", false)).toBe("");
        expect(dragDropWhy([], "agents", true)).toMatch(/written into/);
        expect(dragDropWhy([], "design", true)).toBe("");
        expect(folderReason({ kind: "recent", path: "" })).toBe("Open a folder first");
        expect(folderReason({ kind: "folder", path: "agents" })).toMatch(/written into/);
        expect(folderReason({ kind: "folder", path: "artifacts" })).toBeNull();
        expect(placeTitle({ kind: "plumbing", path: "" })).toBe("Spinner files");
        expect(emptyLine({ kind: "folder", path: "" }, true)).toEqual({
            title: "No files match.", hint: "",
        });
        expect(emptyLine({ kind: "folder", path: "artifacts" }, false)).toEqual({
            title: "This folder is empty.",
            hint: "Drop files here, or ask an agent to write here.",
        });
        expect(emptyLine({ kind: "recent", path: "" }, false).title).toBe(
            "The agents' documents will appear here.",
        );
        expect(emptyLine({ kind: "plumbing", path: "" }, false).title).toBe("Nothing here.");
    });

    it("names a file the way the reader opens it", () => {
        const rows: [string, string, string][] = [
            ["notes.md", "markdown", "Markdown"],
            ["page.html", "page", "Web page"],
            ["shot.png", "image", "Image"],
            ["tone.wav", "audio", "Audio"],
            ["clip.mp4", "video", "Video"],
            ["sheet.pdf", "pdf", "PDF"],
            ["mesh.glb", "model", "3D model"],
            ["pack.bin", "binary", "Binary"],
            ["rows.json", "text", "JSON"],
            ["rows.jsonl", "text", "JSON"],
            ["rows.csv", "text", "Data"],
            ["query.sql", "text", "Data"],
            ["run.log", "text", "Log"],
            ["main.py", "text", "Code"],
            ["notes.txt", "text", "Text"],
        ];
        expect(rows.map(([path]) => [path, viewerOf(path), kindLabel(path, "file")])).toEqual(rows);
        expect(kindLabel("artifacts", "dir")).toBe("Folder");
    });

    it("counts a trash, collapses a long path, and keeps a menu in the pane", () => {
        expect(trashNote(1)).toBe("Moved 1 item to the trash");
        expect(trashNote(2)).toBe("Moved 2 items to the trash");
        expect(restoreNote(1)).toBe("Restored 1 item");
        expect(restoreNote(3)).toBe("Restored 3 items");
        expect(UNDO_OFFER_MS).toBe(120_000);
        expect(trashTarget(["a.md", "b.md"], "a.md")).toEqual(["a.md", "b.md"]);
        expect(trashTarget(["a.md"], "b.md")).toEqual(["b.md"]);
        const kinds = new Map<string, "file" | "dir">([
            ["export-contract.md", "file"],
            ["dir/a.md", "file"],
            ["dir/b.md", "file"],
            ["c.png", "file"],
            ["shots", "dir"],
            ["notes", "dir"],
        ]);
        expect(trashConfirmLine(["export-contract.md"], kinds)).toBe("export-contract.md");
        expect(trashConfirmLine(["dir/a.md", "dir/b.md", "c.png"], kinds)).toBe(
            "3 items: a.md, b.md, c.png",
        );
        const many = [
            "a.md", "b.md", "c.png", "d.md", "e.md", "f.md",
            "g.md", "h.md", "i.md", "j.md", "shots", "notes",
        ];
        expect(trashConfirmLine(many, kinds)).toBe("12 items, including 2 folders");
        expect(trashConfirmLine(["a.md", "b.md", "c.md", "d.md", "e.md"], kinds)).toBe(
            "5 items",
        );
        const parts = ["a", "b", "c", "d"].map((label, index, all) => ({
            label,
            path: all.slice(0, index + 1).join("/"),
        }));
        expect(collapsedCrumbs(parts, 3).map((part) => part.label)).toEqual(["a", "…", "d"]);
        expect(collapsedCrumbs(parts.slice(0, 2), 4).map((part) => part.path)).toEqual(
            ["a", "a/b"],
        );
        expect(rowAfterRemoval(["a", "b", "c"], ["b"])).toBe("c");
        expect(rowAfterRemoval(["a", "b"], ["b"])).toBe("a");
        expect(rowAfterRemoval(["a"], ["a"])).toBeNull();
        const bounds = { left: 0, top: 0, right: 200, bottom: 100 };
        expect(clampMenu(180, 90, 80, 40, bounds, 8)).toEqual({ x: 112, y: 52 });
        expect(clampMenu(10, 10, 40, 20, bounds, 8)).toEqual({ x: 10, y: 10 });
    });
});
