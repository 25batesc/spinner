// The `spinner_session` system-prompt section (docs/SESSION_PROTOCOL.md, "What the pi
// extension provides"): session id, hostnames, the agent's brief, and how to read
// `MISSION.md`. The mission itself stays out: pi appends the whole section to the context
// each time it changes, and a mission that every agent appends to changed on nearly every
// turn (s039: 160 copies, 12 MB, for one agent). The agent reads the file with the ordinary
// `read` tool when it needs a part Spinner did not already send. The hosts come from the
// daemon's view when it answers, because `session.yaml` is YAML and the extension has no YAML
// parser; the rest is read from disk.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
    ASSISTANT_NAME,
    SESSION_VERSION,
    setup_prompt_installs,
    setup_prompt_line,
    type SessionView,
} from "@spinner/protocol";
import type { SpinnerEnv } from "./env.js";

export interface SessionFiles {
    /** `version:` of `session.yaml`, or null when unreadable. */
    version: number | null;
    id: string;
    title: string;
    brief: string;
    /** `name → URL` from the daemon's stack view; empty when the daemon did not answer. */
    hosts: Record<string, string>;
    /**
     * The session's open changes and its current one, from the daemon's view; empty when
     * the daemon did not answer. The operator's `test locally` can switch the worktrees
     * between two turns, so the lead reads which change is checked out at each one.
     */
    changes: {
        id: string;
        title: string;
        branch: string;
        current: boolean;
        state: string;
        /** The name of the change's group, or null: the lead groups what goes together. */
        group: string | null;
        /** The reason the change's group is on hold, or null. */
        hold: string | null;
    }[];
    /** One line while installs still run; null when setup is done or unknown. */
    setup_line: string | null;
    /** The project library path for the agent (`SessionView.library.agent_path`), or null. */
    library_path: string | null;
    /**
     * The lines the plugins that are on add (`SessionView.agent_seam`), which the daemon
     * bounded; empty when the daemon did not answer.
     */
    plugin_lines: string[];
}

/** The states of a change the prompt leaves out, unless the change is the current one. */
const CHANGE_STATES_HIDDEN: readonly string[] = ["merged", "closed", "empty"];

/** What the line of a change in no group says: the operator wants every change grouped. */
const UNGROUPED = "no group yet: put it in one with `change` `group`";

/**
 * One line per change, the checked-out one marked. Empty with one change or none. A change
 * in no group says so with what to do (the operator's word of 2026-11-30: he wants the
 * grouping to happen without his asking).
 */
function change_lines(changes: SessionFiles["changes"]): string[] {
    if (changes.length < 2) {
        return [];
    }
    const lines = changes.map((change) => {
        const mark = change.current ? " (checked out now)" : "";
        const group = change.group === null ? UNGROUPED : `group "${change.group}"`;
        const hold = change.hold === null ? "" : ` · ON HOLD: ${change.hold}`;
        const head = `- ${change.id} "${change.title}" · ${change.state} · ${change.branch}`;
        return `${head} · ${group}${hold}${mark}`;
    });
    return ["", "Changes of this session:", ...lines];
}

/** Reads the session files. `view` is the daemon's answer to `GET /sessions/:dir`, if any. */
export function load_session_files(env: SpinnerEnv, view: SessionView | null): SessionFiles {
    const yaml = read_or_empty(join(env.session_dir, "session.yaml"));
    const version_match = /^version:\s*(\d+)\s*$/m.exec(yaml);
    const id_match = /^id:\s*"?([^"\n]+?)"?\s*$/m.exec(yaml);
    const title_match = /^title:\s*"?([^"\n]*?)"?\s*$/m.exec(yaml);
    const hosts: Record<string, string> = {};
    for (const service of view?.stack.services ?? []) {
        if (service.url !== null) {
            hosts[service.name] = service.url;
        }
    }
    return {
        version: version_match?.[1] === undefined ? null : Number(version_match[1]),
        id: id_match?.[1] ?? env.dir,
        title: title_match?.[1] ?? "",
        brief: read_or_empty(join(env.session_dir, "agents", env.agent, "BRIEF.md")),
        hosts,
        changes: (view?.changes ?? [])
            .filter((change) => change.current || !CHANGE_STATES_HIDDEN.includes(change.state))
            .map((change) => {
                const group = (view?.groups ?? []).find((entry) => entry.id === change.group);
                return {
                    id: change.id,
                    title: change.title,
                    branch: change.branch,
                    current: change.current,
                    state: change.state,
                    group: group?.name ?? null,
                    hold: group?.hold?.reason ?? null,
                };
            }),
        setup_line: setup_line_of(view),
        library_path: view?.library?.agent_path ?? null,
        plugin_lines: view?.agent_seam?.prompt_lines ?? [],
    };
}

function setup_line_of(view: SessionView | null): string | null {
    // A test view may name only the fields that test reads. A missing summary is no setup.
    const summary = view?.summary;
    const recorded = summary === undefined ? undefined : summary.session.setup;
    const setup = view?.setup ?? recorded;
    if (setup?.state !== "running") {
        return null;
    }
    return setup_prompt_line(setup_prompt_installs(setup));
}

/** Pure: the section text. A newer `session.yaml` than this extension knows is refused. */
/**
 * What the lead may do on GitHub, by the operator's `agents.github` setting. `full` overrides
 * an older brief's "do not push" line, which sessions made before the setting still carry.
 */
function github_lines(github: SpinnerEnv["github"]): string[] {
    if (github === "full") {
        return [
            "GitHub access: full. The operator's settings let you act on GitHub as the operator:",
            "`git push` (never a force), `gh pr create`, `gh pr comment`, `gh pr review`,",
            "review-thread replies and resolves, `gh pr merge` when the operator asked for the",
            "merge. This overrides a brief line that says you do not push. Say in the Log what",
            "you posted and where. Slack posts, `spinner land` and `close`",
            "stay the operator's.",
            "Open a pull request with `pr open` when you can: Spinner tracks it at once. One",
            "you open with `gh pr create` from a worktree under the session directory is found",
            "within a few minutes and tracked as a change of its own.",
        ];
    }
    return ["The operator pushes, posts, approves, lands and closes; you do not."];
}

export function render_prompt_section(env: SpinnerEnv, files: SessionFiles): string {
    if (files.version !== null && files.version > SESSION_VERSION) {
        return [
            `Spinner session ${files.id}: session.yaml is version ${files.version}, this`,
            `extension knows version ${SESSION_VERSION}. Update Spinner before you continue.`,
        ].join(" ");
    }
    const lines = [
        `You are agent \`${env.agent}\` (role ${env.role}) in Spinner session ${files.id}` +
            (files.title.length > 0 ? ` · ${files.title}.` : "."),
    ];
    if (files.setup_line !== null) {
        lines.push(files.setup_line);
    }
    lines.push(
        `Session directory: ${env.session_dir} (also \`.spinner/\` from a worktree).`,
        "Write to MISSION.md through the tools `mission_roster`, `mission_log` and",
        "`mission_contract`; send a message with `message`.",
        "The daemon stamps the time and your name. Do not edit MISSION.md with `edit`.",
        REPO_LINE,
        ...(files.library_path === null ? [] : [library_prompt_line(files.library_path)]),
        WAKE_LINE,
        ...LOOK_LINES,
    );
    if (env.role === "lead") {
        lines.push(
            `The operator calls you ${ASSISTANT_NAME}. Answer to that name and speak as`,
            `${ASSISTANT_NAME}, in the first person. In MISSION.md and in the tools your name`,
            "stays `lead`.",
            // His word of 2026-12-04, at a lead that went straight into its tools: "the
            // agent just got to work without acknowleding me".
            "Begin your answer to a new ask from the operator with one or two sentences: what",
            "you will do and what you will bring back. Then start the work.",
            ...LIVE_LINES,
        );
        lines.push(
            "You are the lead (MISSION.md s014): you own the mission. `session_title` sets the",
            "title; `mission_goal`, `mission_done_when` and `mission_plan` write Goal, Done when",
            "and the Plan (ids never change; tick an item the moment it is done); `agent_add`",
            "and `agent_steer` run the other agents; `adopt` brings a pull request in.",
        );
        lines.push(...github_lines(env.github));
        lines.push(...work_lines());
        lines.push(...DELEGATE_LINES);
        lines.push(...LEAD_LOOK_LINES);
    }
    if (env.role === "lead") {
        lines.push(...change_lines(files.changes));
    }
    const hosts = Object.entries(files.hosts);
    if (hosts.length > 0) {
        lines.push("", "Hosts:", ...hosts.map(([name, url]) => `- ${name}: ${url}`));
    }
    if (files.plugin_lines.length > 0) {
        lines.push("", ...files.plugin_lines);
    }
    if (files.brief.length > 0) {
        lines.push("", `## Your brief (agents/${env.agent}/BRIEF.md)`, "", files.brief.trim());
    }
    lines.push("", ...MISSION_LINES);
    return lines.join("\n");
}

/**
 * Nothing about Spinner goes into a project's repo, for every agent. The operator,
 * 2026-12-06: "we should actually make sure that spinner is never introducing code into a
 * repo about itself". A check of each pull request was planned and dropped as too strict
 * (a repo may have its own `SESSION_ID`): "lets just scrap the guard entirely, i think a
 * single prompt line warning not to is ok". So it is this one line and no mechanism. The
 * line excepts Spinner's own repo, where an agent works on Spinner itself.
 */
export const REPO_LINE =
    "Put nothing that names Spinner into a repo that is not Spinner's own: no file, code or" +
    " comment.";

/** Upper bound on the project-library prompt line: the operator pays per token. */
export const LIBRARY_LINE_CHARS_MAX = 160;

/**
 * One line for every agent of a session whose project has a library. `REPO_LINE` already
 * says nothing naming Spinner goes into a repo; this states only where lasting project
 * knowledge goes versus session work.
 */
export function library_prompt_line(path: string): string {
    return (
        `Project library at ${path}: lasting design, decisions, how it runs (name no tool); ` +
        "session work stays in artifacts/."
    );
}

/**
 * A long wait is a `wake`, not a `sleep` in a turn, for every role: each has the tool
 * (`lead.test.ts` holds that against the manifest). A turn that sleeps holds back every
 * message of the operator's until the sleep ends, and from outside it looks like a hang:
 * one command ran for 21 hours while three of his messages waited (2026-12-06, "this
 * session seems stuck"). Spinner stops no command, by his decision, so the agent is asked
 * not to wait this way. He pays for each token: one line, at most 100 characters.
 */
export const WAKE_LINE =
    "For a long wait, set a `wake` and end the turn; do not `sleep` inside a turn.";

/**
 * Looking at UI work, for every agent of every session (the operator's word of 2026-12-04:
 * "since AI agents cannot see what they create, taking screenshots and reviewing them is
 * vitally important"). He pays for every character on every agent: at most 270.
 */
export const LOOK_LINES = [
    "UI work: before you say done, call `screenshot` on each view you changed, after your",
    "last edit. Report per picture one thing you saw in it and what you fixed. For a change",
    "to something that exists, take `before` first. A picture you did not take does not count.",
];

/** The lead looks again itself, and passes a reference picture on. At most 180 characters. */
export const LEAD_LOOK_LINES = [
    "Before you accept a worker's UI work, take its views again yourself and compare them",
    "with its report. Hand a reference image on as its path; the reader opens it with `read`.",
];

/**
 * The lead builds nothing itself: it plans, briefs, reviews and integrates, and builders
 * on a faster model write the code. The first form of these lines (2026-12-06) only
 * allowed the lead to hand work on, and a lead then started 2 builders in 19 hours, with
 * 106 shell calls of its own and $296 against the builders' $5. The operator, 2026-12-07:
 * "i want the lead to code none of the work, i want it to delegate basically everything.
 * the point of the lead is to be a high thinking and smart model and delegate all the work
 * to faster cheaper models with clear instructions". Without these lines a lead never
 * delegates: pi-subagents tells an agent to do so only on the operator's word, and these
 * lines are that word. The launch names no model: the operator's routing picks it.
 */
export const DELEGATE_LINES = [
    "You plan, brief, review and integrate; you do not write the code. Give every piece of",
    "building to a builder: the `subagent` tool, agent `builder`, no `model` argument (it",
    "runs on a faster model), in its own worktree, several at once when the pieces touch",
    "different files. Without that tool, use `agent_add` workers. A brief says the goal, the",
    "files it may touch, what done means and how to check it. Read each result, run its",
    "checks yourself, and send it back when it is wrong. Edit a file yourself only to merge",
    "or to change a line or two after a review. The operator allows all of this without",
    "asking. Keep the chat with him.",
];

/**
 * What the lead writes during a turn shows in the chat at once. The operator, 2026-12-06,
 * after a turn of 29 minutes that showed him nothing and answered his "hello" at its end:
 * "the non responsiveness during a turn". He pays for each token of these lines, so they
 * are three and short (`lead.test.ts` holds their number and their length). A worker's
 * text is read by the lead at the turn's end, so a worker does not get them.
 */
export const LIVE_LINES = [
    "He sees what you write during a turn at once. When he writes during a turn, answer",
    "him first in one or two sentences, then go on. In long work, write one sentence when",
    "a stage ends.",
];

/** How the agent keeps up with MISSION.md without re-reading it every turn. */
const MISSION_LINES = [
    "## MISSION.md",
    "The mission is the file `MISSION.md` in the session directory (also `.spinner/MISSION.md`",
    "from a worktree). Read it with the ordinary `read` tool when you need it, and only the",
    "part you need (`offset` and `limit`, or grep a heading). The Log of a long session is",
    "hundreds of KB. Spinner tells you what changed, so do not re-read the whole file each",
    "turn.",
];

/**
 * How the lead works: build the change, verify it, open the pull request, keep it ready.
 * There is one way of working, with no gate and no plan to approve (2026-11-12, and since
 * 2026-11-23 the only one).
 */
function work_lines(): string[] {
    return [
        "Get the change built, verify it yourself, open the pull request with `pr` `open`, and",
        "keep it ready: Spinner sends you failed checks and new review comments; get them fixed",
        "and answer the threads without waiting for the operator. Decide open points yourself and",
        "log the assumption; do not ask for a plan approval.",
        "One request is one change: one branch, one pull request. A new request that does not",
        "belong to an open pull request is a new change: `change` `start` with a title, then",
        "build, then `pr` `open` with a `body`. A follow-up to an open pull request is a",
        "commit on its change (`change` `switch` to it first when it is not the current one).",
        "Work that needs an unmerged change starts `on` it. Commit before you start or switch.",
        "Never make or switch a branch with git; the operator says when two requests share a PR.",
        "A session without a project has no worktree, no change and no pull request. Build a",
        "small or one-off ask (a page, a demo, a script, a report) under `artifacts/`: he runs it",
        "in the Library. When it needs a server, write the session's own stack spec (`stack`",
        "`help`, `define`), then `stack` `up`. Make a project only when he asks for one.",
        "Never create a GitHub repository unless he asks for one.",
    ];
}

/** The lines under `## <heading>` up to the next `## `. */
export function section_body(text: string, heading: string): string {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
    if (start === -1) {
        return "";
    }
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (line.startsWith("## ")) {
            break;
        }
        body.push(line);
    }
    return body.join("\n");
}

function read_or_empty(path: string): string {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
}
