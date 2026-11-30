// Which words of a chat message are links to a session file. The rule is pure: the checks are
// on `sessionFileOf` and `filePieces`, and on the HTML the chat's renderer makes of a message.
import { describe, expect, it } from "vitest";

import { filePieces, sessionFileOf } from "./file-links.ts";
import { renderChatMarkdownUnsafe } from "./markdown.ts";

const SESSION = "/Users/op/.spinner/sessions/s039-evals";

describe("sessionFileOf", () => {
    it("takes a relative path under a directory where documents go", () => {
        const spec = "artifacts/specs/evals_and_metrics_pages_spec_2026-11-30.md";
        expect(sessionFileOf(spec, SESSION)).toBe(spec);
        expect(sessionFileOf("./artifacts/report.md", SESSION)).toBe("artifacts/report.md");
        expect(sessionFileOf("egm/design_draft.md", SESSION)).toBe("egm/design_draft.md");
        expect(sessionFileOf("design/brief.md", SESSION)).toBe("design/brief.md");
        expect(sessionFileOf("MISSION.md", SESSION)).toBe("MISSION.md");
        expect(sessionFileOf("`artifacts/a.png`", SESSION)).toBe("artifacts/a.png");
    });

    it("takes an absolute path under the session directory, whatever its first directory", () => {
        expect(sessionFileOf(`${SESSION}/artifacts/specs/x.md`, SESSION)).toBe(
            "artifacts/specs/x.md",
        );
        expect(sessionFileOf(`${SESSION}/notes/plan.md`, SESSION)).toBe("notes/plan.md");
    });

    it("leaves a repo path, another session's file and a directory as text", () => {
        for (const other of [
            "packages/ui/src/App.tsx",
            "src/artifacts/x.md",
            "README.md",
            "/Users/op/code/app/artifacts/x.md",
            "/Users/op/.spinner/sessions/s040-other/artifacts/x.md",
            "~/notes/x.md",
            "artifacts/specs",
            "artifacts/specs/",
            "",
        ]) {
            expect([other, sessionFileOf(other, SESSION)]).toEqual([other, null]);
        }
    });

    it("never names what the Files view does not serve, or a path that climbs out", () => {
        for (const hidden of [
            `${SESSION}/worktrees/backend/src/app.py`,
            `${SESSION}/agents/lead/pi/2026_lead.jsonl`,
            `${SESSION}/egm-runs/run-1/status.json`,
            "artifacts/../session.yaml",
            "artifacts/.hidden/x.md",
            `artifacts/${"a".repeat(400)}.md`,
        ]) {
            expect([hidden, sessionFileOf(hidden, SESSION)]).toEqual([hidden, null]);
        }
    });
});

describe("filePieces", () => {
    it("finds the path in a sentence and keeps the sentence's punctuation out of it", () => {
        const text = "Still waiting for your review: the spec, artifacts/specs/pages_spec.md.";
        expect(filePieces(text, SESSION)).toEqual([
            { text: "Still waiting for your review: the spec, ", file: null },
            { text: "artifacts/specs/pages_spec.md", file: "artifacts/specs/pages_spec.md" },
            { text: ".", file: null },
        ]);
    });

    it("finds several, and an absolute one; a text without one is one piece", () => {
        const text = `See (artifacts/a.md) and ${SESSION}/artifacts/b.md, not src/app.ts`;
        expect(filePieces(text, SESSION).filter((piece) => piece.file !== null)).toEqual([
            { text: "artifacts/a.md", file: "artifacts/a.md" },
            { text: `${SESSION}/artifacts/b.md`, file: "artifacts/b.md" },
        ]);
        expect(filePieces("nothing here", SESSION)).toEqual([{ text: "nothing here", file: null }]);
    });
});

describe("the chat's renderer", () => {
    const html = (text: string): string => renderChatMarkdownUnsafe(text, SESSION);
    const link = (file: string): string => `data-session-file="${file}"`;

    it("links a path in plain text, in backticks, and as a markdown link", () => {
        expect(html("Read artifacts/specs/x.md first.")).toContain(
            `<a href="#" class="file-link" ${link("artifacts/specs/x.md")}` +
                ' title="Open in Files">artifacts/specs/x.md</a> first.',
        );
        const coded = html("Read `artifacts/specs/x.md`.");
        expect(coded).toContain(`${link("artifacts/specs/x.md")} title="Open in Files"><code>`);
        const named = html("Read [the spec](artifacts/specs/x.md).");
        expect(named).toContain(`${link("artifacts/specs/x.md")}`);
        expect(named).toContain(">the spec</a>");
        // A link into the app does not open a browser tab.
        expect(named).not.toContain("target=");
    });

    it("leaves a web link, a repo path and a fenced block alone", () => {
        const web = html("See https://example.com/artifacts/x.md and src/app.ts.");
        expect(web).not.toContain("data-session-file");
        expect(web).toContain('target="_blank"');
        expect(html("```\nartifacts/specs/x.md\n```")).not.toContain("data-session-file");
        // Without a session the renderer links nothing.
        expect(renderChatMarkdownUnsafe("artifacts/specs/x.md")).not.toContain("file-link");
    });
});
