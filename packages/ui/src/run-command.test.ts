// Goal: a code block an agent wrote in the chat has `Run` when it is a command and only
// then, the shell is typed that command and Enter, it starts in the agent's place, and the
// command is handed to the terminal once. Method: the pure rules on plain strings, row by
// row; the chat's renderer on Markdown, for which blocks get the control and what the
// control is; and the terminals' store on a stand-in for `fetch`, for the input a new
// terminal is typed. Whose text has the control (not his own message, not a tool call's
// output) needs the sanitizer and so a DOM: the browser proof checks it.
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderChatMarkdownUnsafe, renderMarkdownUnsafe } from "./markdown.ts";
import {
    RUN_CHARS_MAX, RUN_CLICK_GAP_MS, RUN_FULL_TITLE, RUN_TITLE, commandOf, runPlace,
    runsOnClick, typedCommand,
} from "./run-command.ts";
import { terminals } from "./terminalStore.ts";

describe("the command of a code block", () => {
    it("is the text of a block in a shell's language, without the fence's last newline", () => {
        for (const lang of ["bash", "sh", "shell", "zsh"]) {
            expect(commandOf(lang, "pnpm -s build\n")).toBe("pnpm -s build");
        }
        expect(commandOf("Bash", "ls\n")).toBe("ls");
    });

    it("keeps every line of a block of several", () => {
        expect(commandOf("bash", "cd repos/api\npnpm test\n")).toBe("cd repos/api\npnpm test");
        expect(commandOf("sh", "if true; then\n    echo yes\nfi\n"))
            .toBe("if true; then\n    echo yes\nfi");
    });

    it("drops the `$ ` before a line of a console or a terminal block, and nothing else", () => {
        expect(commandOf("console", "$ ls -la\n")).toBe("ls -la");
        expect(commandOf("terminal", "$ cd web\n$ pnpm dev\n")).toBe("cd web\npnpm dev");
        expect(commandOf("console", "echo $ HOME\n")).toBe("echo $ HOME");
        expect(commandOf("console", "$HOME/bin/tool\n")).toBe("$HOME/bin/tool");
    });

    it("leaves a `$ ` where it stands in a shell's block", () => {
        expect(commandOf("bash", "$ ls\n")).toBe("$ ls");
    });

    it("is one line with no language, and not several", () => {
        expect(commandOf("", "bash ~/.spinner/sessions/s17/approve.sh\n"))
            .toBe("bash ~/.spinner/sessions/s17/approve.sh");
        expect(commandOf("", "first\nsecond\n")).toBeNull();
    });

    it("is none for a block in another language", () => {
        for (const lang of ["json", "ts", "sql", "yaml", "diff", "python", "text"]) {
            expect(commandOf(lang, "echo ran\n")).toBeNull();
        }
    });

    it("is none for an empty block", () => {
        expect(commandOf("bash", "")).toBeNull();
        expect(commandOf("", " \n")).toBeNull();
    });

    it("is none past 4000 characters", () => {
        expect(RUN_CHARS_MAX).toBe(4000);
        const most = `echo ${"a".repeat(RUN_CHARS_MAX - 5)}`;
        expect(commandOf("bash", `${most}\n`)).toBe(most);
        expect(commandOf("bash", `${most}a\n`)).toBeNull();
        expect(commandOf("", `${most}a\n`)).toBeNull();
    });
});

describe("what the shell is typed", () => {
    it("is the command and Enter", () => {
        expect(typedCommand("echo ran")).toBe("echo ran\r");
    });

    it("is each line of several with Enter after it", () => {
        expect(typedCommand("cd web\npnpm dev")).toBe("cd web\rpnpm dev\r");
    });
});

describe("where the shell starts", () => {
    const places = [{ where: "session" }, { where: "api" }, { where: "web" }];

    it("is the agent's worktree when a terminal can start there", () => {
        expect(runPlace("web", places)).toBe("web");
    });

    it("is the session for an agent without a worktree, or one that is no place", () => {
        expect(runPlace(undefined, places)).toBe("session");
        expect(runPlace("atlas", places)).toBe("session");
        expect(runPlace("web", [])).toBe("session");
    });
});

describe("the click that runs", () => {
    it("is the first one", () => {
        expect(runsOnClick(null, 5000)).toBe(true);
    });

    it("is not a second one within a second of it", () => {
        expect(RUN_CLICK_GAP_MS).toBe(1000);
        expect(runsOnClick(5000, 5000)).toBe(false);
        expect(runsOnClick(5000, 5999)).toBe(false);
        expect(runsOnClick(5000, 6000)).toBe(true);
    });
});

describe("the control in the chat's Markdown", () => {
    const can = { off: null };
    const control = `<button type="button" class="code-run" title="${RUN_TITLE}">`;

    it("stands in a wrap with a command's block, after it", () => {
        const text = "Run this:\n\n```bash\necho ran\n```\n";
        const html = renderChatMarkdownUnsafe(text, undefined, can);
        expect(html).toContain(
            '<div class="code-run-block"><pre class="code" data-lang="bash"><code class="hljs">',
        );
        expect(html).toContain(`</code></pre>${control}<svg`);
        expect(html).toContain("</svg>Run</button></div>\n");
    });

    it("has one line with no language, and no block in another language", () => {
        const text = "```\necho ran\n```\n\n```json\n{ \"a\": 1 }\n```\n\n```\none\ntwo\n```\n";
        const html = renderChatMarkdownUnsafe(text, undefined, can);
        expect(html.split(control)).toHaveLength(2);
        expect(html.indexOf(control)).toBeLessThan(html.indexOf("data-lang=\"json\""));
    });

    it("waits for the fence's closing line: a block that still streams has none", () => {
        const text = "Run this:\n\n```bash\necho ran\necho again\n```\n\nThen tell me.";
        const whole = text.indexOf("```\n\nThen") + 3;
        for (let length = 0; length <= text.length; length += 1) {
            const html = renderChatMarkdownUnsafe(text.slice(0, length), undefined, can);
            expect([length, html.includes(control)]).toEqual([length, length >= whole]);
        }
        const tilde = renderChatMarkdownUnsafe("~~~sh\nls\n", undefined, can);
        expect(tilde).toContain('<pre class="code" data-lang="sh">');
        expect(tilde).not.toContain(control);
    });

    it("has a closed block in a list and in a quote", () => {
        const listed = "1. First:\n\n   ```sh\n   ls\n   ```\n";
        const quoted = "> ```sh\n> ls\n> ```\n";
        expect(renderChatMarkdownUnsafe(listed, undefined, can)).toContain(control);
        expect(renderChatMarkdownUnsafe(quoted, undefined, can)).toContain(control);
    });

    it("names no command: its markup is the same for every block", () => {
        const html = renderChatMarkdownUnsafe("```sh\npnpm -s build\n```\n", undefined, can);
        const button = html.slice(html.indexOf("<button"), html.indexOf("</button>"));
        expect(button).not.toContain("pnpm");
    });

    it("is off with the reason as its title when no Terminal panel is left", () => {
        const off = { off: RUN_FULL_TITLE };
        const html = renderChatMarkdownUnsafe("```sh\nls\n```\n", undefined, off);
        expect(RUN_FULL_TITLE).toContain("All 16 Terminal panels are in use");
        expect(html).toContain(
            `<button type="button" class="code-run" title="${RUN_FULL_TITLE}" disabled>`,
        );
    });

    it("is not drawn where no terminal can open, nor in a document", () => {
        expect(renderChatMarkdownUnsafe("```bash\necho ran\n```\n")).not.toContain("code-run");
        expect(renderMarkdownUnsafe("```bash\necho ran\n```\n")).not.toContain("code-run");
    });
});

describe("the input a new terminal is typed", () => {
    const listUrl = "/sessions/s17/terminals";
    const info = (id: string) => ({ terminal: { id, slot: "terminal-2", where: "session" } });
    const list = () => new Response(JSON.stringify({ terminals: [], places: [], total: 0 }));

    afterEach(() => {
        terminals.select(undefined);
        vi.unstubAllGlobals();
    });

    /** `fetch` for one session: `post` answers the create; `onList` runs at each list. */
    function daemon(post: () => Response, onList: () => void = () => undefined): void {
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
            expect(url).toBe(listUrl);
            if (init?.method === "POST") {
                return Promise.resolve(post());
            }
            onList();
            return Promise.resolve(list());
        });
    }

    it("is handed out once for the terminal that started", async () => {
        daemon(() => new Response(JSON.stringify(info("a1")), { status: 201 }));
        terminals.select("s17");
        expect(await terminals.create("terminal-2", "session", "echo ran\r")).toBe("a1");
        expect(terminals.takeTyped("b2")).toBeNull();
        expect(terminals.takeTyped("a1")).toBe("echo ran\r");
        expect(terminals.takeTyped("a1")).toBeNull();
    });

    it("waits already when the list that brings the terminal's screen is read", async () => {
        const atList: (string | null)[] = [];
        let created = false;
        daemon(() => {
            created = true;
            return new Response(JSON.stringify(info("a1")), { status: 201 });
        }, () => {
            if (created) {
                atList.push(terminals.takeTyped("a1"));
            }
        });
        terminals.select("s17");
        await terminals.create("terminal-2", "session", "echo ran\r");
        expect(atList).toEqual(["echo ran\r"]);
    });

    it("is nothing for a shell that did not start", async () => {
        const refusal = { error: "This session already has 64 terminals. End one first." };
        daemon(() => new Response(JSON.stringify(refusal), { status: 409 }));
        terminals.select("s17");
        expect(await terminals.create("terminal-2", "session", "echo ran\r")).toBeNull();
        expect(terminals.takeTyped("a1")).toBeNull();
    });

    it("is nothing for a terminal started without one", async () => {
        daemon(() => new Response(JSON.stringify(info("a1")), { status: 201 }));
        terminals.select("s17");
        expect(await terminals.create("terminal-2")).toBe("a1");
        expect(terminals.takeTyped("a1")).toBeNull();
    });

    it("goes with the session he leaves", async () => {
        daemon(() => new Response(JSON.stringify(info("a1")), { status: 201 }));
        terminals.select("s17");
        await terminals.create("terminal-2", "session", "echo ran\r");
        terminals.select(undefined);
        expect(terminals.takeTyped("a1")).toBeNull();
    });
});
