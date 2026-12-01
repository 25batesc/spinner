// The terminal is a shell on a local port, so these checks are stricter than the rest
// of the daemon. Other routes keep the permissive CORS they already have.
import { DAEMON_HOST } from "@spinner/protocol";

export interface GateInput {
    method: string;
    origin: string | undefined;
    host: string | undefined;
    content_type: string | undefined;
    /** The port the daemon is actually listening on. */
    port: number;
    /** Extra page origins that may open a terminal: `SPINNER_UI_ORIGINS`, for a dev server. */
    extra_origins?: readonly string[];
}

export type GateResult =
    | { ok: true; origin: string | undefined }
    | { ok: false; status: 403 | 415; error: string };

const ORIGIN_REFUSED = "This origin cannot open a terminal.";
const HOST_REFUSED = "The terminal only answers on localhost.";
const TYPE_REFUSED = "Send the terminal body as application/json.";

/** The environment variable that names extra page origins, comma-separated. */
export const UI_ORIGINS_ENV = "SPINNER_UI_ORIGINS";

/** At most this many extra origins are read; a dev setup names one. */
const EXTRA_ORIGINS_MAX = 8;

/**
 * True for the daemon's own page only: `http://localhost:<port>` or `http://127.0.0.1:<port>`
 * with the daemon's port. The match is exact on host AND port. A preview is
 * `web.s17.localhost`, so a suffix match would let that page open a shell; and any other
 * program on this machine that serves a page (the app a session is building, on its own
 * port) is `http://localhost:<another port>`, so "any loopback port" would let that page
 * open one too.
 */
export function daemon_origin(origin: string, port: number): boolean {
    return origin === `http://localhost:${port}` || origin === `http://${DAEMON_HOST}:${port}`;
}

/** The origins `SPINNER_UI_ORIGINS` names (a Vite dev server in front of a real daemon). */
export function extra_origins(env: NodeJS.ProcessEnv): string[] {
    const text = env[UI_ORIGINS_ENV] ?? "";
    return text.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "")
        .slice(0, EXTRA_ORIGINS_MAX);
}

/** No Origin (curl, the tests), the daemon's own page, or a named extra origin. */
export function origin_allowed(
    origin: string | undefined, port: number, extra: readonly string[] = [],
): boolean {
    if (origin === undefined || origin === "") {
        return true;
    }
    // `null` is a sandboxed artifact frame. It is never the daemon's page.
    if (origin === "null") {
        return false;
    }
    return daemon_origin(origin, port) || extra.includes(origin);
}

/** DNS rebinding sends a foreign Host. Only the daemon's own loopback names pass. */
export function host_allowed(host: string | undefined, port: number): boolean {
    if (host === undefined || port <= 0) {
        return false;
    }
    return host === `${DAEMON_HOST}:${port}` || host === `localhost:${port}`;
}

export function gate_terminal(input: GateInput): GateResult {
    if (!host_allowed(input.host, input.port)) {
        return { ok: false, status: 403, error: HOST_REFUSED };
    }
    if (!origin_allowed(input.origin, input.port, input.extra_origins)) {
        return { ok: false, status: 403, error: ORIGIN_REFUSED };
    }
    const writes = input.method === "POST" || input.method === "DELETE";
    if (writes && !json_type(input.content_type)) {
        return { ok: false, status: 415, error: TYPE_REFUSED };
    }
    const echoed = input.origin !== undefined && input.origin !== "" ? input.origin : undefined;
    return { ok: true, origin: echoed };
}

function json_type(value: string | undefined): boolean {
    if (value === undefined) {
        return false;
    }
    const media = value.split(";")[0]?.trim().toLowerCase();
    return media === "application/json";
}

export function is_terminal_http(path: string): boolean {
    return /^\/sessions\/[^/]+\/terminals(\/[^/]+)?$/.test(path);
}

export function terminal_socket_path(path: string): { dir: string; id: string } | null {
    const match = /^\/sessions\/([^/]+)\/terminals\/([0-9a-f]{32})\/socket$/.exec(path);
    const dir = match?.[1];
    const id = match?.[2];
    if (dir === undefined || id === undefined) {
        return null;
    }
    return { dir, id };
}
