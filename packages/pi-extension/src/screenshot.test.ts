// Goal: every agent has `screenshot`, its answer holds the saved file's path, what the page
// said and the picture itself, the text is enough when the picture cannot be in the answer,
// a refusal reads as the daemon's sentence alone, and the prompt lines about looking stay
// within the characters the operator pays for. Method: the factory with a fake `pi` that
// records registrations, and a fake daemon (`node:http`) that records the call and answers
// a `ShotResponse` or a refusal.
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    EXTENSION_MANIFEST,
    SHOT_INLINE_BYTES_MAX,
    type ShotRequest,
    type ShotResponse,
} from "@spinner/protocol";
import { read_env } from "./env.js";
import { register } from "./index.js";
import type { ExtensionAPI, ToolDefinition, ToolExecuteContext, ToolResult } from "./pi-api.js";
import {
    LEAD_LOOK_LINES,
    LOOK_LINES,
    load_session_files,
    render_prompt_section,
} from "./prompt.js";
import { SHOT_REQUEST_TIMEOUT_MS } from "./tools-shots.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");
const FILE = "artifacts/shots/20261204/153012-alpha-file-page-1440-dark.png";

const SHOT: ShotResponse = {
    file: FILE,
    url: "file:///home/s1/artifacts/page.html",
    title: "Webshop",
    width: 1440,
    height: 900,
    scale: 2,
    theme: "dark",
    bytes: 187_400,
    console_errors: [],
    notes: [],
    png: PNG,
};

let session_dir: string;
let server: Server;
let daemon_url: string;
let calls: { path: string; body: ShotRequest }[];
/** What the fake daemon answers next. */
let reply: { status: number; body: ShotResponse | { error: string } };

function tools_of(role: "worker" | "lead"): Map<string, ToolDefinition> {
    const tools = new Map<string, ToolDefinition>();
    const pi: ExtensionAPI = {
        registerTool: (tool) => tools.set(tool.name, tool),
        registerCommand: () => undefined,
        on: () => undefined,
    };
    register(pi, { env: env_of(role) });
    return tools;
}

function env_of(role: "worker" | "lead"): NodeJS.ProcessEnv {
    return {
        SPINNER_SESSION_DIR: session_dir,
        SPINNER_AGENT: "alpha",
        SPINNER_DAEMON_URL: daemon_url,
        SPINNER_ROLE: role,
    };
}

function shoot(
    args: ShotRequest,
    ctx: ToolExecuteContext = { cwd: session_dir, model: { input: ["text", "image"] } },
): Promise<ToolResult> {
    const tool = tools_of("worker").get("screenshot");
    expect(tool).toBeDefined();
    return tool!.execute("call-1", { ...args }, undefined, undefined, ctx);
}

beforeEach(async () => {
    session_dir = mkdtempSync(join(tmpdir(), "spinner-ext-shot-"));
    writeFileSync(join(session_dir, "session.yaml"), 'version: 1\nid: s1\ntitle: "X"\n');
    calls = [];
    reply = { status: 201, body: SHOT };
    server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
        request.on("end", () => {
            // SAFETY: the extension posts the tool's arguments, a `ShotRequest`.
            calls.push({ path: request.url ?? "", body: JSON.parse(raw) as ShotRequest });
            response.writeHead(reply.status, { "content-type": "application/json" });
            response.end(JSON.stringify(reply.body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a TCP server that listens has an AddressInfo.
    daemon_url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(session_dir, { recursive: true, force: true });
});

describe("the screenshot tool", () => {
    it("is registered for the lead and for a worker, with a short description", () => {
        for (const role of ["worker", "lead"] as const) {
            const tool = tools_of(role).get("screenshot");
            expect(tool?.description.length).toBeLessThanOrEqual(200);
            expect(tool?.promptSnippet).toBe(tool?.description);
            expect(JSON.stringify(tool?.parameters)).toContain('"selector"');
        }
    });

    it("posts the arguments as the agent, and answers a text part and an image part", async () => {
        const args: ShotRequest = { file: "artifacts/page.html", selector: "main", pair: "after" };
        const result = await shoot(args);
        expect(calls).toEqual([
            { path: `/sessions/${session_dir.split("/").pop()}/shots?author=alpha`, body: args },
        ]);
        expect(result.content).toEqual([
            {
                type: "text",
                text: [
                    `Saved ${FILE}`,
                    "1440x900 CSS px at 2x, dark, 183 KB.",
                    "URL: file:///home/s1/artifacts/page.html",
                    "Title: Webshop",
                    "Console: no errors and no failed requests since load.",
                    "The picture follows. If you do not see it, open the file with `read`.",
                ].join("\n"),
            },
            { type: "image", data: PNG, mimeType: "image/png" },
        ]);
    });

    it("lists what the console said and the daemon's notes with the picture", async () => {
        reply.body = {
            ...SHOT,
            console_errors: ["boom from the page", "Failed to load resource: 404 (/x.png)"],
            notes: ["The service web needs a sign-in, which this tool does not do yet."],
        };
        const [text, image] = (await shoot({ service: "web", path: "/orders" })).content;
        expect(text?.type === "text" ? text.text.split("\n").slice(4) : []).toEqual([
            "Console errors and failed requests since load (2):",
            "- boom from the page",
            "- Failed to load resource: 404 (/x.png)",
            "The service web needs a sign-in, which this tool does not do yet.",
            "The picture follows. If you do not see it, open the file with `read`.",
        ]);
        expect(image?.type).toBe("image");
    });

    it("answers text that is enough when the model takes no images", async () => {
        const result = await shoot({ url: "http://127.0.0.1:5198/" }, {
            cwd: session_dir,
            model: { input: ["text"] },
        });
        expect(result.content).toHaveLength(1);
        const [text] = result.content;
        expect(text?.type === "text" ? text.text : "").toContain(`Saved ${FILE}\n`);
        expect(text?.type === "text" ? text.text : "").toContain(
            "Your model takes no images, so the picture is not in this answer: open it with " +
                "`read`",
        );
    });

    it("keeps a picture past the inline bound out of the answer", async () => {
        reply.body = { ...SHOT, bytes: SHOT_INLINE_BYTES_MAX + 1 };
        const result = await shoot({ file: "artifacts/page.html" });
        expect(result.content).toHaveLength(1);
        const [text] = result.content;
        expect(text?.type === "text" ? text.text : "").toContain("8.0 MB.");
        expect(text?.type === "text" ? text.text : "").toContain(
            "The picture is too large to put in this answer: open it with `read`, or take it " +
                "again clipped by `selector`.",
        );
    });

    it("sends the picture when pi names no model yet", async () => {
        const result = await shoot({ file: "artifacts/page.html" }, { cwd: session_dir });
        expect(result.content.map((part) => part.type)).toEqual(["text", "image"]);
    });

    it("throws a refusal as the daemon's sentence alone", async () => {
        const sentence =
            "The stack is not up; bring it up with `stack` `up`, then take the picture again.";
        reply = { status: 409, body: { error: sentence } };
        await expect(shoot({ service: "web" })).rejects.toThrow(new Error(sentence));
    });

    it("says what to do when the daemon does not answer", async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await expect(shoot({ service: "web" })).rejects.toThrow(
            /^The daemon did not answer the screenshot call \(.+\); take the picture again/,
        );
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    });

    it("waits as long as a full line of pictures can take", () => {
        expect(SHOT_REQUEST_TIMEOUT_MS).toBe(130_000);
    });
});

describe("the prompt lines about looking", () => {
    const section = (role: "worker" | "lead"): string => {
        const env = read_env(env_of(role));
        expect(env).not.toBeNull();
        return render_prompt_section(env!, load_session_files(env!, null));
    };

    it("gives every agent of every session the look lines, in at most 270 characters", () => {
        const text = LOOK_LINES.join("\n");
        expect(text.length).toBe(261);
        expect(text.length).toBeLessThanOrEqual(270);
        expect(text.replace(/\n/g, " ")).toBe(
            "UI work: before you say done, call `screenshot` on each view you changed, after " +
                "your last edit. Report per picture one thing you saw in it and what you " +
                "fixed. For a change to something that exists, take `before` first. A picture " +
                "you did not take does not count.",
        );
        // A session without a project and without hosts gets them too.
        expect(section("worker")).toContain(text);
        expect(section("lead")).toContain(text);
    });

    it("gives the lead alone its own lines, in at most 180 characters", () => {
        const text = LEAD_LOOK_LINES.join("\n");
        expect(text.length).toBe(173);
        expect(text.length).toBeLessThanOrEqual(180);
        expect(text.replace(/\n/g, " ")).toBe(
            "Before you accept a worker's UI work, take its views again yourself and compare " +
                "them with its report. Hand a reference image on as its path; the reader " +
                "opens it with `read`.",
        );
        expect(section("lead")).toContain(text);
        expect(section("worker")).not.toContain("take its views again");
    });

    it("keeps the tool's description and its parameters short", () => {
        const tool = EXTENSION_MANIFEST.tools.find((entry) => entry.name === "screenshot");
        expect(tool?.description.length).toBe(171);
        const parameters = Object.values(tool?.parameters ?? {});
        expect(parameters).toHaveLength(11);
        expect(parameters.every((parameter) => parameter.description.length <= 45)).toBe(true);
    });
});
