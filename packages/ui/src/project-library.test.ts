// Goal: the pure rules of the project library view, its routes, the New tab's entries,
// private library chat links, and quiet writes behave consistently for both in-repo and
// private libraries, and leave sessions without a library unchanged.
import { describe, expect, it } from "vitest";
import type { Comment, SessionFileEntry } from "@spinner/protocol";

import { placeItems } from "./file-browser.ts";
import { filePieces, privateLibraryFileOf } from "./file-links.ts";
import { allFileEntries, entryName, entryPanel, libraryFileEntries } from "./new-tab.ts";
import {
    libraryCommentsOn,
    libraryImageUrl,
    libraryPlaceLabel,
    libraryRawUrl,
    librarySiteUrl,
    librarySourceNotice,
    openLibraryCommentCounts,
    projectLibraryBase,
    projectLibraryHref,
    sessionLibraryBase,
    sessionLibraryHref,
} from "./project-library.ts";
import { formatRoute, parseRoute } from "./route.ts";
import { changedSession } from "./session-writes.ts";

const REPO_PLACE = { repo: "web", path: "docs" };
const PRIVATE_PLACE = { repo: null, path: "" };

function entry(
    path: string,
    kind: "file" | "dir",
    mtime = "2026-12-08T10:00:00Z",
): SessionFileEntry {
    return { path, kind, bytes: kind === "file" ? 120 : 0, mtime };
}

function libComment(
    id: string,
    repo: string | null,
    path: string,
    state: Comment["state"] = "open",
    line: number | null = 5,
): Comment {
    return {
        id,
        agent: "lead",
        anchor: { kind: "library", repo, path, quote: "text", heading: "Intro", line },
        messages: [{ author: "operator", text: "Fix this.", created: "2026-12-08T10:00:00Z" }],
        state,
        waiting_on: "agent",
        created: "2026-12-08T10:00:00Z",
        updated: "2026-12-08T10:00:00Z",
    };
}

describe("project-library pure helpers", () => {
    it("builds raw, site, and image URLs under session and project bases", () => {
        const base = sessionLibraryBase("s17-refund");
        expect(base).toBe("/sessions/s17-refund/library");
        expect(projectLibraryBase("webshop")).toBe("/projects/webshop/library");
        expect(libraryRawUrl(base, "guides/a b.png"))
            .toBe("/sessions/s17-refund/library/raw?path=guides%2Fa%20b.png");
        expect(librarySiteUrl(base, "runbook.html", "abc123"))
            .toBe("/sessions/s17-refund/library/site/abc123/runbook.html");
        expect(libraryImageUrl(base, "diagram.png", "abc123"))
            .toBe("/sessions/s17-refund/library/raw?path=diagram.png");
        expect(libraryImageUrl(base, "diagram.svg", "abc123"))
            .toBe("/sessions/s17-refund/library/site/abc123/diagram.svg");
    });

    it("formats labels and main-checkout notice", () => {
        expect(libraryPlaceLabel(REPO_PLACE)).toBe("docs/ of web");
        expect(libraryPlaceLabel(PRIVATE_PLACE)).toBe("Private library");
        expect(librarySourceNotice({ repo: "web", source: "worktree" })).toBe("");
        expect(librarySourceNotice({ repo: null, source: "private" })).toBe("");
        expect(librarySourceNotice({ repo: "web", source: "main" }))
            .toContain("main checkout of web");
    });

    it("filters and counts library comments per document", () => {
        const comments = [
            libComment("c1", "web", "docs/architecture.md", "open", 12),
            libComment("c2", "web", "docs/architecture.md", "open", 3),
            libComment("c3", "web", "docs/architecture.md", "resolved", 1),
            libComment("c4", "web", "docs/diagrams.md", "open", 4),
            libComment("c5", null, "notes.md", "open", 2),
        ];
        expect(libraryCommentsOn(comments, REPO_PLACE, "architecture.md").map((c) => c.id))
            .toEqual(["c2", "c1", "c3"]);
        expect(openLibraryCommentCounts(comments, REPO_PLACE))
            .toEqual({ "architecture.md": 2, "diagrams.md": 1 });
        expect(openLibraryCommentCounts(comments, PRIVATE_PLACE)).toEqual({ "notes.md": 1 });
    });

    it("round-trips session and project library routes", () => {
        const sRoot = sessionLibraryHref("s17-refund", "");
        expect(sRoot).toBe("#/s/s17-refund/library/");
        expect(parseRoute(sRoot)).toEqual({
            show: "session", dir: "s17-refund", open: { kind: "library", path: "" },
        });
        const sDoc = sessionLibraryHref("s17-refund", "guides/setup.md");
        expect(sDoc).toBe("#/s/s17-refund/library/guides/setup.md");
        expect(formatRoute(parseRoute(sDoc))).toBe(sDoc);

        const pDoc = projectLibraryHref("webshop", "architecture.md");
        expect(pDoc).toBe("#/projects/webshop/library/architecture.md");
        expect(parseRoute(pDoc)).toEqual({
            show: "page",
            page: { tab: "projects", project: "webshop", library: "architecture.md" },
        });
        expect(formatRoute(parseRoute(pDoc))).toBe(pDoc);
    });

    it("adds the Project place only when a library is present", () => {
        const none = placeItems([], [{ key: "web", worktree: "worktrees/web" }]);
        expect(none.some((item) => item.place.kind === "project")).toBe(false);
        const withLib = placeItems([], [{ key: "web", worktree: "worktrees/web" }], REPO_PLACE);
        expect(withLib.find((item) => item.place.kind === "project")?.label).toBe("docs/ of web");
    });

    it("includes library documents in New tab entries and keeps reveal/download quiet", () => {
        const libEntries = libraryFileEntries(
            [entry("architecture.md", "file", "2026-12-08T12:00:00Z"), entry("guides", "dir")],
            REPO_PLACE,
        );
        expect(libEntries).toHaveLength(1);
        expect(libEntries[0]?.folder).toBe("Project");
        expect(entryPanel(libEntries[0]!)).toBe("library");
        expect(entryName(libEntries[0]!)).toContain("architecture.md");
        const merged = allFileEntries([], libEntries);
        expect(merged).toHaveLength(1);

        expect(changedSession("POST", "/sessions/s17/library/reveal")).toBeUndefined();
        expect(changedSession("POST", "/sessions/s17/library/download")).toBeUndefined();
    });

    it("links absolute private library paths in chat and refuses hidden or escaping ones", () => {
        const libRoot = "/home/fixture/.spinner/library/atlas";
        expect(privateLibraryFileOf(`${libRoot}/notes.md`, libRoot)).toBe("notes.md");
        expect(privateLibraryFileOf(`${libRoot}/.env`, libRoot)).toBeNull();
        expect(privateLibraryFileOf(`${libRoot}/../secret.md`, libRoot)).toBeNull();
        const pieces = filePieces(
            `Read ${libRoot}/notes.md for context.`,
            "/home/fixture/.spinner/sessions/s227",
            libRoot,
        );
        expect(pieces.some((piece) => piece.library === "notes.md")).toBe(true);
    });
});
