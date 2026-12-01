import { describe, expect, it } from "vitest";
import { SETUP_DONE_FILE, setup_line_word_count, type SessionView } from "@spinner/protocol";
import { read_env } from "./env.js";
import { load_session_files, render_prompt_section } from "./prompt.js";

const env = read_env({
    SPINNER_SESSION_DIR: "/tmp/s1-demo",
    SPINNER_AGENT: "lead",
    SPINNER_DAEMON_URL: "http://127.0.0.1:1",
    SPINNER_ROLE: "lead",
});

function view(state: "running" | "done" | "failed"): SessionView {
    return {
        summary: { dir: "s1-demo", path: "/tmp/s1-demo", session: {
            version: 1, id: "s1", slug: "demo", title: "Demo", created: "t",
            stage: "planned", needs_human: null, branch: "feat/demo", base: "main",
            repos: {}, stack: { state: "down" }, agents: {},
        } },
        board: null,
        stack: { state: "down", project: null, database: null, services: [], observed: null,
            last_job: null },
        agents_running: [],
        setup: {
            state, started: "t",
            steps: [{
                repo: "web", what: "install", command: "npm install", state: "running",
            }],
        },
    } as SessionView;
}

describe("the setup line in the prompt", () => {
    it("is one line while setup runs, for the lead and a worker, and gone after", () => {
        expect(env).not.toBeNull();
        if (env === null) {
            return;
        }
        const during = render_prompt_section(env, load_session_files(env, view("running")));
        const line = during.split("\n").find((item) => item.startsWith("Setup still runs"));
        expect(line).toBeDefined();
        expect(line).toContain(SETUP_DONE_FILE);
        expect(setup_line_word_count(line ?? "", ["web"])).toBeLessThanOrEqual(30);
        const hits = during.split("\n").filter((item) => item.includes("Setup still runs"));
        expect(hits).toHaveLength(1);
        const after = render_prompt_section(env, load_session_files(env, view("done")));
        expect(after).not.toContain("Setup still runs");
        const worker = { ...env, role: "worker" as const, agent: "web" };
        const files = load_session_files(worker, view("running"));
        const worker_line = render_prompt_section(worker, files);
        expect(worker_line).toContain("Setup still runs: web (npm install)");
    });
});
