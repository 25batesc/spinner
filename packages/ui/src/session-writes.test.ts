// Goal: a write the operator makes to a session is a change in it, whichever helper sends
// it, and nothing else is: not a read, not a write outside one session, not a write a panel
// sends by itself, and not a write the daemon refused. Method: the pure function on a
// method and a path, then the helpers themselves on a stand-in for `fetch`. And: a write is
// in flight from the moment a helper sends it until the daemon answers or the request fails,
// so the page is not loaded again under it (`new-build.ts`).
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchSessions, postAction, postAgent, sendJson } from "./events-client.ts";
import { pluginDelete, pluginPost } from "./plugin-kit.ts";
import {
    downloadSessionFile, moveSessionFiles, postPreviewLogin, retrySetup, saveSessionFile,
} from "./remote.ts";
import {
    changedSession, onSessionChange, reportWrite, writeInFlight,
} from "./session-writes.ts";

describe("the session a request changed", () => {
    const at = "/sessions/s17-refund-flow";

    it("is the session of each write he makes to it", () => {
        const writes: [string, string][] = [
            // A message, a steer and an answer to an agent; compact, resume, a model, a
            // thinking level, a stop.
            ["POST", `${at}/agents/lead/prompt`],
            ["POST", `${at}/agents/lead/steer`],
            ["POST", `${at}/agents/lead/answer`],
            ["POST", `${at}/agents/lead/compact`],
            ["POST", `${at}/agents/coder/resume`],
            ["POST", `${at}/agents/lead/model`],
            ["POST", `${at}/agents/lead/thinking`],
            ["POST", `${at}/agents/coder/abort`],
            ["POST", `${at}/agents`],
            ["PUT", `${at}/agents/lead/context`],
            // The stack and the project.
            ["POST", `${at}/up`],
            ["POST", `${at}/down`],
            ["POST", `${at}/attach`],
            ["POST", `${at}/setup/retry`],
            ["POST", `${at}/spend-limit`],
            // The pipeline's actions, with and without a query.
            ["POST", `${at}/approve?change=c4`],
            ["POST", `${at}/post?change=c4`],
            ["POST", `${at}/land`],
            ["POST", `${at}/pr`],
            ["PUT", `${at}/groups/g1/hold`],
            ["DELETE", `${at}/groups/g1/hold`],
            ["PUT", `${at}/groups/g1`],
            ["POST", `${at}/threads/t9/reply?change=c4`],
            // The files and the comments.
            ["PUT", `${at}/files/text`],
            ["POST", `${at}/files/move`],
            ["POST", `${at}/files/rename`],
            ["POST", `${at}/files/trash`],
            ["POST", `${at}/files/untrash`],
            ["POST", `${at}/files/folder`],
            ["POST", `${at}/files/put`],
            ["POST", `${at}/uploads`],
            ["POST", `${at}/attachments`],
            ["POST", `${at}/comments`],
            ["POST", `${at}/comments/c1/resolve`],
            // A plugin's own route.
            ["POST", `${at}/tracker/link`],
            ["DELETE", `${at}/tracker/link`],
        ];
        for (const [method, path] of writes) {
            expect(changedSession(method, path), `${method} ${path}`).toBe("s17-refund-flow");
        }
    });

    it("is none for the writes that are not a change of his", () => {
        const quiet = [
            // The preview's own request for a sign-in address.
            `${at}/services/web/login`,
            // A refresh that reads GitHub again.
            `${at}/threads/refresh`,
            // A file shown in the Finder or copied to Downloads.
            `${at}/files/reveal`,
            `${at}/files/download`,
            // The Terminal panel's shells.
            `${at}/terminals`,
            `${at}/terminals/t1`,
            `${at}/terminals/t1/slot`,
            // The Database panel's query box, which reads.
            `${at}/database/query`,
            // The Library's Code root: which paths exist, and a file opened in VS Code.
            `${at}/code/resolve`,
            `${at}/code/open`,
        ];
        for (const path of quiet) {
            expect(changedSession("POST", path), path).toBeUndefined();
        }
        expect(changedSession("DELETE", `${at}/terminals/t1`)).toBeUndefined();
        // A quiet name deeper in a path is not the quiet route.
        expect(changedSession("POST", `${at}/comments/refresh/resolve`)).toBe("s17-refund-flow");
        expect(changedSession("POST", `${at}/tracker/terminals`)).toBe("s17-refund-flow");
    });

    it("is none for a read", () => {
        for (const path of [`${at}/files`, `${at}/agents/lead/prompt`, `${at}/up`]) {
            expect(changedSession("GET", path), path).toBeUndefined();
            expect(changedSession("HEAD", path), path).toBeUndefined();
        }
    });

    it("is none for a path that is not under one session", () => {
        const others = [
            "/sessions", "/sessions/", "/sessions/extract", "/sessions/s17-refund-flow",
            "/sessions/s17-refund-flow/", "/sessions//up", "/poll", "/settings",
            "/models/refresh", "/projects/webshop/spec", "/archive/s17-refund-flow/restore",
            "/terminals", "sessions/s17-refund-flow/up", "/api/sessions/s17-refund-flow/up",
        ];
        for (const path of others) {
            expect(changedSession("POST", path), path).toBeUndefined();
        }
    });

    it("reads the dir as the helper wrote it: encoded or not, before a query", () => {
        expect(changedSession("POST", "/sessions/s%201/up")).toBe("s 1");
        expect(changedSession("POST", "/sessions/s1/up?change=%2F")).toBe("s1");
        expect(changedSession("POST", "/sessions/50%/up")).toBeUndefined();
    });
});

describe("the report of a write", () => {
    it("reaches every listener with the session's dir, until the listener stops", () => {
        const heard: string[] = [];
        const stop = onSessionChange((dir) => heard.push(dir));
        reportWrite("POST", "/sessions/a/up");
        reportWrite("POST", "/sessions/a/services/web/login");
        reportWrite("GET", "/sessions/a/up");
        reportWrite("POST", "/poll");
        reportWrite("PUT", "/sessions/b/files/text");
        stop();
        reportWrite("POST", "/sessions/c/up");
        expect(heard).toEqual(["a", "b"]);
    });
});

describe("the write helpers", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    /** Answers every request with `status`, and hears the changes while `run` runs. */
    async function heardWith(status: number, run: () => Promise<unknown>): Promise<string[]> {
        const answer = () => Promise.resolve(new Response("{\"job\":{},\"url\":\"\"}", { status }));
        vi.stubGlobal("fetch", answer);
        const heard: string[] = [];
        const stop = onSessionChange((dir) => heard.push(dir));
        await run().catch(() => undefined);
        stop();
        return heard;
    }

    const writes: [string, number, () => Promise<unknown>][] = [
        ["postAction", 202, () => postAction("/sessions/a/up")],
        ["postAgent", 200, () => postAgent("/sessions/a/agents/lead/prompt", { text: "go" })],
        ["sendJson", 200, () => sendJson("PUT", "/sessions/a/groups/g1", { title: "New" })],
        ["remote.ts `send`", 200, () => retrySetup("a")],
        ["remote.ts `send`, a file saved", 200, () => (
            saveSessionFile("a", { path: "notes.md", text: "x", mtime: "m" })
        )],
        ["remote.ts `postFile`", 200, () => moveSessionFiles("a", ["notes.md"], "docs")],
        ["the plugin kit's POST", 200, () => pluginPost("tracker", "a", "link", {})],
        ["the plugin kit's DELETE", 200, () => pluginDelete("tracker", "a", "link")],
    ];

    it("report the session once the daemon answered without refusing", async () => {
        for (const [name, status, run] of writes) {
            expect(await heardWith(status, run), name).toEqual(["a"]);
        }
    });

    it("report nothing for a write the daemon refused", async () => {
        for (const [name, , run] of writes) {
            expect(await heardWith(409, run), name).toEqual([]);
        }
        // `postAction` takes 202 only: another answer is not an accepted job.
        expect(await heardWith(200, () => postAction("/sessions/a/up"))).toEqual([]);
    });

    /** A request the test answers or fails when it chooses. */
    function unanswered() {
        let resolve: (response: Response) => void = () => undefined;
        let reject: (failure: Error) => void = () => undefined;
        const promise = new Promise<Response>((answer, fail) => {
            resolve = answer;
            reject = fail;
        });
        return { promise, resolve, reject };
    }

    it("hold their write in flight until the daemon answers, also a refusal", async () => {
        for (const [name, , run] of writes) {
            for (const status of [200, 202, 409]) {
                const asked = unanswered();
                vi.stubGlobal("fetch", () => asked.promise);
                expect(writeInFlight(), name).toBe(false);
                const done = run().catch(() => undefined);
                expect(writeInFlight(), name).toBe(true);
                asked.resolve(new Response("{\"job\":{},\"url\":\"\"}", { status }));
                await done;
                expect(writeInFlight(), name).toBe(false);
            }
        }
    });

    it("end their write when the request fails: the daemon went away under it", async () => {
        const asked = unanswered();
        vi.stubGlobal("fetch", () => asked.promise);
        const done = postAgent("/sessions/a/agents/lead/prompt", { text: "go" });
        expect(writeInFlight()).toBe(true);
        asked.reject(new TypeError("Failed to fetch"));
        await expect(done).rejects.toThrow("Failed to fetch");
        expect(writeInFlight()).toBe(false);
    });

    it("count two writes until both are answered, and no read", async () => {
        const first = unanswered();
        const second = unanswered();
        const answers = [first.promise, second.promise];
        vi.stubGlobal("fetch", () => answers.shift());
        const one = postAgent("/sessions/a/agents/lead/prompt", { text: "go" });
        const two = sendJson("PUT", "/sessions/a/groups/g1", { title: "New" });
        first.resolve(new Response("{}"));
        await one;
        expect(writeInFlight()).toBe(true);
        second.resolve(new Response("{}"));
        await two;
        expect(writeInFlight()).toBe(false);

        const read = unanswered();
        vi.stubGlobal("fetch", () => read.promise);
        const sessions = fetchSessions(new AbortController().signal);
        expect(writeInFlight()).toBe(false);
        read.resolve(new Response("{\"sessions\":[]}"));
        await sessions;
    });

    it("report nothing for a quiet write or a write outside a session", async () => {
        expect(await heardWith(200, () => postPreviewLogin("a", "web", "/"))).toEqual([]);
        expect(await heardWith(200, () => downloadSessionFile("a", "notes.md"))).toEqual([]);
        expect(await heardWith(202, () => postAction("/sessions", { text: "new" }))).toEqual([]);
        expect(await heardWith(200, () => postAgent("/poll", {}))).toEqual([]);
    });
});
