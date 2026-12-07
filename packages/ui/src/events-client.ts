// Talks to the daemon: one `GET /sessions` for the snapshot and one WebSocket for events.
// The socket opens first so no event is missed while the snapshot loads.
import {
    EVENT_TYPES,
    EVENTS_PATH,
    type AgentCommandResponse,
    type AgentTranscriptResponse,
    type HealthResponse,
    type Job,
    type JobResponse,
    type ModelsRefreshResponse,
    type ModelsResponse,
    type ProjectsResponse,
    type ProjectView,
    type SessionsResponse,
    type Settings,
    type SettingsResponse,
    type SpinnerEvent,
    type ThemesResponse,
    type SpinnerEventType,
    type UsageResponse,
} from "@spinner/protocol";

import { reportWrite, untilAnswered } from "./session-writes.ts";

export const RECONNECT_DELAY_MS_MIN = 500;
export const RECONNECT_DELAY_MS_MAX = 8000;

const KNOWN_TYPES: ReadonlySet<string> = new Set<SpinnerEventType>(EVENT_TYPES);

/**
 * Checks the envelope only (`type`, `ts`, `session`; `session` is null for some job events).
 * The daemon owns the per-type fields, so
 * the UI trusts them; a stricter check here would fork the protocol.
 */
function hasEnvelope(value: unknown): value is SpinnerEvent {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const { type, ts, session } = value as Record<string, unknown>;
    return (
        typeof type === "string" &&
        KNOWN_TYPES.has(type) &&
        typeof ts === "string" &&
        (typeof session === "string" ||
            (session === null &&
                (type.startsWith("job.") ||
                    type === "usage" ||
                    type === "settings" ||
                    type === "approval.changed" ||
                    type === "project.renamed" ||
                    type === "operator.updated")))
    );
}

export function parseEvent(raw: string): SpinnerEvent | null {
    try {
        const value: unknown = JSON.parse(raw);
        return hasEnvelope(value) ? value : null;
    } catch {
        return null;
    }
}

export async function fetchSessions(signal: AbortSignal): Promise<SessionsResponse> {
    const response = await fetch("/sessions", { signal });
    if (!response.ok) {
        throw new Error(`GET /sessions failed with status ${response.status}`);
    }
    return (await response.json()) as SessionsResponse;
}

/** The operator's settings; null from an older daemon without the route. */
export async function fetchSettings(signal: AbortSignal): Promise<Settings | null> {
    const response = await fetch("/settings", { signal });
    if (!response.ok) {
        return null;
    }
    return ((await response.json()) as SettingsResponse).settings;
}

/**
 * The daemon's home when it is not `~/.spinner`, else null. A daemon started with a stray
 * `SPINNER_HOME` shows an empty list; the sidebar names the home so that is not a mystery.
 */
export async function fetchForeignHome(signal: AbortSignal): Promise<string | null> {
    const response = await fetch("/health", { signal });
    if (!response.ok) {
        return null;
    }
    const health = (await response.json()) as HealthResponse;
    return health.home_default === false ? health.home : null;
}

/**
 * The commit of the build the daemon runs, for `useNewBuild.ts`. Null from a daemon outside
 * a git checkout and from one that does not answer its health.
 */
export async function fetchBuildCommit(signal: AbortSignal): Promise<string | null> {
    const response = await fetch("/health", { signal });
    if (!response.ok) {
        return null;
    }
    // SAFETY: the daemon's own route answers its protocol type.
    return ((await response.json()) as HealthResponse).build.commit;
}

/** Where the settings file lives, for the hint in the settings view. */
export async function fetchSettingsPath(signal: AbortSignal): Promise<string | null> {
    const response = await fetch("/settings", { signal });
    if (!response.ok) {
        return null;
    }
    return ((await response.json()) as SettingsResponse).path;
}

/** Replaces the settings; the change comes back as a `settings` event to every window. */
export async function putSettings(settings: Settings): Promise<SettingsResponse> {
    const response = await untilAnswered(fetch("/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
    }));
    if (!response.ok) {
        throw new Error(`PUT /settings failed (${response.status}): ${await response.text()}`);
    }
    return (await response.json()) as SettingsResponse;
}

/** The themes the daemon lists, with the custom files that did not validate. */
export async function fetchThemes(signal: AbortSignal): Promise<ThemesResponse> {
    const response = await fetch("/themes", { signal });
    if (!response.ok) {
        throw new Error(`GET /themes failed with status ${response.status}`);
    }
    return (await response.json()) as ThemesResponse;
}

/** The last usage sample; null from an older daemon without the route. */
export async function fetchUsage(signal: AbortSignal): Promise<UsageResponse | null> {
    const response = await fetch("/usage", { signal });
    if (!response.ok) {
        return null;
    }
    return (await response.json()) as UsageResponse;
}

export async function fetchJobs(signal: AbortSignal): Promise<Job[]> {
    const response = await fetch("/jobs", { signal });
    if (!response.ok) {
        throw new Error(`GET /jobs failed with status ${response.status}`);
    }
    return ((await response.json()) as { jobs: Job[] }).jobs;
}

export async function fetchProjects(signal: AbortSignal): Promise<ProjectView[]> {
    const response = await fetch("/projects", { signal });
    if (!response.ok) {
        throw new Error(`GET /projects failed with status ${response.status}`);
    }
    return ((await response.json()) as ProjectsResponse).projects;
}

/**
 * Runs an action: POSTs the route and returns the job the daemon accepted. The UI never changes
 * a session itself; the change arrives as `session.updated` and `job.*` events. Like every
 * write helper, it reports a write the daemon did not refuse (`session-writes.ts`): that is
 * how the sessions list knows he changed something in a session.
 */
export async function postAction(path: string, body?: unknown): Promise<Job> {
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
    }));
    if (response.status !== 202) {
        const text = await response.text();
        throw new Error(`POST ${path} failed (${response.status}): ${text}`);
    }
    reportWrite("POST", path);
    return ((await response.json()) as JobResponse).job;
}

export async function fetchModels(): Promise<ModelsResponse> {
    const response = await fetch("/models");
    if (!response.ok) {
        throw new Error(`GET /models failed with status ${response.status}`);
    }
    return (await response.json()) as ModelsResponse;
}

/** `POST /models/refresh`: pi refreshes its catalog and the daemon reads the list again. */
export async function refreshModels(): Promise<ModelsRefreshResponse> {
    const response = await untilAnswered(fetch("/models/refresh", { method: "POST" }));
    if (!response.ok) {
        throw new Error(`The model list did not refresh (status ${response.status}).`);
    }
    return (await response.json()) as ModelsRefreshResponse;
}

/** Agent routes answer at once; the effect arrives as `agent.*` events, not in this result. */
export async function postAgent(path: string, body: unknown): Promise<void> {
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    reportWrite("POST", path);
}

/**
 * A message to an agent (`…/prompt`, `…/steer`). Answers what became of it, in the daemon's
 * word: `started` (it began a turn), `queued` (pi keeps it until the running tool calls
 * end), `held` (it waits for a compaction's end); "" when the daemon names none.
 */
export async function postAgentMessage(path: string, body: unknown): Promise<string> {
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    reportWrite("POST", path);
    return ((await response.json()) as AgentCommandResponse).disposition ?? "";
}

/** A `PUT` or a `DELETE` whose answer the page does not need: the event stream brings it. */
export async function sendJson(method: "PUT" | "DELETE", path: string, body?: unknown) {
    const response = await untilAnswered(fetch(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    reportWrite(method, path);
}

/**
 * What a refused `POST` says to the operator: the daemon's own sentence when the body is its
 * `{ error }`, else the route, the status and the body. The route and the JSON around a
 * sentence the daemon wrote for a person only hid it.
 */
export function postFailure(path: string, status: number, body: string): string {
    try {
        const parsed = JSON.parse(body) as { error?: unknown };
        if (typeof parsed.error === "string" && parsed.error !== "") {
            return parsed.error;
        }
    } catch {
        // Not JSON: the raw body below.
    }
    return `POST ${path} failed (${status}): ${body}`;
}

/**
 * A page of the agent's transcript as the daemon holds it: the whole of it for `since` 0,
 * else the events after `since`. Null when the daemon does not know the agent.
 */
export async function fetchTranscript(
    path: string,
    since: number,
    signal: AbortSignal,
): Promise<AgentTranscriptResponse | null> {
    const response = await fetch(`${path}/transcript?since=${since}`, { signal });
    return response.ok ? ((await response.json()) as AgentTranscriptResponse) : null;
}

export interface EventsHandlers {
    onEvent: (event: SpinnerEvent) => void;
    onOpen: () => void;
    onClose: () => void;
}

/** Keeps a socket open, reconnecting with a capped exponential delay. Returns a stop function. */
export function connectEvents(handlers: EventsHandlers): () => void {
    let stopped = false;
    let delay = RECONNECT_DELAY_MS_MIN;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const open = () => {
        socket = new WebSocket(`ws://${location.host}${EVENTS_PATH}`);
        socket.onopen = () => {
            delay = RECONNECT_DELAY_MS_MIN;
            handlers.onOpen();
        };
        socket.onmessage = (message) => {
            const event = typeof message.data === "string" ? parseEvent(message.data) : null;
            if (event === null) {
                console.warn("Ignored a message that is not a SpinnerEvent.");
                return;
            }
            handlers.onEvent(event);
        };
        socket.onclose = () => {
            handlers.onClose();
            if (!stopped) {
                timer = setTimeout(open, delay);
                delay = Math.min(delay * 2, RECONNECT_DELAY_MS_MAX);
            }
        };
    };
    open();

    return () => {
        stopped = true;
        clearTimeout(timer);
        socket?.close();
    };
}
