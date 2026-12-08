// Goal: the texts an agent and the operator read about a preview comment carry the whole
// place, keep secrets out of URLs, and name the oldest comment waiting on the operator.
// Method: build comments by hand and check the helpers' output line by line.
import { describe, expect, it } from "vitest";
import {
    comment_prompt_text,
    comment_reply_text,
    comment_where,
    comments_needs_human,
    comments_review_prompt_text,
    comments_waiting_on_operator,
    quote_line,
    redact_url,
    sort_draft_comments,
    type Comment,
    type PreviewAnchor,
} from "./comments.js";

const ANCHOR: PreviewAnchor = {
    kind: "preview",
    service: "admin",
    url: "http://admin.s17.localhost/refunds?tab=2",
    selector: "#queue > li:nth-of-type(2)",
    text: "Refund 41",
    component: "RefundRow",
    source: "src/RefundQueue.tsx:41:7",
    rect: { x: 10, y: 20, width: 300, height: 40 },
    screenshot: "artifacts/comments/shot-20261109-160000-abcdef.png",
    console_errors: ["TypeError: x is undefined\n    at RefundRow"],
};

function comment(overrides: Partial<Comment> = {}): Comment {
    return {
        id: "c3",
        agent: "lead",
        anchor: ANCHOR,
        messages: [{ author: "operator", text: "Make the amount bold.", created: "t1" }],
        state: "open",
        waiting_on: "agent",
        created: "2026-11-09T16:00:00.000Z",
        updated: "2026-11-09T16:00:00.000Z",
        ...overrides,
    };
}

const DOC: Comment["anchor"] = {
    kind: "doc",
    path: "egm/design_draft.md",
    quote: "The poller reads every session",
    heading: "Overview",
    line: 12,
};

describe("a comment on a session file", () => {
    it("tells the agent the file, the line, the heading and the selected text", () => {
        const text = comment_prompt_text(comment({ anchor: DOC }), "/s/egm/design_draft.md");
        expect(text.split("\n")).toEqual([
            "Doc comment c3 from operator on egm/design_draft.md · Overview:",
            "",
            "Make the amount bold.",
            "",
            "Where:",
            "- file: /s/egm/design_draft.md",
            "- line: 12",
            "- under the heading: Overview",
            '- the selected text: "The poller reads every session"',
            "",
            "Answer with comment_reply c3. When the change is made, " +
                "comment_suggest_resolve c3; the operator resolves.",
        ]);
        // A comment on the whole file, above the first heading, with no line.
        const whole = comment({ anchor: { ...DOC, quote: "", heading: null, line: null } });
        expect(comment_prompt_text(whole, null).split("\n").slice(0, 7)).toEqual([
            "Doc comment c3 from operator on egm/design_draft.md:",
            "",
            "Make the amount bold.",
            "",
            "Where:",
            "- file: egm/design_draft.md",
            "- about: the whole file",
        ]);
        const reply = { author: "operator", text: "Shorter.", created: "t2" };
        expect(comment_reply_text(comment({ anchor: DOC }), reply)).toMatch(
            /^operator replied on doc comment c3 \(egm\/design_draft\.md · Overview\):/,
        );
        const where = "egm/design_draft.md · Overview";
        expect(comments_needs_human([{ id: "c3", where, kind: "doc" }])).toBe(
            "answer doc comment c3 on egm/design_draft.md · Overview",
        );
    });

    it("finds the line of the selected text in the source", () => {
        const source = "# Title\n\n## Overview\n\nThe **poller** reads every session.\nNext.\n";
        expect(quote_line(source, "## Overview")).toBe(3);
        expect(quote_line(source, "Next.\nand more")).toBe(6);
        expect(quote_line(source, "The")).toBeNull();
        expect(quote_line(source, "reads every session.")).toBe(5);
        // The rendered text lost the `**`; nothing in the source starts like it.
        expect(quote_line(source, "The poller reads every session.")).toBeNull();
        expect(quote_line(source, "")).toBeNull();
        expect(quote_line(source, "not in the file at all")).toBeNull();
    });
});

describe("a comment on lines of code", () => {
    const code: Comment = {
        id: "c9",
        agent: "lead",
        anchor: {
            kind: "code",
            repo: "web",
            path: "src/domain/world/tile.ts",
            first: 12,
            last: 20,
            quote: "export function tile() {\n    return 1;\n}",
            commit: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
            dirty: true,
        },
        messages: [{ author: "operator", text: "Name the unit.", created: "2026-12-07T10:00:00Z" }],
        state: "open",
        waiting_on: "agent",
        created: "2026-12-07T10:00:00Z",
        updated: "2026-12-07T10:00:00Z",
    };

    it("tells the agent the repo, the file, the lines, their version and the quote", () => {
        const absolute = "/home/s/worktrees/web/src/domain/world/tile.ts";
        expect(comment_prompt_text(code, absolute).split("\n")).toEqual([
            "Code comment c9 from operator on web src/domain/world/tile.ts:12-20:",
            "",
            "Name the unit.",
            "",
            "Where:",
            "- repo: web",
            `- file: ${absolute}`,
            "- lines: src/domain/world/tile.ts:12-20 (as of commit " +
                "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567, and the file had uncommitted changes)",
            '- the selected lines: "export function tile() {\\n    return 1;\\n}"',
            "",
            "Answer with comment_reply c9. When the change is made, " +
                "comment_suggest_resolve c9; the operator resolves.",
        ]);
    });

    it("names one line without a range, and a waiting code comment by its noun", () => {
        const one = { ...code.anchor, last: 12 };
        expect(comment_where(one)).toBe("web src/domain/world/tile.ts:12");
        expect(comments_needs_human([{ id: "c9", where: comment_where(one), kind: "code" }]))
            .toBe("answer code comment c9 on web src/domain/world/tile.ts:12");
    });
});

describe("a comment on a document of the project library", () => {
    const library: Comment["anchor"] = {
        kind: "library",
        repo: "web",
        path: "docs/design.md",
        quote: "A turn is one move of every unit",
        heading: "Turns",
        line: 14,
    };

    it("tells the agent the repo, the path, the file and the quoted passage", () => {
        const absolute = "/home/s/worktrees/web/docs/design.md";
        const text = comment_prompt_text(comment({ anchor: library }), absolute);
        expect(text.split("\n")).toEqual([
            "Library comment c3 from operator on web docs/design.md · Turns:",
            "",
            "Make the amount bold.",
            "",
            "Where:",
            "- repo: web",
            "- path: docs/design.md",
            `- file: ${absolute}`,
            "- line: 14",
            "- under the heading: Turns",
            '- the selected text: "A turn is one move of every unit"',
            "",
            "Answer with comment_reply c3. When the change is made, " +
                "comment_suggest_resolve c3; the operator resolves.",
        ]);
    });

    it("names a private library without a repo, and a waiting comment by its noun", () => {
        const anchor = { ...library, repo: null, path: "bible.md", heading: null, line: null };
        const text = comment_prompt_text(comment({ anchor }), "/home/library/arena/bible.md");
        expect(text.split("\n").slice(4, 7)).toEqual([
            "Where:",
            "- project library: private, in Spinner's home",
            "- file: /home/library/arena/bible.md",
        ]);
        expect(comment_where(anchor)).toBe("project library bible.md");
        const waiting = [{ id: "c3", where: comment_where(library), kind: "library" as const }];
        expect(comments_needs_human(waiting))
            .toBe("answer library comment c3 on web docs/design.md · Turns");
    });
});

describe("redact_url", () => {
    it("replaces secret-looking query values and keeps the rest", () => {
        const url = "http://a.localhost/x?tab=2&access_token=abc123&apiKey=k&code=9";
        const out = new URL(redact_url(url));
        expect(out.searchParams.get("tab")).toBe("2");
        expect(out.searchParams.get("access_token")).toBe("[redacted]");
        expect(out.searchParams.get("apiKey")).toBe("[redacted]");
        expect(out.searchParams.get("code")).toBe("[redacted]");
    });

    it("returns a URL without secrets, or one that does not parse, unchanged", () => {
        expect(redact_url("http://a.localhost/x?tab=2")).toBe("http://a.localhost/x?tab=2");
        expect(redact_url("not a url")).toBe("not a url");
    });
});

describe("comment_prompt_text", () => {
    it("carries the text, every part of the place, the screenshot and what to do", () => {
        const text = comment_prompt_text(comment(), "/s/artifacts/comments/shot.png");
        expect(text.split("\n")).toEqual([
            "Preview comment c3 from operator on admin /refunds?tab=2 · RefundRow:",
            "",
            "Make the amount bold.",
            "",
            "Where:",
            "- service: admin",
            "- url: http://admin.s17.localhost/refunds?tab=2",
            "- selector: #queue > li:nth-of-type(2)",
            '- element text: "Refund 41"',
            "- component: RefundRow",
            "- source: src/RefundQueue.tsx:41:7",
            "- area: x 10, y 20, 300×40 CSS px",
            "- screenshot: /s/artifacts/comments/shot.png (attached as an image)",
            "- console errors since the previous freeze (1):",
            "  - TypeError: x is undefined at RefundRow",
            "",
            "Answer with comment_reply c3. When the change is made, comment_suggest_resolve c3; " +
                "the operator resolves.",
        ]);
    });

    it("says the whole page and no errors for a page comment without a pick", () => {
        const anchor: PreviewAnchor = {
            ...ANCHOR,
            selector: null,
            text: null,
            component: null,
            source: null,
            rect: null,
            console_errors: [],
        };
        const text = comment_prompt_text(comment({ anchor }), null);
        expect(text).toContain("- area: the whole page");
        expect(text).toContain("- console errors since the previous freeze: none");
        expect(text).not.toContain("selector");
        expect(text).not.toContain("screenshot");
    });

    it("refuses a comment without a message", () => {
        expect(() => comment_prompt_text(comment({ messages: [] }), null)).toThrow(/no message/);
    });
});

describe("the operator's side", () => {
    it("names the reply's author and the tool to answer with", () => {
        const reply = { author: "operator", text: "Bolder.", created: "t2" };
        expect(comment_reply_text(comment(), reply)).toBe(
            "operator replied on preview comment c3 (admin /refunds?tab=2 · RefundRow):\n\n" +
                "Bolder.\n\nRead the thread with comments_list; answer with comment_reply c3.",
        );
    });

    it("lists only unresolved sent comments waiting on the operator, oldest first", () => {
        const comments = [
            comment({ id: "c5", waiting_on: "operator", created: "2026-11-09T17:00:00Z" }),
            comment({ id: "c4", waiting_on: "agent" }),
            comment({ id: "c3", waiting_on: "none", state: "draft" }),
            comment({ id: "c6", waiting_on: "operator", state: "draft" }),
            comment({ id: "c2", waiting_on: "operator", state: "resolved" }),
            comment({ id: "c1", waiting_on: "operator", state: "suggested" }),
        ];
        expect(comments_waiting_on_operator(comments).map((c) => c.id)).toEqual(["c1", "c5"]);
    });

    it("sorts drafts in document order: by file, then by place in the file", () => {
        const c1 = comment({
            id: "c1",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "b.md", line: 20, heading: "Late" },
        });
        const c2 = comment({
            id: "c2",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "a.md", line: 30, heading: "Bottom" },
        });
        const c3 = comment({
            id: "c3",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "a.md", line: 5, heading: "Top" },
        });
        const c4 = comment({
            id: "c4",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "a.md", quote: "", line: null, heading: null },
        });
        const c5 = comment({
            id: "c5",
            state: "draft",
            waiting_on: "none",
            anchor: {
                kind: "code", repo: "web", path: "src/a.ts", first: 12, last: 15,
                quote: "x", commit: null, dirty: false,
            },
        });
        const c6 = comment({
            id: "c6",
            state: "draft",
            waiting_on: "none",
            anchor: {
                kind: "code", repo: "web", path: "src/a.ts", first: 3, last: 4,
                quote: "y", commit: null, dirty: false,
            },
        });
        expect(sort_draft_comments([c1, c2, c5, c3, c6, c4]).map((c) => c.id)).toEqual([
            "c4", "c3", "c2", "c1", "c6", "c5",
        ]);
    });

    it("formats one compact batch message with optional note and chunked header", () => {
        const c1 = comment({
            id: "c1",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "spec.md", line: 5, heading: "Goals" },
            messages: [{ author: "operator", text: "Tighten goal one.", created: "t1" }],
        });
        const c2 = comment({
            id: "c2",
            state: "draft",
            waiting_on: "none",
            anchor: { ...DOC, path: "spec.md", line: 22, heading: "Risks" },
            messages: [{ author: "operator", text: "Add timeout.", created: "t2" }],
        });
        const text = comments_review_prompt_text(
            [
                { comment: c1, absolute: "/s/spec.md" },
                { comment: c2, absolute: "/s/spec.md" },
            ],
            { note: "Read both before editing." },
        );
        expect(text.split("\n")).toEqual([
            "Review: 2 comments from operator. Read all of them together before changing anything.",
            "",
            "Note: Read both before editing.",
            "",
            "1. Doc comment c1 on spec.md · Goals:",
            "- file: /s/spec.md",
            "- line: 5",
            "- under the heading: Goals",
            '- the selected text: "The poller reads every session"',
            "",
            "Tighten goal one.",
            "",
            "2. Doc comment c2 on spec.md · Risks:",
            "- file: /s/spec.md",
            "- line: 22",
            "- under the heading: Risks",
            '- the selected text: "The poller reads every session"',
            "",
            "Add timeout.",
            "",
            "Answer each with comment_reply <id>. When a change is made, " +
                "comment_suggest_resolve <id>; the operator resolves.",
        ]);
        // The rule is stated once, not repeated per comment.
        expect(text.match(/comment_suggest_resolve/g)?.length).toBe(1);

        const chunked = comments_review_prompt_text(
            [{ comment: c1, absolute: "/s/spec.md" }],
            { part: 1, total_parts: 2, total_count: 35 },
        );
        expect(chunked.split("\n")[0]).toBe(
            "Review (part 1 of 2, 1 of 35 comments) from operator. " +
                "Read all of them together before changing anything.",
        );
        expect(() => comments_review_prompt_text([])).toThrow(/at least one/);
    });

    it("names the oldest waiting comment and counts the rest", () => {
        const where = comment_where(ANCHOR);
        expect(comments_needs_human([{ id: "c1", where }])).toBe(
            "answer preview comment c1 on admin /refunds?tab=2 · RefundRow",
        );
        expect(comments_needs_human([{ id: "c1", where }, { id: "c5", where }])).toBe(
            "answer preview comment c1 on admin /refunds?tab=2 · RefundRow and 1 more",
        );
        expect(() => comments_needs_human([])).toThrow();
    });
});
