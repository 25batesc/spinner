// One gate for every HTTP route and both WebSockets. Loopback is not enough: a page
// the operator has open can call 127.0.0.1. A request passes only from Spinner's own
// page, a named dev origin, or a caller with no Origin that the browser has not marked
// cross-site (Node, curl).
import { DAEMON_HOST } from "@spinner/protocol";

export interface GateInput {
    method: string;
    origin: string | undefined;
    host: string | undefined;
    content_type: string | undefined;
    /** The port the daemon is actually listening on. */
    port: number;
    /** Extra page origins, `SPINNER_UI_ORIGINS`, read once at start. */
    extra_origins?: readonly string[];
    /** Pathname, no query. The terminal helper fills a terminal path when absent. */
    path?: string;
    referer?: string | undefined;
    sec_fetch_site?: string | undefined;
    /** Terminal writes must be JSON. Other routes do not care. */
    require_json?: boolean;
    /**
     * True when the request is a step of a preview's sign-in whose token is live for this
     * Host and method (`preview-login/tokens.ts`). The caller asks the token store; the gate
     * stays pure.
     */
    login_admitted?: boolean;
}

export type GateResult =
    | { ok: true; origin: string | undefined }
    | { ok: false; status: 403 | 415; error: string; log_key: string | undefined };

/** The environment variable that names extra page origins, comma-separated. */
export const UI_ORIGINS_ENV = "SPINNER_UI_ORIGINS";

/** At most this many extra origins are read; a dev setup names one. */
export const EXTRA_ORIGINS_MAX = 8;

/** How long one refused origin stays quiet in the log. */
export const REFUSAL_LOG_WINDOW_MS = 60_000;

/** Distinct refused origins remembered for the log. Older ones drop first. */
export const REFUSAL_ORIGINS_MAX = 64;

/** An Origin or Host copied into a sentence or a log line, so one header cannot grow it. */
const LABEL_CHARS_MAX = 180;

const TYPE_REFUSED = "Send the terminal body as application/json.";

/** Methods the UI calls. A preflight is told this list, never `*`. */
export const CORS_ALLOW_METHODS = "GET, HEAD, POST, PUT, DELETE, OPTIONS";

/** The only request header the UI sets. */
export const CORS_ALLOW_HEADERS = "content-type";

export function refusal_sentence(page: string, port: number): string {
    const own = `http://${DAEMON_HOST}:${port}`;
    return `This page (${page_label(page)}) is not Spinner's. `
        + `The daemon answers its own page at ${own} only; `
        + "a dev server is named in SPINNER_UI_ORIGINS.";
}

function page_label(page: string): string {
    const clean = page.replace(/[\r\n]/g, "");
    if (clean.length <= LABEL_CHARS_MAX) {
        return clean;
    }
    return `${clean.slice(0, LABEL_CHARS_MAX)}…`;
}

/**
 * True for the daemon's own page only: `http://localhost:<port>` or
 * `http://127.0.0.1:<port>`. The match is exact on host and port. A preview is
 * `web.s17.localhost`, so a suffix match would let that page call the API. Another
 * program on this machine is `http://localhost:<another port>`.
 */
export function daemon_origin(origin: string, port: number): boolean {
    return origin === `http://localhost:${port}` || origin === `http://${DAEMON_HOST}:${port}`;
}

/** The origins `SPINNER_UI_ORIGINS` names, at most `EXTRA_ORIGINS_MAX`, exact text. */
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

/** A named page origin: the daemon's own page or an entry of `SPINNER_UI_ORIGINS`. */
function named_page(
    origin: string | undefined, port: number, extra: readonly string[],
): origin is string {
    if (origin === undefined || origin === "" || origin === "null") {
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

function host_sentence(host: string | undefined, port: number): string {
    const shown = page_label(host ?? "missing");
    const ip = `http://${DAEMON_HOST}:${port}`;
    return `This host (${shown}) is not the daemon. Open Spinner at ${ip} or http://localhost:${port}.`;
}

/** Paths the proxy sends to the daemon from a service's own host. */
export const SPINNER_PATH_PREFIX = "/__spinner/";

/** One sentence for every refused `/__spinner/` request. It does not say which rule failed. */
export const LOGIN_REFUSED =
    "This sign-in address is not valid; open the preview from Spinner again.";

/**
 * The sign-in path the daemon itself asks the proxy for, to learn if the proxy sends the
 * prefix to it (`preview-login/route.ts`). It holds no token, so the answer is the refusal
 * like any other; it is the daemon's own question, so it is not written to the log.
 */
export const LOGIN_ROUTE_PROBE_PATH = `${SPINNER_PATH_PREFIX}login/route`;

/**
 * The step of a preview's sign-in a request asks for, by method and path alone: `GET
 * /__spinner/login/<token>` is the page, `POST /__spinner/login/<token>/done` its report.
 * Any other method or `/__spinner/` path is none.
 */
export function login_step(
    method: string,
    path: string,
): { step: "page" | "report"; token: string } | null {
    const match = /^\/__spinner\/login\/([0-9a-f]{64})(\/done)?$/.exec(path);
    const token = match?.[1];
    if (token === undefined) {
        return null;
    }
    const report = match?.[2] !== undefined;
    if (report ? method !== "POST" : method !== "GET") {
        return null;
    }
    return { step: report ? "report" : "page", token };
}

/**
 * A read of the site route. The 32-hex segment is the capability (`site-key.ts`).
 * Headers cannot tell an artifact's own subresource from an attacker's image, so this
 * path is exempt from Origin and fetch-metadata. The Host check still applies.
 * A write on this path is not a read. `Origin: null` on any other path is refused.
 */
export function site_read(method: string, path: string): boolean {
    if (method !== "GET" && method !== "HEAD") {
        return false;
    }
    return /^\/sessions\/[^/]+\/(files|library)\/site\/[0-9a-f]{32}\//.test(path)
        || /^\/projects\/[^/]+\/library\/site\/[0-9a-f]{32}\//.test(path);
}

function site_write(method: string, path: string): boolean {
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
        return false;
    }
    return /^\/sessions\/[^/]+\/(files|library)\/site\//.test(path)
        || /^\/projects\/[^/]+\/library\/site\//.test(path);
}

/**
 * `same-site` is not enough: `web.s17.localhost` and `localhost` can be one site, and a
 * preview must not call the daemon. An unknown value is refused. A missing header is
 * Node or curl, which pass the metadata check and still face the Origin rule.
 */
function fetch_site(value: string | undefined): "cross-site" | "same-site" | "pass" | "other" {
    if (value === undefined || value === "" || value === "same-origin" || value === "none") {
        return "pass";
    }
    if (value === "cross-site" || value === "same-site") {
        return value;
    }
    return "other";
}

function refuse_page(page: string, port: number): GateResult {
    return {
        ok: false,
        status: 403,
        error: refusal_sentence(page, port),
        log_key: `origin:${page_label(page)}`,
    };
}

function json_type(value: string | undefined): boolean {
    if (value === undefined) {
        return false;
    }
    const media = value.split(";")[0]?.trim().toLowerCase();
    return media === "application/json";
}

/** Host, Origin, fetch metadata, and the artifact exception. Pure: no logging. */
export function gate_request(input: GateInput): GateResult {
    const extra = input.extra_origins ?? [];
    const path = input.path ?? "";
    // The one path that passes from a Host that is not the daemon's: a service's own host,
    // through the proxy. The live token is the proof, so Host, Origin and fetch metadata are
    // not asked; without it nothing under the prefix is answered, from any Host.
    if (path === SPINNER_PATH_PREFIX.slice(0, -1) || path.startsWith(SPINNER_PATH_PREFIX)) {
        if (input.login_admitted === true) {
            return { ok: true, origin: undefined };
        }
        const log_key = path === LOGIN_ROUTE_PROBE_PATH ? undefined : "sign-in address";
        return { ok: false, status: 403, error: LOGIN_REFUSED, log_key };
    }
    if (!host_allowed(input.host, input.port)) {
        return {
            ok: false,
            status: 403,
            error: host_sentence(input.host, input.port),
            log_key: `host:${page_label(input.host ?? "missing")}`,
        };
    }
    // The token in the path is the proof. Do not echo a page origin: the route sets `*`.
    if (site_read(input.method, path)) {
        return { ok: true, origin: undefined };
    }
    if (site_write(input.method, path)) {
        return refuse_page(input.origin ?? "a write to a site file", input.port);
    }
    const site = fetch_site(input.sec_fetch_site);
    if (site === "cross-site" || site === "other") {
        const page = input.origin ?? (site === "cross-site"
            ? "a cross-site request"
            : "a request the browser marked foreign");
        return refuse_page(page, input.port);
    }
    if (site === "same-site" && !named_page(input.origin, input.port, extra)) {
        return refuse_page(input.origin ?? "a same-site request", input.port);
    }
    if (site !== "same-site" && !origin_allowed(input.origin, input.port, extra)) {
        return refuse_page(input.origin ?? "missing", input.port);
    }
    const writes = input.method === "POST" || input.method === "DELETE";
    if (input.require_json === true && writes && !json_type(input.content_type)) {
        return { ok: false, status: 415, error: TYPE_REFUSED, log_key: undefined };
    }
    const echoed = named_page(input.origin, input.port, extra) ? input.origin : undefined;
    return { ok: true, origin: echoed };
}

/** Every terminal route: a session's list and shells, a shell's slot, and `/terminals`. */
export function is_terminal_http(path: string): boolean {
    return path === "/terminals"
        || /^\/sessions\/[^/]+\/terminals(\/[^/]+(\/slot)?)?$/.test(path);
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

/** Terminal HTTP: the same gate, and JSON on writes. */
export function gate_terminal(input: GateInput): GateResult {
    return gate_request({
        ...input,
        path: input.path ?? "/sessions/x/terminals",
        require_json: input.require_json ?? true,
    });
}

/**
 * One line per refused origin per minute. The map is bounded so a flood of origins
 * cannot grow the process. The line is the sentence only: never a body.
 */
export class RefusalLog {
    private readonly at = new Map<string, number>();

    note(key: string, sentence: string, now = Date.now()): string | null {
        const bounded = page_label(key);
        const previous = this.at.get(bounded);
        if (previous !== undefined && now - previous < REFUSAL_LOG_WINDOW_MS) {
            return null;
        }
        if (this.at.size >= REFUSAL_ORIGINS_MAX && !this.at.has(bounded)) {
            const oldest = this.at.keys().next().value;
            if (oldest !== undefined) {
                this.at.delete(oldest);
            }
        }
        this.at.delete(bounded);
        this.at.set(bounded, now);
        return `refused ${bounded}: ${sentence}`;
    }
}
