// Stands in for the daemon in UI tests. It serves the API v1 routes from `@spinner/protocol`
// that the UI calls, keeps the sessions in memory, runs each action as a job with scripted log
// lines, and broadcasts the same events the daemon does. It listens on its own port (`port.ts`,
// `17777`), not the daemon's, so a driver with `SPINNER_PORT` unset never reaches the operator's
// daemon; `SPINNER_PORT` moves it. Start it with `pnpm --filter ui fixture`.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
    BUILTIN_THEMES,
    DAEMON_HOST,
    THEME_BUILTIN_NAMES,
    EVENTS_PATH,
    type ExtractResponse,
    SESSION_TITLE_MAX,
    PLUGIN_STATE_OFF,
    PLUGIN_SWITCH_KEY,
    SETTINGS_DEFAULT,
    THEME_SYSTEM,
    plugin_enabled,
    short_name_problem,
    validate_palette,
    type GoldfishState,
    type GoldfishView,
    type IntegrationView,
    type Job,
    type JobAction,
    type PiAssistantMessage,
    type ChangeView,
    type PiEvent,
    type PluginBlock,
    type PluginJson,
    type ProjectDetailResponse,
    type ProjectView,
    type SessionView,
    type ServiceUsage,
    type SessionUsage,
    type Settings,
    type SettingsResponse,
    type SpinnerEvent,
    type ThemesResponse,
    type UsageResponse,
    type ProjectCheckLine,
} from "@spinner/protocol";
import { WebSocketServer, type WebSocket } from "ws";

import {
    SEEDED_CHAT_KEY,
    SUBAGENTS_CHAT_KEY,
    WAITING_CHAT_KEY,
    WORKING_CHAT_KEY,
    seededChat,
    subagentsChat,
    waitingChat,
    workingChat,
} from "./chat.ts";
import { costsReport } from "./costs.ts";
import { FixtureTerminals } from "./terminals.ts";
import { CODE_ROUTE, CodeFixture } from "./code.ts";
import { FILES_ROUTE, FilesFixture } from "./files.ts";
import { LIBRARY_PUBLISH_CONTROL, LIBRARY_ROUTE, LibraryFixture } from "./library.ts";
import { REPO_UPDATE_CONTROL, REPO_UPDATE_ROUTE, RepoUpdateFixture } from "./repo-update.ts";
import { extract } from "./extract.ts";
import { FIXTURE_UI_ENV, serveBuiltUi } from "./built-ui.ts";
import { parseTurnScript, PlayedTurn, TurnRetries, type TurnScript } from "./turn.ts";
import { handleGoldfish } from "./goldfish.ts";
import { PipelineFixture } from "./pipeline.ts";
import { previewPage } from "./preview-page.ts";
import { LoginFixture } from "./login.ts";
import { ModelsFixture } from "./models.ts";
import { ShareFixture } from "./share.ts";
import { SkillsFixture } from "./skills.ts";
import { DatabaseFixture } from "./database.ts";
import { loadFixturePlugins, type LoadedFixturePlugin } from "./plugins.ts";
import {
    chromeSessions, FIXTURE_PORT, initialWorkSessions, setupDemoSessions,
    initialProjects, initialSessions, machineUsage, PROJECT_EXAMPLE_TEXT, PROJECTS,
    fixtureProject, pr, session, stackView, view, withContext, type FixtureProject,
} from "./data.ts";
import type { AgentActivity, AgentTranscriptResponse, ApprovalView } from "@spinner/protocol";

/** An agent's context figure after the fixture's compaction: pi's summary and the brief. */
export const COMPACTED_PCT = 6;

export const STEP_DELAY_MS = 300;
/** The build the fixture names until `POST /fixture/build` names another. */
export const FIXTURE_COMMIT = "f36b7e8";
/** The longest `POST /fixture/build` keeps the fixture away, and a prompt's answer held. */
export const FIXTURE_WAIT_MS_MAX = 30_000;
/** The fixture samples faster than the daemon (5 s), so a driver sees an update soon. */
export const USAGE_TICK_MS = 2000;

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
}

/** Stands in for a session's stack: any other path is a page that names the host. */
function sendPreview(request: IncomingMessage, response: ServerResponse): void {
    const host = (request.headers.host ?? "unknown host").replace(/[<>&]/g, "");
    response.writeHead(200, { "content-type": "text/html" });
    response.end(previewPage(host));
}

const USAGE = {
    input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
};

/**
 * The events pi sends for one prompt: a user message, a streamed answer and one tool call.
 * `at` is the messages' time: the chat knows a message it sent by a time at or after its own.
 */
export function replyScript(prompt: string, at: number): PiEvent[] {
    const answer: PiAssistantMessage = {
        role: "assistant", content: [{ type: "text", text: `Done: ${prompt}` }],
        api: "fixture", provider: "fixture", model: "fixture", usage: USAGE,
        stopReason: "stop", timestamp: at,
    };
    const user = { role: "user" as const, content: prompt, timestamp: at };
    const delta = (text: string): PiEvent => ({
        type: "message_update", usage: USAGE,
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
    });
    return [
        { type: "agent_start" },
        { type: "message_start", message: user },
        { type: "message_end", message: user },
        { type: "message_start", message: { ...answer, content: [] } },
        delta("Done: "),
        { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: "ls" },
        {
            type: "tool_execution_end", toolCallId: "t1", toolName: "bash",
            result: "README.md", isError: false,
        },
        delta(prompt),
        { type: "message_end", message: answer },
        { type: "agent_settled", aborted: false },
    ];
}

/**
 * The title of a session started from a paste, as the daemon derives it: the first non-empty
 * line of the text without its PR references, cut to `SESSION_TITLE_MAX`; else the first
 * adopted PR's title; else `New session`.
 */
export function provisionalTitle(found: ExtractResponse, adopt: readonly string[]): string {
    const line = found.rest.split("\n").map((item) => item.trim()).find((item) => item !== "");
    if (line !== undefined) {
        return line.slice(0, SESSION_TITLE_MAX);
    }
    const first = found.prs.find((pr) => pr.url !== null && adopt.includes(pr.url));
    return first?.title ?? "New session";
}

const bodies = new WeakMap<IncomingMessage, Record<string, unknown>>();
const fixtureTerminals = new FixtureTerminals();

/** Reads the JSON body once; a second call for the same request returns the same object. */
async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
    const known = bodies.get(request);
    if (known !== undefined) {
        return known;
    }
    const body = await parseBody(request);
    bodies.set(request, body);
    return body;
}

async function parseBody(request: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
        chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString();
    return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FixtureDaemon {
    /** The plugins of the build (`plugins.ts`); `seed` puts their slices on the fixture's data. */
    plugins: readonly LoadedFixturePlugin[] = [];
    sessions = new Map<string, SessionView>();
    jobs = new Map<string, Job>();
    sockets = new Set<WebSocket>();
    counter = 0;
    /** `message_end` events per `<dir>/<agent>`, what `GET .../transcript` returns. */
    history = new Map<string, PiEvent[]>();
    /** The number of the newest agent event per `<dir>/<agent>`, as the daemon counts them. */
    seqs = new Map<string, number>();
    /** How many samples went out; each one moves the numbers a little. */
    ticks = 0;
    /** The operator's settings, as `~/.spinner/settings.yaml` would hold them. */
    settings: Settings = { ...SETTINGS_DEFAULT, sessions: { spend_limit_usd: 25 } };

    pipeline = new PipelineFixture(this);
    /** The Files view's routes: the tree, a file, a save, and the comment threads. */
    files = new FilesFixture(this);
    /** The Library's `Code` root: every repo with a worktree is the same small server. */
    code = new CodeFixture((dir) => {
        const repos = this.sessions.get(dir)?.summary.session.repos ?? {};
        return Object.keys(repos).filter((key) => repos[key]?.worktree !== undefined);
    });
    /** The Library's `Project` root and project page library routes. */
    library = new LibraryFixture(
        (dir) => this.sessions.get(dir),
        (name) => this.projects.get(name),
    );
    /** `POST /sessions/:dir/repos/:repo/update` and its test control. */
    repoUpdate = new RepoUpdateFixture(this);
    /** The projects by name, for the Projects view's routes. */
    projects = new Map(initialProjects().map((item) => [item.project.name, item]));
    /** What blocks a rename of a project, by its name: `POST /fixture/rename-blocker`. */
    renameBlockers = new Map<string, string[]>();
    /** The port the server listens on, set once it does: the fake viewer URLs name it. */
    port = FIXTURE_PORT;
    /** The next `new` or `import` job fails, set by `POST /fixture/fail-next`. */
    failNextNew = false;
    /** Export, import and the check of the machine (`share.ts`). */
    share = new ShareFixture(this);
    /** The Skills page's machine (`skills.ts`). */
    skills = new SkillsFixture(this);
    /** The Database panel's in-memory database (`database.ts`). */
    database = new DatabaseFixture();
    /** A project's accounts and a preview's sign-in (`login.ts`). */
    login = new LoginFixture(this);
    /** pi's model list and its refresh (`models.ts`). */
    models = new ModelsFixture();

    /** The agents that compact now, as `<dir>/<agent>`, set by `POST /fixture/compacting`. */
    compacting = new Set<string>();
    /** The messages sent to an agent that compacts, by `<dir>/<agent>`: its end sends them. */
    held = new Map<string, string[]>();
    /** The turns `POST /fixture/turn` plays now, by `<dir>/<agent>`: a steer enters its one. */
    turns = new Map<string, PlayedTurn>();
    /** The daemon's later tries of turns that ended on a model error (`turn.ts`). */
    retries = new TurnRetries({
        activity: (dir, agent, now) => this.agentState(dir, agent, now),
        play: (dir, agent, script) => void this.playTurn(dir, agent, script),
    });

    /** The built UI's directory, or null: the fixture then serves no page of the UI. */
    uiDir: string | null = null;
    /** The build `/health` names, and when the process that runs it started. */
    commit = FIXTURE_COMMIT;
    started = new Date().toISOString();
    /** Until then no route answers and no socket opens: the daemon is between two runs. */
    awayUntil = 0;
    /** How long an agent's prompt waits for its answer, set by `POST /fixture/slow-prompt`. */
    promptHoldMs = 0;

    away(): boolean {
        return Date.now() < this.awayUntil;
    }

    /**
     * `POST /fixture/build` `{ commit?, away_ms? }`: a restart of the daemon as a window
     * sees it. The event sockets drop, nothing answers for `away_ms`, and then `/health`
     * names `commit`; without one it is the same build that came back.
     */
    restart(commit: string | undefined, awayMs: number): void {
        this.commit = commit ?? this.commit;
        this.started = new Date().toISOString();
        this.awayUntil = Date.now() + awayMs;
        for (const socket of this.sockets) {
            socket.terminate();
        }
    }

    /**
     * `POST /fixture/compacting` `{ session, agent, on }`: pi's compaction of one agent, as
     * the daemon reports it. On, the agent's chat gets `compaction_start` and its transcript
     * says `compacting`. Off, it gets `compaction_end` and the context figure drops.
     */
    compact(dir: string, agent: string, on: boolean): boolean {
        const current = this.sessions.get(dir);
        const key = `${dir}/${agent}`;
        if (current === undefined || on === this.compacting.has(key)) {
            return false;
        }
        const seq = (this.seqs.get(key) ?? 0) + 1;
        this.seqs.set(key, seq);
        const ts = new Date().toISOString();
        const emit = (event: PiEvent) =>
            this.emit({ type: "agent.event", ts, session: dir, agent, event, seq });
        if (on) {
            this.compacting.add(key);
            emit({ type: "compaction_start", reason: "manual" });
            return true;
        }
        this.compacting.delete(key);
        emit({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false });
        this.update(withContext(current, { [agent]: COMPACTED_PCT }));
        for (const text of this.held.get(key) ?? []) {
            this.reply(dir, agent, text);
        }
        this.held.delete(key);
        return true;
    }

    /** One event of an agent's pi: kept for the transcript's page when it ends a message. */
    agentEvent(dir: string, agent: string, event: PiEvent): void {
        const key = `${dir}/${agent}`;
        if (event.type === "message_end") {
            this.history.set(key, [...(this.history.get(key) ?? []), event]);
        }
        const seq = (this.seqs.get(key) ?? 0) + 1;
        this.seqs.set(key, seq);
        const ts = new Date().toISOString();
        this.emit({ type: "agent.event", ts, session: dir, agent, event, seq });
    }

    /** The agent's short answer to one prompt (`replyScript`), an event every step. */
    reply(dir: string, agent: string, text: string): void {
        replyScript(text, Date.now()).forEach((event, index) =>
            setTimeout(() => this.agentEvent(dir, agent, event), index * STEP_DELAY_MS));
    }

    /** The agent's process and what it does, as the session view says them. */
    agentState(dir: string, agent: string, activity: AgentActivity | null): void {
        const current = this.sessions.get(dir);
        const spec = current?.summary.session.agents[agent];
        if (current === undefined || spec === undefined) {
            return;
        }
        // An agent whose turn ended on a model error is in no turn.
        const resting = activity === null || activity.kind === "refused";
        const process = resting ? "idle" as const : "running" as const;
        const base = current.summary.session;
        const agents = { ...base.agents, [agent]: { ...spec, process } };
        const doing = { ...current.activity };
        if (activity === null) {
            delete doing[agent];
        } else {
            doing[agent] = activity;
        }
        const summary = { ...current.summary, session: { ...base, agents } };
        this.update({ ...current, summary, activity: doing });
    }

    /**
     * `POST /fixture/turn` `{ session, agent, …script }` (`turn.ts`): the agent's pi plays a
     * turn in time. Its process reads `running` and its activity names each tool call until
     * the turn ends; a `…/steer` enters it when the running tool calls ended. Answers why
     * not, or null once the turn began.
     */
    playTurn(dir: string, agent: string, script: TurnScript): string | null {
        const key = `${dir}/${agent}`;
        const current = this.sessions.get(dir);
        if (current === undefined || !current.agents_running.includes(agent)) {
            return `no hosted agent ${agent} in ${dir}`;
        }
        if (this.turns.has(key)) {
            return `${agent} already plays a turn`;
        }
        if (script.prompt !== "" && (current.waiting_on_operator ?? null) !== null) {
            this.update({ ...current, waiting_on_operator: null });
        }
        if (script.prompt !== "") {
            // As the daemon: his message is the next turn, and its own tries end.
            this.retries.clear(dir, agent);
        }
        this.counter += 1;
        const turn = new PlayedTurn({
            emit: (event) => this.agentEvent(dir, agent, event),
            activity: (now) => this.agentState(dir, agent, now),
            sleep: async (ms) => {
                await sleep(ms);
            },
            now: Date.now,
        }, `p${this.counter}`);
        this.turns.set(key, turn);
        void turn.play(script).then((end) => {
            this.turns.delete(key);
            this.retries.plan(dir, agent, end, Date.now());
        });
        return null;
    }

    /**
     * `POST /fixture/merge-next` `{ session }`: the first open pull request of a change in a
     * group becomes merged, as GitHub's next read would report it. A change whose pull
     * requests are all merged or closed is finished. False when no such pull request is left.
     */
    mergeNext(dir: string): boolean {
        const current = this.sessions.get(dir);
        const changes = current?.changes ?? [];
        const at = changes.findIndex((change) => (change.group ?? null) !== null
            && change.prs.some((pr) => pr.state === "open"));
        const change = changes[at];
        if (current === undefined || change === undefined) {
            return false;
        }
        const first = change.prs.findIndex((pr) => pr.state === "open");
        const prs = change.prs.map((pr, index) =>
            index === first ? { ...pr, state: "merged" as const } : pr);
        const finished = prs.every((pr) => pr.state === "merged" || pr.state === "closed");
        const next: ChangeView = finished
            ? { ...change, prs, state: "merged", ended: new Date().toISOString() }
            : { ...change, prs };
        this.update({ ...current, changes: changes.with(at, next) });
        return true;
    }

    /** True once after `POST /fixture/fail-next`; the job that asks is the one that fails. */
    takeFailure(): boolean {
        const fail = this.failNextNew;
        this.failNextNew = false;
        return fail;
    }

    constructor() {
        const nowMs = Date.now();
        for (const item of [
            ...setupDemoSessions(),
            ...initialSessions(), ...initialWorkSessions(nowMs), ...chromeSessions(),
        ]) {
            this.sessions.set(item.summary.dir, this.login.withLogin(item));
        }
        const old = session({
            id: "s200", slug: "archived-deck", title: "Archived deck",
            created: "2026-09-01T12:00:00Z", last_interaction: "2026-09-02T12:00:00Z",
            branch: "feat/archived-deck", stage: "closed",
        });
        this.archived.set(
            "s200-archived-deck",
            view("s200-archived-deck", old, stackView("s200", "none"), [
                pr(9, "web", { state: "merged", title: "Deck", url:
                    "https://github.com/example/web/pull/9" }),
            ]),
        );
        for (const [key, chat] of [
            [SEEDED_CHAT_KEY, seededChat()],
            [SUBAGENTS_CHAT_KEY, subagentsChat(nowMs)],
            [WAITING_CHAT_KEY, waitingChat()],
            [WORKING_CHAT_KEY, workingChat()],
        ] as const) {
            this.history.set(key, chat);
            this.seqs.set(key, chat.length);
        }
    }

    /**
     * `POST /fixture/subagent-end` `{ session, run?, step?, state?, tokens?, usd? }`: ends a
     * running subagent (the named one, else the first running one) so a browser proof can
     * watch the head indicator clear and the chat line become its result.
     */
    endSubagent(
        dir: string,
        options: {
            run?: string;
            step?: number;
            state?: GoldfishState;
            tokens?: number;
            usd?: number;
        },
    ): boolean {
        const current = this.sessions.get(dir);
        const list = current?.subagents;
        if (current === undefined || list === undefined) {
            return false;
        }
        const at = list.findIndex((item) => {
            if (options.run === undefined) {
                return item.state === "running";
            }
            return item.run === options.run
                && (options.step === undefined || item.step === options.step);
        });
        const target = list[at];
        if (target === undefined) {
            return false;
        }
        const nowIso = new Date().toISOString();
        const nextItem: GoldfishView = {
            ...target,
            state: options.state ?? "done",
            ended: nowIso,
            last_activity: nowIso,
            tokens: options.tokens ?? 28_400,
            usd: options.usd ?? 0.64,
        };
        const subagents = list.with(at, nextItem);
        this.update({ ...current, subagents });
        return true;
    }

    /**
     * `POST /fixture/subagents` `{ session, subagents?, lead_process? }`: sets a session's
     * subagent list and/or lead process state so proofs can inspect multi-subagent launches
     * and every lead head state.
     */
    setSubagents(
        dir: string,
        subagents: GoldfishView[] | undefined,
        leadProcess: "running" | "idle" | undefined,
    ): boolean {
        const current = this.sessions.get(dir);
        if (current === undefined) {
            return false;
        }
        let next = current;
        if (subagents !== undefined) {
            next = { ...next, subagents };
        }
        if (leadProcess !== undefined) {
            const lead = next.summary.session.agents["lead"];
            if (lead !== undefined) {
                const agents = {
                    ...next.summary.session.agents,
                    lead: { ...lead, process: leadProcess },
                };
                next = {
                    ...next,
                    summary: {
                        ...next.summary,
                        session: { ...next.summary.session, agents },
                    },
                };
            }
        }
        this.update(next);
        return true;
    }

    /** Archived sessions the filter and the read-only page read. Close moves one here. */
    archived = new Map<string, SessionView>();

    /**
     * `POST /fixture/empty`: a home on its first run, with no session and no archive. The
     * open pages are told of each session that went; a restart brings the seed back.
     */
    empty(): void {
        const ts = new Date().toISOString();
        for (const dir of this.sessions.keys()) {
            this.emit({ type: "session.closed", ts, session: dir });
        }
        this.sessions.clear();
        this.archived.clear();
    }

    /**
     * `GET /usage` and the `usage` event: each up session's stack total and services, nudged
     * per tick (the cpu by a whole percent, the memory by a few MB); the machine.
     */
    usage(): UsageResponse {
        const sessions: Record<string, SessionUsage> = {};
        let total = 0;
        for (const current of this.sessions.values()) {
            const base = current.stack.usage;
            if (current.stack.state !== "up" || base === null || base === undefined) {
                continue;
            }
            const nudge = this.ticks % 3;
            const wobble = (this.ticks % 4) * 8 * 1024 * 1024;
            const stack = {
                cpu_pct: base.cpu_pct + nudge, mem_bytes: base.mem_bytes + wobble,
                sampled: new Date().toISOString(),
            };
            const services: Record<string, ServiceUsage> = {};
            for (const service of current.stack.services) {
                if (service.usage !== null && service.usage !== undefined) {
                    services[service.name] = {
                        ...service.usage, cpu_pct: service.usage.cpu_pct + nudge,
                    };
                }
            }
            sessions[current.summary.dir] = { stack, services };
            total += stack.mem_bytes;
        }
        const up = Object.keys(sessions).length;
        return {
            machine: machineUsage(up, total), sessions, sampled: new Date().toISOString(),
        };
    }

    tick(): void {
        this.ticks += 1;
        const { machine, sessions } = this.usage();
        const ts = new Date().toISOString();
        this.emit({ type: "usage", ts, session: null, machine, sessions });
        this.rotateLive();
        this.advanceDemos();
    }

    /** Moves the setup and stack-starting demos so a browser can see progress. */
    advanceDemos(): void {
        const setup = this.sessions.get("s250-setting-up");
        if (setup?.setup?.state === "running" && this.ticks % 10 === 0) {
            const steps = setup.setup.steps.map((step) => ({ ...step }));
            const running = steps.findIndex((step) => step.state === "running");
            const next = steps.findIndex((step) => step.state === "waiting");
            if (running >= 0 && next >= 0) {
                const done = steps[running];
                const waiting = steps[next];
                if (done !== undefined && waiting !== undefined) {
                    done.state = "done";
                    waiting.state = "running";
                    waiting.started = new Date().toISOString();
                }
            }
            this.update({
                ...setup,
                setup: { ...setup.setup, steps },
                summary: {
                    ...setup.summary,
                    session: { ...setup.summary.session, setup: { ...setup.setup, steps } },
                },
            });
        }
        const stack = this.sessions.get("s253-stack-starting");
        if (stack !== undefined && this.ticks % 2 === 0) {
            const order = ["stopped", "starting", "healthy", "unhealthy"] as const;
            const services = stack.stack.services.map((service, index) => {
                const status = order[(index + this.ticks) % order.length] ?? "starting";
                return { ...service, status };
            });
            this.update({ ...stack, stack: { ...stack.stack, services } });
        }
    }

    /** The live card's lead activity changes every tick, so a reload is not required. */
    rotateLive(): void {
        const current = this.sessions.get("s239-live");
        if (current === undefined) {
            return;
        }
        const steps = [
            { tool: "edit", summary: "packages/api/src/refunds.ts" },
            { tool: "read", summary: "the carrier maximum spec" },
        ];
        const step = steps[this.ticks % steps.length] ?? steps[0];
        this.update({
            ...current,
            activity: {
                lead: {
                    kind: "tool",
                    since: new Date().toISOString(),
                    tool: step?.tool ?? "edit",
                    summary: step?.summary ?? "",
                },
            },
        });
    }

    /**
     * `GET /themes`: the built-ins, `solar` (dark with a warm accent, layer keys included)
     * and `legacy` (the old ten keys only, so the UI derives the layers). `broken` is the
     * terminal block short of `red`.
     */
    themes(): ThemesResponse {
        const solar = {
            ...BUILTIN_THEMES.dark, accent: "#e0a63a", link: "#f2c14e",
            terminal: { ...BUILTIN_THEMES.dark.terminal, blue: "#e0a63a" },
        };
        const legacy = {
            bg: "#0f1216", surface: "#171b21", border: "#2a313b", text: "#e6e9ee",
            muted: "#8b95a3", accent: "#6c9cff", ok: "#3fb66f", warn: "#e0a63a",
            fail: "#f06565", link: "#8ab4ff",
            terminal: {
                ...BUILTIN_THEMES.dark.terminal,
                foreground: "#e6e9ee", background: "#0f1216",
            },
        };
        const short: Record<string, string> = { ...BUILTIN_THEMES.dark.terminal };
        delete short["red"];
        const broken = validate_palette({ ...BUILTIN_THEMES.dark, terminal: short });
        return {
            themes: [
                ...THEME_BUILTIN_NAMES.map((name) => ({
                    name, source: "builtin" as const, palette: BUILTIN_THEMES[name],
                })),
                { name: "solar", source: "user", palette: solar },
                { name: "legacy", source: "user", palette: legacy },
            ],
            invalid: broken.ok ? [] : [{
                name: "broken", path: "/home/fixture/.spinner/themes/broken.json",
                missing: broken.missing, reason: broken.reason,
            }],
        };
    }

    settingsResponse(): SettingsResponse {
        return { settings: this.settings, path: "/home/fixture/.spinner/settings.yaml" };
    }

    /** `PUT /sessions/:dir/short-name`, with the daemon's sentences. */
    putShortName(dir: string, body: Record<string, unknown>, response: ServerResponse): void {
        const current = this.sessions.get(dir);
        if (current === undefined) {
            sendJson(response, { error: `no session ${dir}` }, 404);
            return;
        }
        const { session } = current.summary;
        const name = String(body["short_name"] ?? "").trim();
        const state = current.stack.state;
        if (state === "up" || state === "starting") {
            const word = state === "up" ? "up" : "spinning up";
            const error = `The stack of ${session.id} is ${word}, and its addresses carry the `
                + "short name; spin it down, then change the short name.";
            sendJson(response, { error }, 409);
            return;
        }
        const problem = short_name_problem(name, session.id);
        if (problem !== null) {
            sendJson(response, { error: problem }, 400);
            return;
        }
        const keep = current.board?.prs ?? [];
        const next = view(
            dir, { ...session, short_name: name }, current.stack, keep, current.agents_running,
        );
        this.update(next);
        sendJson(response, { session: next });
    }

    /** `PUT /settings`: the theme must be `system`, a built-in or a listed custom theme. */
    putSettings(body: Record<string, unknown>, response: ServerResponse): void {
        const theme = body["theme"];
        const known = [THEME_SYSTEM, ...this.themes().themes.map((t) => t.name)];
        if (typeof theme !== "string" || !known.includes(theme)) {
            sendJson(response, { error: `unknown theme ${String(theme)}` }, 400);
            return;
        }
        this.settings = body as unknown as Settings;
        const ts = new Date().toISOString();
        this.emit({ type: "settings", ts, session: null, settings: this.settings });
        for (const view of this.sessions.values()) {
            this.emit({
                type: "session.updated", ts, session: view.summary.dir,
                data: this.presented(view),
            });
        }
        sendJson(response, this.settingsResponse());
    }

    /** The plugin's switch, by the rule the daemon decides by. */
    pluginOn(loaded: LoadedFixturePlugin): boolean {
        const block = this.settings.integrations?.[loaded.plugin.id];
        return plugin_enabled(block, loaded.default_enabled);
    }

    /** The slices of the plugins that are on. A plugin that is off hides its own. */
    shownSlices(
        slices: Record<string, PluginJson> | undefined,
    ): Record<string, PluginJson> | undefined {
        const shown: Record<string, PluginJson> = {};
        for (const loaded of this.plugins) {
            const slice = slices?.[loaded.plugin.id];
            if (slice !== undefined && this.pluginOn(loaded)) {
                shown[loaded.plugin.id] = slice;
            }
        }
        return Object.keys(shown).length === 0 ? undefined : shown;
    }

    /** The view as the UI gets it, without the slices of the plugins that are off. */
    presented(view: SessionView): SessionView {
        const shown = { ...view };
        delete shown.plugins;
        const plugins = this.shownSlices(view.plugins);
        return plugins === undefined ? shown : { ...shown, plugins };
    }

    /** A project's row as the UI gets it, as `presented`. */
    presentedProject(project: ProjectView): ProjectView {
        const shown = { ...project };
        delete shown.plugins;
        const plugins = this.shownSlices(project.plugins);
        return plugins === undefined ? shown : { ...shown, plugins };
    }

    /** One row per plugin, as the daemon's host answers them. */
    integrations(): IntegrationView[] {
        const projects = [...this.projects.values()].map((item) => item.project);
        return this.plugins.map((loaded) => {
            const { id, label } = loaded.plugin;
            if (!this.pluginOn(loaded)) {
                return { id, name: label, enabled: false, state: PLUGIN_STATE_OFF, detail: "" };
            }
            const own = { ...this.settings.integrations?.[id] };
            delete own[PLUGIN_SWITCH_KEY];
            const { state, detail } = loaded.plugin.status(projects, own);
            const agents = loaded.plugin.agents?.();
            return {
                id, name: label, enabled: true, state, detail,
                ...(agents === undefined ? {} : { agents }),
            };
        });
    }

    /** Puts each plugin's slice on the sessions and the projects it seeds. */
    seed(plugins: readonly LoadedFixturePlugin[]): void {
        this.plugins = plugins;
        for (const { plugin } of plugins) {
            for (const [dir, view] of this.sessions) {
                const slice = plugin.sessions[view.summary.session.id];
                if (slice !== undefined) {
                    this.sessions.set(dir, {
                        ...view, plugins: { ...view.plugins, [plugin.id]: slice },
                    });
                }
            }
            for (const [name, item] of this.projects) {
                const slice = plugin.projects[name];
                if (slice !== undefined) {
                    const slices = { ...item.project.plugins, [plugin.id]: slice };
                    this.projects.set(name, {
                        ...item,
                        spec: `${item.spec}${plugin.specs[name] ?? ""}`,
                        project: { ...item.project, plugins: slices },
                        summary: { ...item.summary, plugins: slices },
                    });
                }
            }
        }
    }

    mission(dir: string): string {
        return this.pipeline.mission(dir);
    }

    rewrite(dir: string, author: string, change: (text: string) => string): void {
        this.pipeline.rewrite(dir, author, change);
    }

    emit(event: SpinnerEvent): void {
        for (const socket of this.sockets) {
            socket.send(JSON.stringify(event));
        }
    }

    update(view: SessionView): void {
        const next = this.login.withLogin(view);
        const dir = next.summary.dir;
        const known = this.sessions.has(dir);
        this.sessions.set(dir, next);
        const ts = new Date().toISOString();
        const type = known ? "session.updated" : "session.created";
        this.emit({ type, ts, session: dir, data: next });
    }

    start(
        action: JobAction,
        dir: string | null,
        work: (log: (line: string) => void) => Promise<string | null>,
    ): Job {
        this.counter += 1;
        const job: Job = {
            id: `j-${this.counter}`, action, session: dir, state: "running",
            started: new Date().toISOString(), finished: null, log: [], error: null,
        };
        this.jobs.set(job.id, job);
        const event = () => ({ ts: new Date().toISOString(), session: job.session, job: job.id });
        this.emit({ type: "job.started", ...event(), data: { ...job } });
        const log = (line: string) => {
            job.log.push(line);
            this.emit({ type: "job.log", ...event(), line });
        };
        void work(log).then(
            (created) => {
                job.session = created ?? job.session;
                job.state = "ok";
                job.finished = new Date().toISOString();
                this.emit({ type: "job.finished", ...event(), ok: true, data: { ...job } });
            },
            (error: unknown) => {
                job.state = "failed";
                job.error = error instanceof Error ? error.message : String(error);
                job.finished = new Date().toISOString();
                this.emit({
                    type: "job.finished", ...event(), ok: false, error: job.error,
                    data: { ...job },
                });
            },
        );
        return job;
    }

    async run(request: IncomingMessage, response: ServerResponse, path: string): Promise<boolean> {
        const body = await readBody(request);
        const spend = /^\/sessions\/([^/]+)\/spend-limit$/.exec(path);
        if (spend !== null) {
            const current = this.sessions.get(decodeURIComponent(spend[1] ?? ""));
            if (current === undefined) {
                sendJson(response, { error: `no session ${spend[1] ?? ""}` }, 404);
                return true;
            }
            const limit = body["limit_usd"];
            const paused_cost = current.summary.session.paused?.cost_usd;
            const cost = current.cost?.usd ?? paused_cost ?? 0;
            if (typeof limit === "number" && limit <= cost) {
                const shown = cost.toFixed(2);
                const message = `The limit must be above this session's current cost of $${shown}.`;
                sendJson(response, { error: message }, 400);
                return true;
            }
            if (limit !== null && typeof limit !== "number") {
                sendJson(response, {
                    error: "`limit_usd` must be a positive number, or null",
                }, 400);
                return true;
            }
            const session = { ...current.summary.session };
            if (limit === null) {
                session.spend_limit_usd = "none";
            } else {
                session.spend_limit_usd = limit;
            }
            delete session.paused;
            const next = {
                ...current,
                summary: { ...current.summary, session },
                spend_limit_usd: limit,
            };
            this.update(next);
            sendJson(response, { session: next });
            return true;
        }
        if (path === "/sessions/extract") {
            // Synchronous, as the daemon: the PRs of the paste against the project's repos.
            const repos = this.projectRepos(body["project"]);
            sendJson(response, extract(String(body["text"] ?? ""), repos));
            return true;
        }
        if (path === "/sessions" && typeof body["text"] === "string") {
            // Chat first (s014): the paste, the ticked PRs, and a lead agent on its terminal.
            const text = body["text"];
            const adopt = (body["adopt"] as string[] | undefined) ?? [];
            const found = extract(text, this.projectRepos(body["project"]));
            const title = provisionalTitle(found, adopt);
            return this.accepted(response, this.create("new", title, adopt, body["project"], text));
        }
        if (path === "/sessions") {
            const title = String(body["title"] ?? "untitled");
            return this.accepted(response, this.create("new", title, [], body["project"]));
        }
        if (path === "/sessions/adopt") {
            const urls = (body["urls"] as string[] | undefined) ?? [];
            const title = String(body["title"] ?? "Adopted");
            return this.accepted(response, this.create("adopt", title, urls, body["project"]));
        }
        if (await this.agentRoute(response, path, body)) {
            return true;
        }
        const setupRetry = /^\/sessions\/([^/]+)\/setup\/retry$/.exec(path);
        if (setupRetry !== null) {
            const dir = setupRetry[1] ?? "";
            const current = this.sessions.get(dir);
            if (current === undefined) {
                sendJson(response, { error: `no session ${dir}` }, 404);
                return true;
            }
            return this.accepted(response, this.setupJob(current, true));
        }
        const match = /^\/sessions\/([^/]+)\/(up|down|close)$/.exec(path);
        const current = match === null ? undefined : this.sessions.get(match[1] ?? "");
        if (match === null || current === undefined) {
            return false;
        }
        const action = match[2] as "up" | "down" | "close";
        if (action === "up" && current.summary.dir.startsWith("s250")) {
            return this.accepted(response, this.setupJob(current, false));
        }
        if (action === "up" && current.summary.dir.startsWith("s252")) {
            return this.accepted(response, this.setupJob(current, true));
        }
        return this.accepted(response, this.act(action, current));
    }

    /** A setup job the notice can show. `fail` ends it at once so the red strip is visible. */
    setupJob(current: SessionView, fail: boolean): Job {
        const dir = current.summary.dir;
        const line = "step 2 of 5: web: running npm install --legacy-peer-deps "
            + "since 2026-12-01T12:00:00.000Z";
        return this.start("setup", dir, async (log) => {
            log(line);
            if (fail) {
                throw new Error("Setup failed: web: npm ERR! peer dep.");
            }
            await new Promise((resolve) => setTimeout(resolve, 60_000));
            return null;
        });
    }

    /**
     * `POST /sessions/:dir/agents` and
     * `.../agents/:name/{prompt,steer,abort,stop,compact,model}`. A compaction leaves pi's
     * summary in the window, so the agent's figure drops to 6 %. `model` sets the agent's.
     */
    async agentRoute(
        response: ServerResponse,
        path: string,
        body: Record<string, unknown>,
    ): Promise<boolean> {
        const commands = "prompt|steer|abort|stop|compact|model|model-retry";
        const route = new RegExp(`^/sessions/([^/]+)/agents(?:/([^/]+)/(${commands}))?$`);
        const match = route.exec(path);
        const current = this.sessions.get(match?.[1] ?? "");
        if (match === null || current === undefined) {
            return false;
        }
        const dir = current.summary.dir;
        const name = match[2] ?? String(body["name"]);
        const emit = (event: PiEvent) => this.agentEvent(dir, name, event);
        if (match[3] === undefined) {
            const base = current.summary.session;
            const agents = {
                ...base.agents,
                [name]: {
                    harness: "rpc" as const,
                    model: String(body["model"] ?? "fixture/default"),
                    process: "idle" as const,
                },
            };
            const summary = { ...current.summary, session: { ...base, agents } };
            const next = { ...current, summary, agents_running: [...current.agents_running, name] };
            this.update(next);
            sendJson(response, { name, pi_session_id: "pi-1", first_turn: "started" }, 201);
        } else if (!current.agents_running.includes(name)) {
            const process = current.summary.session.agents[name]?.process ?? "exited";
            sendJson(response, { error: `agent ${name} is not running`, process }, 409);
        } else if (match[3] === "prompt" || match[3] === "steer") {
            const paused = current.summary.session.paused?.reason === "spend";
            if (paused && body["source"] === "operator") {
                const message = "This session is paused at its spending limit. "
                    + "Raise or remove the limit to lift the pause.";
                sendJson(response, { error: message }, 409);
                return true;
            }
            // As the daemon: a message from the operator ends the session's wait on him.
            if (body["source"] === "operator" && (current.waiting_on_operator ?? null) !== null) {
                this.update({ ...current, waiting_on_operator: null });
            }
            await sleep(this.promptHoldMs);
            const key = `${dir}/${name}`;
            const text = String(body["text"]);
            // As the daemon: his message is the next turn, and its own tries end.
            this.retries.clear(dir, name);
            const playing = this.turns.get(key);
            if (this.compacting.has(key)) {
                // As the daemon: pi takes no message while it compacts, so it is held.
                this.held.set(key, [...(this.held.get(key) ?? []), text]);
                sendJson(response, { ok: true, disposition: "held" });
            } else if (playing !== undefined) {
                // As pi: a message into a running turn waits for the end of its tool calls.
                playing.steer(text);
                sendJson(response, { ok: true, disposition: "queued" });
            } else if (match[3] === "steer") {
                sendJson(response, { ok: true });
            } else {
                this.reply(dir, name, text);
                sendJson(response, { ok: true, disposition: "started" });
            }
        } else if (match[3] === "stop") {
            // As the daemon: the agent leaves `agents_running` and its process reads `idle`.
            const base = current.summary.session;
            const spec = base.agents[name];
            const agents = spec === undefined ? base.agents : {
                ...base.agents, [name]: { ...spec, process: "idle" as const },
            };
            const summary = { ...current.summary, session: { ...base, agents } };
            const running = current.agents_running.filter((item) => item !== name);
            this.update({ ...current, summary, agents_running: running });
            sendJson(response, { ok: true });
        } else if (match[3] === "model-retry") {
            // As the daemon: `try again` starts the turn now, `stop trying` ends its tries.
            if (body["command"] === "stop") {
                this.retries.stop(dir, name);
            } else {
                this.retries.now(dir, name);
            }
            sendJson(response, { ok: true });
        } else if (match[3] === "compact") {
            this.update(withContext(current, { [name]: COMPACTED_PCT }));
            sendJson(response, { ok: true });
        } else if (match[3] === "model") {
            const base = current.summary.session;
            const spec = base.agents[name];
            const agents = spec === undefined ? base.agents : {
                ...base.agents, [name]: { ...spec, model: String(body["model"]) },
            };
            const summary = { ...current.summary, session: { ...base, agents } };
            this.update({ ...current, summary });
            sendJson(response, { ok: true });
        } else {
            if (match[3] === "abort") {
                // As the daemon: his Stop ends the turn that plays, and its own tries.
                const playing = this.turns.get(`${dir}/${name}`);
                if (playing === undefined) {
                    emit({ type: "agent_settled", aborted: true });
                } else {
                    playing.stop();
                }
                this.retries.stop(dir, name);
            }
            sendJson(response, { ok: true });
        }
        return true;
    }

    accepted(response: ServerResponse, job: Job): true {
        sendJson(response, { job }, 202);
        return true;
    }

    /**
     * The Projects view's routes, as the daemon answers them: the list, a project's page, a
     * save (a spec without the project's `name:` is refused with the daemon's reason), a new
     * project, a delete (refused for an example and while a session uses it) and the
     * re-attach of `update its copy`.
     */
    async projectRoute(
        request: IncomingMessage,
        response: ServerResponse,
        method: string,
        path: string,
    ): Promise<boolean> {
        if (path === "/projects" && method === "GET") {
            const projects = [...this.projects.values()];
            sendJson(response, { projects: projects.map((p) => this.presentedProject(p.project)) });
            return true;
        }
        if (path === "/projects/help" && method === "GET") {
            sendJson(response, { doc: "/home/fixture/spinner/docs/STACK_SPEC.md",
                example: PROJECT_EXAMPLE_TEXT });
            return true;
        }
        if (path === "/projects" && method === "POST") {
            const spec = String((await readBody(request))["spec"] ?? "");
            const name = /^name:\s*(\S+)/m.exec(spec)?.[1];
            if (name === undefined || this.projects.has(name)) {
                const reason = name === undefined
                    ? "the spec does not load: missing string `name`"
                    : `a project "${name}" exists; pick another name`;
                sendJson(response, { error: reason }, name === undefined ? 400 : 409);
                return true;
            }
            const made = fixtureProject({
                name, path: `/home/fixture/.spinner/projects/${name}/spinner.yaml`,
                source: "home", repos: [], services: [],
            }, spec);
            this.projects.set(name, made);
            sendJson(response, { project: made.project }, 201);
            return true;
        }
        const attach = /^\/sessions\/([^/]+)\/attach$/.exec(path);
        const attached = this.sessions.get(attach?.[1] ?? "");
        if (attached !== undefined && method === "POST") {
            const project = String((await readBody(request))["project"]);
            const job = this.start("attach", attached.summary.dir, async (log) => {
                await sleep(STEP_DELAY_MS);
                log(`project ${project} attached; the session's copy of the spec is new`);
                const now = this.sessions.get(attached.summary.dir);
                // The new copy says which address the session shows from here on.
                if (now !== undefined && !this.share.writesIdAddresses(project)) {
                    const stack = { ...now.stack, shown_address: "name" as const };
                    const keep = now.board?.prs ?? [];
                    this.update(view(
                        now.summary.dir, now.summary.session, stack, keep, now.agents_running,
                    ));
                }
                return null;
            });
            return this.accepted(response, job);
        }
        if (await this.renameRoute(request, response, method, path)) {
            return true;
        }
        const match = /^\/projects\/([^/]+)(\/spec)?$/.exec(path);
        if (match === null) {
            return false;
        }
        const found = this.projects.get(decodeURIComponent(match[1] ?? ""));
        if (found === undefined) {
            sendJson(response, { error: `no project "${match[1]}"` }, 404);
            return true;
        }
        const name = found.project.name;
        if (method === "PUT" && match[2] !== undefined) {
            const spec = String((await readBody(request))["spec"] ?? "");
            const named = /^name:\s*(\S+)/m.exec(spec)?.[1];
            if (!found.writable) {
                sendJson(response, { error: `${found.project.path} is tracked; copy it` }, 409);
            } else if (named !== name) {
                const reason = named === undefined
                    ? "the spec does not load: missing string `name`"
                    : `the spec's name is "${named}"; it must be "${name}"`;
                sendJson(response, { error: reason }, 400);
            } else {
                const saved = { ...found, spec };
                this.projects.set(name, saved);
                sendJson(response, this.projectDetail(saved));
            }
            return true;
        }
        if (method === "DELETE") {
            const users = this.projectDetail(found).sessions;
            if (!found.writable || users.length > 0) {
                const reason = found.writable
                    ? `the sessions ${users.map((u) => u.dir).join(", ")} use ${name}`
                    : `${found.project.path} is under examples/, not the home`;
                sendJson(response, { error: reason }, 409);
            } else {
                this.projects.delete(name);
                sendJson(response, { ok: true });
            }
            return true;
        }
        sendJson(response, this.projectDetail(found));
        return true;
    }

    /**
     * `GET` and `POST /projects/:name/rename`, as the daemon answers them: the blockers a
     * test set (`POST /fixture/rename-blocker`), the refusals of a name, and the rename.
     */
    async renameRoute(
        request: IncomingMessage,
        response: ServerResponse,
        method: string,
        path: string,
    ): Promise<boolean> {
        const asked = /^\/projects\/([^/]+)\/rename$/.exec(path)?.[1];
        if (asked === undefined) {
            return false;
        }
        const found = this.projects.get(decodeURIComponent(asked));
        if (found === undefined) {
            sendJson(response, { error: `no project "${asked}"` }, 404);
            return true;
        }
        const from = found.project.name;
        const blockers = this.renameBlockers.get(from) ?? [];
        if (method === "GET") {
            sendJson(response, { blockers });
            return true;
        }
        const to = String((await readBody(request))["to"] ?? "").trim();
        if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(to)) {
            const rule = "A project's name is lower-case letters, digits and dashes.";
            sendJson(response, { error: `"${to}" cannot be a project's name. ${rule}` }, 400);
        } else if (this.projects.has(to)) {
            const where = to === from
                ? `the project is named "${to}" already`
                : `a project "${to}" exists at ${this.projects.get(to)?.project.path ?? ""}; ` +
                    "pick another name";
            sendJson(response, { error: where }, 409);
        } else if (!found.writable) {
            const tracked = `${found.project.path} is tracked by the repository; copy it`;
            sendJson(response, { error: tracked }, 409);
        } else if (blockers.length > 0) {
            sendJson(response, { error: blockers.join(" "), blockers }, 409);
        } else {
            sendJson(response, this.projectDetail(this.renameProject(found, to)));
        }
        return true;
    }

    /**
     * The rename itself: the project under its new name in the same place of the list, its
     * sessions and their addresses, the default project, and the event every window gets.
     */
    renameProject(found: FixtureProject, to: string): FixtureProject {
        const from = found.project.name;
        const from_path = found.project.path;
        const to_path = from_path.replace(`/${from}/spinner.yaml`, `/${to}/spinner.yaml`);
        const renamed: FixtureProject = {
            ...found,
            project: { ...found.project, name: to, path: to_path },
            spec: found.spec.replace(/^name:\s*\S+/m, `name: ${to}`),
        };
        this.projects = new Map([...this.projects].map(([name, item]) =>
            (name === from ? [to, renamed] : [name, item])));
        this.renameBlockers.delete(from);
        this.login.renamed(from, to);
        const ts = new Date().toISOString();
        this.emit({ type: "project.renamed", ts, session: null, from, to, from_path, to_path });
        const chosen = this.settings.default_project;
        if (chosen === from || chosen === from_path) {
            const default_project = chosen === from ? to : to_path;
            this.settings = { ...this.settings, default_project };
            this.emit({ type: "settings", ts, session: null, settings: this.settings });
        }
        const moved = (view: SessionView): SessionView => {
            const session = { ...view.summary.session, project: to };
            // SAFETY: the text is the stack's own JSON with one label of its addresses changed.
            const stack = JSON.parse(JSON.stringify(view.stack)
                .replaceAll(`.${from}.localhost`, `.${to}.localhost`)) as SessionView["stack"];
            return { ...view, summary: { ...view.summary, session }, stack };
        };
        for (const view of [...this.sessions.values()]) {
            if (view.summary.session.project === from) {
                this.update(moved(view));
            }
        }
        for (const [dir, view] of this.archived) {
            if (view.summary.session.project === from) {
                this.archived.set(dir, moved(view));
            }
        }
        return renamed;
    }

    /** `GET /projects/:name`: the stored project and the live sessions that use it. */
    projectDetail(found: FixtureProject): ProjectDetailResponse {
        const name = found.project.name;
        const sessions = [...this.sessions.values()]
            .filter((item) => item.summary.session.project === name)
            .map((item) => ({
                dir: item.summary.dir, id: item.summary.session.id,
                title: item.summary.session.title, stack: item.stack.state,
            }));
        const project = this.presentedProject(found.project);
        const summary = { ...found.summary };
        delete summary.plugins;
        const detail = { ...found, project, summary, sessions };
        return project.plugins === undefined
            ? detail
            : { ...detail, summary: { ...summary, plugins: project.plugins } };
    }

    /** The repos of the project a body names, by name or by spec path; none without one. */
    projectRepos(project: unknown): string[] {
        const found = PROJECTS.find((item) => item.name === project || item.path === project);
        return found === undefined ? [] : found.repos;
    }

    /**
     * `POST /sessions` and `/sessions/adopt` as one job. With `text` (chat first), the PRs
     * are the adopted URLs on their repos and a `lead` tty agent runs from the start, so the
     * session opens on its terminal.
     */
    create(
        action: "new" | "adopt", title: string, urls: string[], project: unknown, text?: string,
    ): Job {
        const id = `s${100 + this.counter}`;
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const dir = `${id}-${slug || "session"}`;
        const prs = urls.map((url, index) => {
            const parts = /\/([^/]+)\/pull\/(\d+)/.exec(url);
            return parts === null
                ? pr(500 + index, "web")
                : pr(Number(parts[2]), parts[1] ?? "web", { url });
        });
        // The session records the project's name, as the daemon's attach does, also when
        // the body named the spec by its path.
        const named = PROJECTS.find((item) => item.path === project)?.name ?? project;
        const base = session({
            id, slug: slug || "session", title, created: new Date().toISOString(),
            stage: urls.length > 0 ? "peer-review" : "planned",
            ...(typeof named === "string" ? { project: named } : {}),
        });
        const stack = stackView(id, typeof project === "string" ? "down" : "none");
        // The directory exists before the lead, as the daemon's `new_session` does.
        this.update(view(dir, base, stack, prs, []));
        const fail = this.takeFailure();
        return this.start(action, dir, async (log) => {
            log("creating worktrees");
            await sleep(700);
            const install = "running PATH=/Users/op/.local/share/fnm/node-versions"
                + "/v18.20.8/installation/bin:$PATH npm install --legacy-peer-deps";
            log(install);
            await sleep(700);
            if (fail) {
                throw new Error("the worktree setup failed");
            }
            log("starting lead");
            const current = this.sessions.get(dir);
            if (current !== undefined && text !== undefined) {
                this.update({
                    ...current,
                    agents_running: ["lead"],
                    summary: {
                        ...current.summary,
                        session: {
                            ...current.summary.session,
                            agents: {
                                lead: {
                                    harness: "rpc",
                                    model: "fixture/default",
                                    process: "running",
                                },
                            },
                        },
                    },
                });
            }
            await sleep(400);
            return dir;
        });
    }

    act(action: "up" | "down" | "close", current: SessionView): Job {
        const dir = current.summary.dir;
        const base = current.summary.session;
        const keep = { prs: current.board?.prs ?? [], agents: current.agents_running };
        // A stack whose stack spec writes the id keeps the address with the id.
        const shown = current.stack.shown_address === "id" ? { shown_address: "id" as const } : {};
        const put = (next: typeof base, state: "up" | "down" | "starting") => {
            const stack = { ...stackView(base.id, state), ...shown };
            this.update(view(dir, next, stack, keep.prs, keep.agents));
        };
        return this.start(action, dir, async (log) => {
            log(`${action} ${dir}`);
            await sleep(STEP_DELAY_MS);
            if (action === "up") {
                put(base, "starting");
                log("starting services");
                await sleep(STEP_DELAY_MS * 3);
                put(base, "up");
                log("all services healthy");
            } else if (action === "down") {
                put(base, "down");
            } else {
                this.sessions.delete(dir);
                this.archived.set(dir, current);
                this.emit({ type: "session.closed", ts: new Date().toISOString(), session: dir });
                log("session archived");
            }
            return null;
        });
    }

    /** Mission, threads, previews, pipeline jobs and context files (see `pipeline.ts`). */
    async m2(
        request: IncomingMessage, response: ServerResponse, method: string, path: string,
    ): Promise<boolean> {
        const write = method === "POST" || method === "PUT";
        const body = write ? await readBody(request) : {};
        return this.pipeline.handle(method, path, body, response);
    }

    /** The check lines of the plugins that are on, each under `<plugin>.<id>`. */
    pluginChecks(project: string): ProjectCheckLine[] {
        return this.plugins.filter((loaded) => this.pluginOn(loaded)).flatMap(({ plugin }) =>
            (plugin.checks?.(project) ?? []).map((line) => (
                { ...line, id: `${plugin.id}.${line.id}` }
            )));
    }

    /** The log of the fix of a plugin's check line; null when no plugin has the line. */
    pluginFix(project: string, line: string): string[] | null {
        for (const loaded of this.plugins) {
            const { plugin } = loaded;
            const prefix = `${plugin.id}.`;
            if (line.startsWith(prefix) && plugin.fix !== undefined && this.pluginOn(loaded)) {
                return plugin.fix(project, line.slice(prefix.length));
            }
        }
        return null;
    }

    /** The approvals of the plugins that are on, as the daemon's `GET /approvals` lists them. */
    approvals(): ApprovalView[] {
        return this.plugins.filter((loaded) => this.pluginOn(loaded))
            .flatMap(({ plugin }) => plugin.approvals?.() ?? []);
    }

    /**
     * `POST /approvals/:id/approve` and `/refuse`: one answer, once, with the phrase when
     * one is asked. The plugin's fixture part moves its state; the windows get the event.
     */
    async approvalRoute(
        request: IncomingMessage, response: ServerResponse, method: string, path: string,
    ): Promise<boolean> {
        const match = /^\/approvals\/([^/]+)\/(approve|refuse)$/.exec(path);
        if (method !== "POST" || match === null) {
            return false;
        }
        const id = decodeURIComponent(match[1] ?? "");
        const loaded = this.plugins.find(({ plugin }) =>
            (plugin.approvals?.() ?? []).some((approval) => approval.id === id));
        const approval = loaded?.plugin.approvals?.().find((entry) => entry.id === id);
        if (loaded === undefined || approval === undefined) {
            sendJson(response, { error: `no approval ${id}` }, 404);
            return true;
        }
        if (approval.state !== "waiting") {
            const error = `Approval ${id} was ${approval.state}. An approval takes one answer.`;
            sendJson(response, { error }, 409);
            return true;
        }
        const body = await readBody(request);
        const approve = match[2] === "approve";
        if (approve && approval.phrase !== undefined && body["phrase"] !== approval.phrase) {
            sendJson(response, { error: `Type ${approval.phrase} to approve this.` }, 400);
            return true;
        }
        const ts = new Date().toISOString();
        const answered: ApprovalView = {
            ...approval, state: approve ? "approved" : "refused", answered: ts,
            answered_by: "operator",
        };
        loaded.plugin.answerApproval?.(id, approve ? "approved" : "refused");
        this.emit({ type: "approval.changed", ts, session: approval.session ?? null,
            data: answered });
        sendJson(response, { approval: answered });
        return true;
    }

    /** A request under `/projects/:name/<id>/` of a plugin of the build that is on. */
    async pluginProjectRoute(
        request: IncomingMessage, response: ServerResponse, method: string, path: string,
    ): Promise<boolean> {
        const match = /^\/projects\/([^/]+)\/([a-z][a-z0-9-]*)\/(.+)$/.exec(path);
        const loaded = this.plugins.find((entry) => entry.plugin.id === match?.[2]);
        const route = loaded?.plugin.projectRoute;
        if (match === null || loaded === undefined || route === undefined) {
            return false;
        }
        const project = decodeURIComponent(match[1] ?? "");
        if (!this.pluginOn(loaded) || !this.projects.has(project)) {
            sendJson(response, { error: `no route ${path}` }, 404);
            return true;
        }
        const body = method === "POST" ? await readBody(request) : {};
        // SAFETY: `readBody` answers the parsed JSON object of the request.
        const answer = route({ method, project, rest: match[3] ?? "", body: body as PluginBlock });
        sendJson(response, answer.body, answer.status);
        return true;
    }

    /** A request under `/sessions/:dir/<id>/` of a plugin of the build, on the stored view. */
    async pluginRoute(
        request: IncomingMessage, response: ServerResponse, method: string, path: string,
    ): Promise<boolean> {
        const match = /^\/sessions\/([^/]+)\/([^/]+)\/(.+)$/.exec(path);
        const loaded = this.plugins.find((entry) => entry.plugin.id === match?.[2]);
        if (match === null || loaded === undefined) {
            return false;
        }
        const { plugin } = loaded;
        if (!this.pluginOn(loaded)) {
            const error = `${plugin.label} is off. Turn it on in Settings \u203a Integrations.`;
            sendJson(response, { error }, 409);
            return true;
        }
        const dir = match[1] ?? "";
        const view = this.sessions.get(dir);
        if (view === undefined) {
            sendJson(response, { error: `no session ${dir}` }, 404);
            return true;
        }
        const body = method === "POST" || method === "PUT" ? await readBody(request) : {};
        const answer = plugin.route({
            method,
            rest: match[3] ?? "",
            // SAFETY: `readBody` answers the parsed JSON object of the request.
            body: body as PluginBlock,
            slice: view.plugins?.[plugin.id],
        });
        if (answer.stored !== undefined) {
            const plugins = { ...view.plugins };
            delete plugins[plugin.id];
            if (answer.stored.slice !== undefined) {
                plugins[plugin.id] = answer.stored.slice;
            }
            this.update({ ...view, plugins });
        }
        sendJson(response, answer.body, answer.status);
        return true;
    }

    async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const [path = "/", search = ""] = (request.url ?? "/").split("?");
        const method = request.method ?? "GET";
        if (this.away() && !path.startsWith("/fixture/")) {
            request.socket.destroy();
            return;
        }
        if (method === "GET" && this.uiDir !== null
            && serveBuiltUi(this.uiDir, request.headers.host, path, response)) {
            return;
        }
        if (path.includes("/terminals") && !path.endsWith("/socket")) {
            const body = method === "POST" ? await readBody(request) : {};
            if (fixtureTerminals.handle(method, path, this.sessions, response, body)) {
                return;
            }
        }
        if (path.startsWith("/skills") || path === "/fixture/skills") {
            const body = method === "POST" ? await readBody(request) : {};
            if (this.skills.handle(method, path, new URLSearchParams(search), body, response)) {
                return;
            }
        }
        if (/^\/sessions\/[^/]+\/database(\/|$)/.test(path)) {
            const body = method === "POST" ? await readBody(request) : {};
            const session = this.sessions.get(path.split("/")[2] ?? "");
            // A session with no project has no database, as on the daemon.
            const has = session === undefined
                ? undefined
                : session.summary.session.project !== undefined;
            const params = new URLSearchParams(search);
            if (this.database.handle(method, path, params, body, has, response)) {
                return;
            }
        }
        if (await this.pluginRoute(request, response, method, path)) {
            return;
        }
        if (await this.pluginProjectRoute(request, response, method, path)) {
            return;
        }
        if (await this.approvalRoute(request, response, method, path)) {
            return;
        }
        if (FILES_ROUTE.test(path)) {
            const body = method === "PUT" || method === "POST" ? await readBody(request) : {};
            if (this.files.handle(method, path, search, body, response)) {
                return;
            }
        }
        if (CODE_ROUTE.test(path)) {
            const body = method === "POST" ? await readBody(request) : {};
            if (this.code.handle(method, path, search, body, response)) {
                return;
            }
        }
        if (LIBRARY_ROUTE.test(path) || path === LIBRARY_PUBLISH_CONTROL) {
            const body = method === "POST" ? await readBody(request) : {};
            if (this.library.handle(method, path, search, body, response)) {
                return;
            }
        }
        if (REPO_UPDATE_ROUTE.test(path) || path === REPO_UPDATE_CONTROL) {
            const body = method === "POST" ? await readBody(request) : {};
            if (this.repoUpdate.handle(method, path, body, response)) {
                return;
            }
        }
        const fish = /^\/sessions\/([^/]+)\/subagents\//.exec(path)?.[1];
        const subagents = this.sessions.get(fish ?? "")?.subagents;
        if (fish !== undefined && handleGoldfish(method, path, subagents, response)) {
            return;
        }
        if (this.login.page(path, response)) {
            return;
        }
        if (/^\/(projects|fixture|sessions\/[^/]+\/services)\//.test(path)) {
            const body = method === "POST" || method === "PUT" ? await readBody(request) : {};
            if (this.login.handle(method, path, body, response)) {
                return;
            }
        }
        if (path.startsWith("/projects/") || path.startsWith("/fixture/")) {
            const body = method === "POST" ? await readBody(request) : {};
            if (this.share.handle(method, path, body, response)) {
                return;
            }
        }
        if (await this.projectRoute(request, response, method, path)) {
            return;
        }
        if (await this.m2(request, response, method, path)) {
            return;
        }
        const dir = /^\/sessions\/([^/]+)$/.exec(path)?.[1];
        const jobId = /^\/jobs\/([^/]+)$/.exec(path)?.[1];
        if (method === "POST" && path === "/fixture/fail-next") {
            this.failNextNew = true;
            sendJson(response, { ok: true });
        } else if (method === "POST" && path === "/fixture/rename-blocker") {
            // `{ project, blockers }`: what `GET /projects/:name/rename` answers from now.
            const body = await readBody(request);
            const blockers = body["blockers"];
            this.renameBlockers.set(
                String(body["project"]),
                Array.isArray(blockers) ? blockers.map(String) : [],
            );
            sendJson(response, { ok: true });
        } else if (method === "POST" && path === "/fixture/empty") {
            this.empty();
            sendJson(response, { ok: true });
        } else if (method === "POST" && path === "/fixture/compacting") {
            const body = await readBody(request);
            const done = this.compact(
                String(body["session"]), String(body["agent"]), body["on"] === true,
            );
            sendJson(
                response,
                done ? { ok: true } : { error: "the agent is already in that state" },
                done ? 200 : 409,
            );
        } else if (method === "POST" && path === "/fixture/build") {
            const body = await readBody(request);
            const awayMs = Number(body["away_ms"] ?? 0);
            if (!(awayMs >= 0 && awayMs <= FIXTURE_WAIT_MS_MAX)) {
                sendJson(response, { error: `away_ms is 0 to ${FIXTURE_WAIT_MS_MAX}` }, 400);
            } else {
                this.restart("commit" in body ? String(body["commit"]) : undefined, awayMs);
                sendJson(response, { ok: true, commit: this.commit });
            }
        } else if (method === "POST" && path === "/fixture/slow-prompt") {
            const ms = Number((await readBody(request))["ms"]);
            if (!(ms >= 0 && ms <= FIXTURE_WAIT_MS_MAX)) {
                sendJson(response, { error: `ms is 0 to ${FIXTURE_WAIT_MS_MAX}` }, 400);
            } else {
                this.promptHoldMs = ms;
                sendJson(response, { ok: true });
            }
        } else if (method === "POST" && /^\/sessions\/[^/]+\/(uploads|attachments)$/.test(path)) {
            // As the daemon: the file is saved under the session, and the box gets its chip.
            const body = await readBody(request);
            const name = path.endsWith("/uploads") ? String(body["name"]) : "pasted.png";
            sendJson(response, { name, path: `${path.split("/").at(-1)}/${name}` });
        } else if (method === "POST" && path === "/fixture/turn") {
            const body = await readBody(request);
            const script = parseTurnScript(body);
            const refused = typeof script === "string"
                ? script
                : this.playTurn(String(body["session"]), String(body["agent"]), script);
            sendJson(
                response,
                refused === null ? { ok: true } : { error: refused },
                refused === null ? 200 : 400,
            );
        } else if (method === "POST" && path === "/fixture/merge-next") {
            const done = this.mergeNext(String((await readBody(request))["session"]));
            sendJson(
                response,
                done ? { ok: true } : { error: "no open pull request in a group" },
                done ? 200 : 409,
            );
        } else if (method === "POST" && path === "/fixture/subagent-end") {
            const body = await readBody(request);
            const state = body["state"];
            const options: Parameters<FixtureDaemon["endSubagent"]>[1] = {};
            if (typeof body["run"] === "string") {
                options.run = body["run"];
            }
            if (typeof body["step"] === "number") {
                options.step = body["step"];
            }
            if (state === "done" || state === "failed" || state === "stopped") {
                options.state = state;
            }
            if (typeof body["tokens"] === "number") {
                options.tokens = body["tokens"];
            }
            if (typeof body["usd"] === "number") {
                options.usd = body["usd"];
            }
            const done = this.endSubagent(String(body["session"]), options);
            sendJson(
                response,
                done ? { ok: true } : { error: "no matching running subagent" },
                done ? 200 : 409,
            );
        } else if (method === "POST" && path === "/fixture/subagents") {
            const body = await readBody(request);
            const subagents = Array.isArray(body["subagents"])
                // SAFETY: fixture control body supplies GoldfishView entries for UI proofs.
                ? (body["subagents"] as GoldfishView[])
                : undefined;
            const proc = body["lead_process"];
            const leadProcess = proc === "running" || proc === "idle" ? proc : undefined;
            const ok = this.setSubagents(String(body["session"]), subagents, leadProcess);
            sendJson(
                response,
                ok ? { ok: true } : { error: `no session ${String(body["session"])}` },
                ok ? 200 : 404,
            );
        } else if (method === "GET" && path === "/archive") {
            sendJson(response, {
                sessions: [...this.archived.values()].map((item) => ({ view: item })),
            });
        } else if (method === "GET" && path.startsWith("/archive/") && path.endsWith("/size")) {
            sendJson(response, { bytes: 4096, files: 12, truncated: false });
        } else if (method === "POST" && path.startsWith("/archive/") && path.endsWith("/restore")) {
            const name = path.split("/")[2] ?? "";
            const found = this.archived.get(name);
            if (found === undefined) {
                sendJson(response, { error: `no archived session ${name}` }, 404);
            } else if (this.sessions.has(name)) {
                sendJson(response, { error: `a live session already uses ${name}` }, 409);
            } else {
                this.archived.delete(name);
                this.update(found);
                sendJson(response, { ok: true });
            }
        } else if (method === "POST" && path.startsWith("/archive/") && path.endsWith("/reveal")) {
            sendJson(response, { ok: true });
        } else if (method === "DELETE" && path.startsWith("/archive/")) {
            const name = path.split("/")[2] ?? "";
            if (!this.archived.has(name)) {
                sendJson(response, { error: `no archived session ${name}` }, 404);
            } else {
                this.archived.delete(name);
                sendJson(response, { ok: true });
            }
        } else if (method === "GET" && path === "/sessions") {
            const sessions = [...this.sessions.values()].map((item) => this.presented(item));
            sendJson(response, { sessions });
        } else if (method === "GET" && dir !== undefined && this.sessions.has(dir)) {
            const found = this.sessions.get(dir);
            sendJson(response, { session: found === undefined ? found : this.presented(found) });
        } else if (method === "GET" && /\/agents\/[^/]+\/transcript$/.test(path)) {
            // The whole transcript each time: the finished messages. An agent whose last
            // event came 14 minutes ago: a working agent then reads as quiet.
            const parts = path.split("/");
            const key = `${parts[2]}/${parts[4]}`;
            const page: AgentTranscriptResponse = {
                reset: true,
                next: this.seqs.get(key) ?? 0,
                events: this.history.get(key) ?? [],
                running: false,
                prompt: null,
                compacting: this.compacting.has(key),
                active: new Date(Date.now() - 14 * 60_000).toISOString(),
            };
            sendJson(response, page);
        } else if (method === "GET" && path === "/models") {
            sendJson(response, this.models.list());
        } else if (method === "POST" && path === "/models/refresh") {
            sendJson(response, this.models.refresh(this.takeFailure()));
        } else if (method === "GET" && path === "/approvals") {
            sendJson(response, { approvals: this.approvals() });
        } else if (method === "GET" && path === "/jobs") {
            sendJson(response, { jobs: [...this.jobs.values()] });
        } else if (method === "GET" && jobId !== undefined && this.jobs.has(jobId)) {
            sendJson(response, { job: this.jobs.get(jobId) });
        } else if (method === "GET" && path === "/settings") {
            sendJson(response, this.settingsResponse());
        } else if (method === "PUT" && /^\/sessions\/[^/]+\/short-name$/.test(path)) {
            this.putShortName(path.split("/")[2] ?? "", await readBody(request), response);
        } else if (method === "PUT" && path === "/settings") {
            this.putSettings(await readBody(request), response);
        } else if (method === "GET" && path === "/themes") {
            sendJson(response, this.themes());
        } else if (method === "GET" && path === "/usage") {
            sendJson(response, this.usage());
        } else if (method === "GET" && path === "/costs") {
            const query = new URLSearchParams(search);
            const report = costsReport(query, [...this.sessions.values()]);
            sendJson(response, report.body, report.status);
        } else if (method === "GET" && path === "/integrations") {
            sendJson(response, { integrations: this.integrations() });
        } else if (method === "GET" && path === "/health") {
            sendJson(response, {
                ok: true,
                home: "/home/fixture/.spinner",
                home_default: true,
                started: this.started,
                build: { version: "0.35.0", commit: this.commit, built: null },
                ui_commit: this.commit,
            });
        } else if (method === "POST" && path === "/poll") {
            sendJson(response, { ok: true, at: new Date().toISOString() });
        } else if (method === "POST" && (await this.run(request, response, path))) {
            return;
        } else if (method === "POST") {
            sendJson(response, { error: `no route ${path}` }, 404);
        } else {
            sendPreview(request, response);
        }
    }
}

export function startFixture(
    port: number = FIXTURE_PORT,
    plugins: readonly LoadedFixturePlugin[] = [],
    uiDir: string | null = null,
) {
    const daemon = new FixtureDaemon();
    daemon.uiDir = uiDir;
    daemon.seed(plugins);
    const sampler = setInterval(() => daemon.tick(), USAGE_TICK_MS);
    sampler.unref();
    const server = createServer((request, response) => {
        daemon
            .handle(request, response)
            .catch((error: unknown) => sendJson(response, { error: String(error) }, 500));
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        const terminal = fixtureTerminals.upgrade(
            request,
            socket,
            head,
            daemon.sessions,
            (req, sock, extra, on) => sockets.handleUpgrade(req, sock, extra, on),
        );
        if (terminal) {
            return;
        }
        if (path !== EVENTS_PATH || daemon.away()) {
            socket.destroy();
            return;
        }
        sockets.handleUpgrade(request, socket, head, (ws) => {
            daemon.sockets.add(ws);
            ws.on("close", () => daemon.sockets.delete(ws));
        });
    });
    server.listen(port, DAEMON_HOST);
    server.on("listening", () => {
        daemon.port = (server.address() as AddressInfo).port;
    });
    // The daemon rides along for tests that reach past HTTP.
    return Object.assign(server, { daemon });
}

if (import.meta.url === `file://${process.argv[1]}`) {
    startFixture(FIXTURE_PORT, await loadFixturePlugins(), process.env[FIXTURE_UI_ENV] ?? null);
    console.log(`Fixture daemon on http://localhost:${FIXTURE_PORT} (events at ${EVENTS_PATH})`);
}
