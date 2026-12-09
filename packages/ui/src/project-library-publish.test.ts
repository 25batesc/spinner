// Goal: the pure publish helpers persist `{ repo, path }` per project, recover cleanly from
// corrupt storage or removed repos, format counts and Spinner-mention summaries, and gate
// the Publish action on preview readiness and blockers.
import { describe, expect, it } from "vitest";
import type { LibraryPublishPreviewResponse } from "@spinner/protocol";
import {
    canSubmitPublish,
    DEFAULT_PUBLISH_PATH,
    LIBRARY_PUBLISH_STORAGE_KEY,
    publishCountsLabel,
    publishMentionsSummary,
    readSavedPublishChoice,
    writeSavedPublishChoice,
} from "./project-library-publish.ts";

function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string): string | null => data.get(key) ?? null,
        setItem: (key: string, value: string): void => {
            data.set(key, value);
        },
    };
}

function samplePreview(
    over: Partial<LibraryPublishPreviewResponse> = {},
): LibraryPublishPreviewResponse {
    return {
        repo: "web",
        full_name: "acme/atlas-web",
        base: "main",
        path: "docs",
        add: ["notes.md"],
        update: [],
        remove: [],
        add_count: 1,
        update_count: 0,
        remove_count: 0,
        skipped_hidden: [],
        spinner_mentions: [],
        blockers: [],
        unchanged: false,
        ...over,
    };
}

describe("saved publish choices", () => {
    it("defaults to the first repo and docs, then remembers per-project choices", () => {
        const store = memoryStorage();
        expect(readSavedPublishChoice("atlas", ["web", "api"], store)).toEqual({
            repo: "web",
            path: DEFAULT_PUBLISH_PATH,
        });
        writeSavedPublishChoice("atlas", { repo: "api", path: "handbook/team/" }, store);
        writeSavedPublishChoice("other", { repo: "web", path: "wiki" }, store);

        expect(readSavedPublishChoice("atlas", ["web", "api"], store)).toEqual({
            repo: "api",
            path: "handbook/team",
        });
        expect(readSavedPublishChoice("other", ["web"], store)).toEqual({
            repo: "web",
            path: "wiki",
        });
    });

    it("falls back cleanly on removed repo, invalid path, or corrupt storage", () => {
        const removed = memoryStorage({
            [LIBRARY_PUBLISH_STORAGE_KEY]: JSON.stringify({
                atlas: { repo: "gone", path: "../bad" },
            }),
        });
        expect(readSavedPublishChoice("atlas", ["web", "api"], removed)).toEqual({
            repo: "web",
            path: "docs",
        });
        const corrupt = memoryStorage({ [LIBRARY_PUBLISH_STORAGE_KEY]: "{not-json" });
        expect(readSavedPublishChoice("atlas", ["web"], corrupt)).toEqual({
            repo: "web",
            path: "docs",
        });
    });
});

describe("formatting and publish gating", () => {
    it("formats counts and Spinner-mention summaries capped at 5 filenames", () => {
        expect(publishCountsLabel(0, 0, 0)).toBe("No changes");
        expect(publishCountsLabel(2, 1, 0)).toBe("2 added, 1 updated");
        expect(publishCountsLabel(1, 2, 3)).toBe("1 added, 2 updated, 3 removed");

        const one = publishMentionsSummary(["notes.md"]);
        expect(one.heading).toContain("1 file mentions Spinner or .spinner/");
        expect(one.shown).toEqual(["notes.md"]);
        expect(one.more).toBe(0);

        const many = publishMentionsSummary([
            "a.md", "b.md", "c.md", "d.md", "e.md", "f.md", "g.md",
        ]);
        expect(many.heading).toContain("7 files mention Spinner or .spinner/");
        expect(many.shown).toHaveLength(5);
        expect(many.more).toBe(2);
    });

    it("enables Publish only when loaded, changed, unblocked, and idle", () => {
        const ok = samplePreview();
        expect(canSubmitPublish(ok, null, false, false)).toBe(true);
        expect(canSubmitPublish(null, null, false, false)).toBe(false);
        expect(canSubmitPublish(ok, "bad path", false, false)).toBe(false);
        expect(canSubmitPublish(ok, null, true, false)).toBe(false);
        expect(canSubmitPublish(ok, null, false, true)).toBe(false);
        expect(canSubmitPublish(samplePreview({ unchanged: true }), null, false, false))
            .toBe(false);
        expect(canSubmitPublish(
            samplePreview({ blockers: ["Not in write_repos"] }),
            null,
            false,
            false,
        )).toBe(false);
        // Advisory Spinner mentions never block publishing.
        expect(canSubmitPublish(
            samplePreview({ spinner_mentions: ["notes.md"] }),
            null,
            false,
            false,
        )).toBe(true);
    });
});
