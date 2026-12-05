// `POST /sessions/:dir/shots`: the `screenshot` tool. An agent names what to look at; the
// daemon takes the picture through the engine it was given, saves it in the session and
// answers the file and the PNG, so the extension can put the picture inside the tool's
// answer. Every refusal is one sentence that says what to do.
import { AssertionError } from "node:assert";
import assert from "node:assert/strict";
import type { Hono } from "hono";
import {
    SHOT_BYTES_MAX,
    SHOT_CONSOLE_LINES_MAX,
    SHOT_CONSOLE_LINE_CHARS_MAX,
    SHOT_RUNNING_MAX,
    SHOT_TITLE_CHARS_MAX,
    SHOT_WAITING_MAX,
} from "@spinner/protocol";
import type { ErrorResponse, SessionSummary, ShotResponse } from "@spinner/protocol";
import { OPERATOR_AUTHOR } from "../actions.js";
import { is_png } from "../agents/comments.js";
import type { SpinnerHome } from "../home.js";
import type { GitRunner } from "../pipeline/github-write.js";
import { find_session } from "../store/session-store.js";
import { ShotQueue, ShotRefused, type ShotEngine } from "./engine.js";
import { append_index, save_shot, worktree_facts } from "./store.js";
import { parse_shot, resolve_target, type ParsedShot, type ResolvedTarget } from "./target.js";

export interface ShotDeps {
    home: SpinnerHome;
    /** Directory `find_spec` searches when it resolves a session's project. */
    cwd: string;
    log: (line: string) => void;
    engine: ShotEngine;
    git: GitRunner;
    now: () => Date;
}

/** The body is a few short fields. */
const BODY_CHARS_MAX = 16 * 1024;

const MIB = 1024 * 1024;

function error_body(error: string): ErrorResponse {
    return { error };
}

/** One line of at most `chars_max` characters. */
function one_line(text: string, chars_max: number): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length <= chars_max ? line : `${line.slice(0, chars_max - 1)}…`;
}

/** The agent's name as a part of a file name. */
function agent_part(author: string): string {
    const slug = author.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return slug.slice(0, 40) || OPERATOR_AUTHOR;
}

async function take(
    deps: ShotDeps,
    summary: SessionSummary,
    agent: string,
    asked: ParsedShot,
    resolved: ResolvedTarget,
): Promise<ShotResponse> {
    const [shot, facts] = await Promise.all([
        deps.engine.shoot({
            url: resolved.url,
            width: asked.width,
            height: asked.height,
            scale: asked.scale,
            theme: asked.theme,
            selector: asked.selector,
            wait: asked.wait,
        }),
        worktree_facts(summary, agent, deps.git),
    ]);
    if (shot.png.length > SHOT_BYTES_MAX) {
        const size = (shot.png.length / MIB).toFixed(1);
        throw new ShotRefused(
            `The picture is ${size} MiB, past the ${SHOT_BYTES_MAX / MIB} MiB one picture ` +
                "may have, and was not saved; clip it by `selector`, or take a smaller " +
                "`size` or `scale` 1.",
            413,
        );
    }
    assert.ok(is_png(shot.png), "the engine must answer a PNG");
    const time = deps.now();
    const file = save_shot(
        summary.path,
        {
            time,
            agent,
            source: resolved.source,
            view: asked.label ?? resolved.view,
            width: asked.width,
            theme: asked.theme,
            pair: asked.pair,
        },
        shot.png,
    );
    const seen = {
        file,
        url: shot.url,
        title: one_line(shot.title, SHOT_TITLE_CHARS_MAX),
        width: asked.width,
        height: asked.height,
        scale: asked.scale,
        theme: asked.theme,
        bytes: shot.png.length,
    };
    append_index(summary.path, {
        ...seen,
        agent,
        target: resolved.target,
        selector: asked.selector,
        pair: asked.pair,
        label: asked.label,
        time: time.toISOString(),
        ...facts,
    });
    return {
        ...seen,
        console_errors: shot.console_errors
            .slice(0, SHOT_CONSOLE_LINES_MAX)
            .map((line) => one_line(line, SHOT_CONSOLE_LINE_CHARS_MAX)),
        notes: [...resolved.notes, ...shot.notes],
        png: shot.png.toString("base64"),
    };
}

export function mount_shot_routes(app: Hono, deps: ShotDeps): void {
    const queue = new ShotQueue(SHOT_RUNNING_MAX, SHOT_WAITING_MAX);

    app.post("/sessions/:dir/shots", async (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        // A body past the bound is not read; it is refused like one that is not JSON.
        const fits = Number(c.req.header("content-length") ?? "0") <= BODY_CHARS_MAX;
        const text = fits ? await c.req.text() : "";
        let input: unknown = null;
        try {
            input = text.length > BODY_CHARS_MAX ? null : JSON.parse(text);
        } catch {
            input = null;
        }
        const asked = parse_shot(input);
        if (typeof asked === "string") {
            return c.json(error_body(asked), 400);
        }
        const agent = agent_part(c.req.query("author") ?? OPERATOR_AUTHOR);
        try {
            const resolved = resolve_target(deps.home, deps.cwd, summary, asked.target);
            const taken = queue.run(() => take(deps, summary, agent, asked, resolved));
            if (taken === null) {
                const busy = SHOT_RUNNING_MAX + SHOT_WAITING_MAX;
                throw new ShotRefused(
                    `${busy} pictures are being taken or wait for their turn already; take ` +
                        "this one again in a moment.",
                    429,
                );
            }
            return c.json(await taken, 201);
        } catch (error) {
            if (error instanceof ShotRefused) {
                return c.json(error_body(error.message), error.status);
            }
            if (error instanceof AssertionError) {
                throw error;
            }
            // The agent reads this as the tool's answer: a sentence, never a stack trace.
            const reason = one_line(error instanceof Error ? error.message : String(error), 300);
            deps.log(`screenshot ${summary.dir} ${agent}: ${reason}`);
            const sentence = `The picture could not be taken (${reason}); take it again.`;
            return c.json(error_body(sentence), 500);
        }
    });
}
