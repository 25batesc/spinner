// Makes sure the proxy sends the sign-in path of a session to the daemon before a sign-in
// address is answered. `up` writes the route; a stack that an older build brought up has
// none, so the sign-in request writes it with the same writer (`write_session_routes`) and
// then asks the proxy until the path answers as the daemon does. Nothing is started,
// stopped or restarted: the proxy watches its directory (`--providers.file.watch=true`,
// `stack/docker.ts`) and takes a changed file by itself.
import { request as http_request } from "node:http";
import type { SessionSummary, StackSpec } from "@spinner/protocol";
import { LOGIN_REFUSED, LOGIN_ROUTE_PROBE_PATH } from "../gate.js";
import type { SpinnerHome } from "../home.js";
import type { LoginRoute } from "../stack/host-service.js";
import { running_proxy_dir, write_session_routes } from "../stack/runner.js";

/**
 * How long a sign-in request waits for the proxy to take a route file it just wrote. The
 * proxy reloads on a file event and applies at most one new configuration every two seconds
 * (Traefik's `providersThrottleDuration`), so the route is live within a few seconds.
 */
export const LOGIN_ROUTE_WAIT_MS = 6_000;

/** The pause between two questions to the proxy. */
const LOGIN_ROUTE_POLL_MS = 250;

/** Questions to the proxy in one wait, whatever the clock says. */
const LOGIN_ROUTE_POLLS_MAX = 40;

/** One question's bound; the proxy is on loopback. */
const LOGIN_ROUTE_PROBE_MS = 1_000;

/** The proxy as a sign-in sees it. The daemon's own asks Docker and the proxy's port. */
export interface LoginProxy {
    /** The directory the running proxy watches; null when there is none to write to. */
    dir(): Promise<string | null>;
    /** True when `/__spinner/` on `host` (with its port unless 80) reaches the daemon. */
    route_live(host: string, http_port: number): Promise<boolean>;
    /** `LOGIN_ROUTE_WAIT_MS` when absent. Tests shorten it. */
    wait_ms?: number;
}

export function machine_login_proxy(home: SpinnerHome): LoginProxy {
    return { dir: () => running_proxy_dir(home), route_live };
}

/**
 * Asks the proxy on loopback, with the service's Host, for a sign-in path that has no
 * token. The daemon's gate answers that with 403 and its one sentence; the app, or a proxy
 * without the route, answers anything else. `fetch` would drop the Host header.
 */
function route_live(host: string, http_port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const path = LOGIN_ROUTE_PROBE_PATH;
        const request = http_request(
            { host: "127.0.0.1", port: http_port, path, headers: { Host: host } },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                    const body = Buffer.concat(chunks).toString("utf8");
                    resolve(response.statusCode === 403 && body.includes(LOGIN_REFUSED));
                });
            },
        );
        request.setTimeout(LOGIN_ROUTE_PROBE_MS, () => request.destroy());
        request.on("error", () => resolve(false));
        request.end();
    });
}

export interface RouteInput {
    summary: SessionSummary;
    /** The session's own spec copy. */
    spec: StackSpec;
    /** Every sign-in route of the session, as `up` writes them. */
    logins: LoginRoute[];
    /** The Host of the service that is signing in, and the proxy's port. */
    host: string;
    http_port: number;
}

/**
 * Null when the route is in the proxy's file and the proxy answers by it; else one sentence
 * for the 409. Writing is idempotent: a file that already holds the routes is not touched.
 */
export async function ensure_login_route(
    proxy: LoginProxy,
    input: RouteInput,
): Promise<string | null> {
    const { summary, spec, logins } = input;
    const id = summary.session.id;
    const dir = await proxy.dir();
    if (dir === null) {
        return `The proxy of ${id} was not found; run up again, then sign in.`;
    }
    write_session_routes(dir, summary, spec, summary.session.stack.processes ?? {}, logins);
    const wait_ms = proxy.wait_ms ?? LOGIN_ROUTE_WAIT_MS;
    const started = Date.now();
    for (let poll = 0; poll < LOGIN_ROUTE_POLLS_MAX; poll += 1) {
        if (await proxy.route_live(input.host, input.http_port)) {
            return null;
        }
        if (Date.now() - started >= wait_ms) {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, LOGIN_ROUTE_POLL_MS));
    }
    return (
        `The proxy does not send the sign-in path of ${input.host} to Spinner yet; ` +
        "try again in a moment, or run up again."
    );
}
