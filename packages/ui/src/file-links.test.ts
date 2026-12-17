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

    it("shows a path in plain text or in backticks as a file card, not as the path", () => {
        const card = (file: string, name: string, folder: string): string => (
            `<a href="#" class="file-card" ${link(file)} title="${file} · open in the Library">` +
            '<svg class="file-card-icon" viewBox="0 0 16 16" aria-hidden="true">' +
            '<path d="M4 2.5h5l3 3v8h-8zM9 2.5v3h3"></path></svg>' +
            `<span class="file-card-name">${name}</span>` +
            (folder === "" ? "" : `<span class="file-card-folder">${folder}</span>`) +
            "</a>"
        );
        const spec = card("artifacts/specs/x.md", "x.md", "artifacts/specs");
        expect(html("Read artifacts/specs/x.md first.")).toContain(`Read ${spec} first.`);
        expect(html("Read `artifacts/specs/x.md`.")).toContain(`Read ${spec}.`);
        expect(html("Read `artifacts/specs/x.md`.")).not.toContain("<code>");
        expect(html("See MISSION.md.")).toContain(card("MISSION.md", "MISSION.md", ""));
        // A name with markup in it is text on the card.
        expect(html("Read `artifacts/a<b>.md`.")).not.toContain("<b>");
    });

    it("opens a document of the plans library, named by its absolute path", () => {
        // What the lead of an older planning session wrote on 2026-12-01.
        const path = "/Users/op/.spinner/plans/s039-evals/evals-migration-ticket-review.md";
        const out = html(`The hand-off document is drafted: \`${path}\`.`);
        expect(out).toContain(link("plans/evals-migration-ticket-review.md"));
        expect(out).toContain('<span class="file-card-name">evals-migration-ticket-review.md');
        expect(out).toContain('<span class="file-card-folder">plans</span>');
        expect(out).not.toContain(">/Users/op/.spinner");
        // Another session's plans are not this session's files.
        expect(html("`/Users/op/.spinner/plans/s040-b/plan.md`")).not.toContain("file-card");
    });

    it("keeps the author's words on a markdown link to a session file", () => {
        const named = html("Read [the spec](artifacts/specs/x.md).");
        expect(named).toContain(`${link("artifacts/specs/x.md")}`);
        expect(named).toContain(">the spec</a>");
        // A link into the app does not open a browser tab.
        expect(named).not.toContain("target=");
    });

    it("shows an image that is a session file from the daemon, and leaves a web image", () => {
        const shot = html("![Outer Meadows](artifacts/outer-meadows/shots/trail.png)");
        const raw = "/sessions/s039-evals/files/raw?path=";
        expect(shot).toContain(`src="${raw}artifacts%2Fouter-meadows%2Fshots%2Ftrail.png"`);
        expect(shot).toContain('alt="Outer Meadows"');
        const whole = html(`![a](${SESSION}/artifacts/a%20b.png)`);
        expect(whole).toContain(`src="${raw}artifacts%2Fa%20b.png"`);
        const web = html("![w](https://example.com/a.png)");
        expect(web).toContain('src="https://example.com/a.png"');
        expect(html("![r](src/logo.png)")).toContain('src="src/logo.png"');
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
