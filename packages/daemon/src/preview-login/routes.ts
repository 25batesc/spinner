// Signing a preview in. `POST /sessions/:dir/services/:service/login` passes the gate like
// every route and answers a one-use address on the service's own host. The two routes under
// `/__spinner/login/` are reached through the proxy from that host; the gate admits them by
// the token alone (`gate.ts`), and they answer the same one sentence for every refusal.
import type { Context, Hono } from "hono";
import {
    PREVIEW_LOGIN_REASONS, PREVIEW_LOGIN_RESULTS, is_site_path, session_hosts,
} from "@spinner/protocol";
import type {
    ErrorResponse,
    PreviewLoginReason,
    PreviewLoginResponse,
    PreviewLoginResult,
} from "@spinner/protocol";
import { account_values } from "../accounts.js";
import type { EventBus } from "../event-bus.js";
import { LOGIN_REFUSED, SPINNER_PATH_PREFIX } from "../gate.js";
import type { SpinnerHome } from "../home.js";
import { find_session, read_session } from "../store/session-store.js";
import { service_url, session_spec_or_null } from "../views/session-view.js";
import { hostname } from "../stack/compose.js";
import { PROXY_PORT_DEFAULT } from "../stack/runner.js";
import { session_login_routes, session_logins } from "./live.js";
import { login_nonce, login_page, login_page_headers } from "./page.js";
import { ensure_login_route, type LoginProxy } from "./route.js";
import type { LoginGrant, LoginTokens } from "./tokens.js";

/** Bytes of the report's body: a result and a reason are a few dozen. */
const REPORT_BODY_MAX = 256;

export interface PreviewLoginDeps {
    home: SpinnerHome;
    /** Directory `find_spec` searches when it resolves a session's project. */
    cwd: string;
    log: (line: string) => void;
    bus: EventBus;
    tokens: LoginTokens;
    /** The port this daemon listens on: where the proxy sends the sign-in path. */
    daemon_port: () => number;
    proxy: LoginProxy;
}

class Refused extends Error {
    constructor(
        message: string,
        readonly status: 400 | 404 | 409,
    ) {
        super(message);
    }
}

function error_body(error: string): ErrorResponse {
    return { error };
}

/**
 * The address of a new sign-in, or the reason there is none. The service, its host and the
 * proxy's port are the session's own; the `login` and its account are the project's as its
 * spec is now (`live.ts`).
 */
async function issue_login(
    deps: PreviewLoginDeps,
    dir: string,
    service: string,
    next: unknown,
): Promise<string> {
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        throw new Refused(`no session ${dir}`, 404);
    }
    const spec = session_spec_or_null(summary);
    if (spec?.services[service] === undefined) {
        throw new Refused(`${summary.dir} has no service ${service}`, 404);
    }
    if (next !== undefined && !is_site_path(next)) {
        throw new Refused("`next` must be a path on the service's host, such as /orders", 400);
    }
    const logins = session_logins(deps.home, deps.cwd, summary, spec);
    if (!logins.ok) {
        throw new Refused(logins.why, 409);
    }
    const found = logins.logins[service];
    if (found === undefined) {
        throw new Refused(`The service ${service} has no \`login\` in the project file.`, 409);
    }
    const account = found.login.account;
    if (account_values(deps.home, logins.project, account, found.account) === null) {
        throw new Refused(
            `The account ${account} is not entered; enter it under Accounts on the ` +
                "project's page.",
            409,
        );
    }
    const host = summary.session.stack.hosts?.[service];
    const label = spec.services[service]?.host;
    if (summary.session.stack.state !== "up" || host === undefined || label === undefined) {
        throw new Refused(
            `The stack of ${summary.session.id} is not up; start it, then sign in.`,
            409,
        );
    }
    const http_port = spec.proxy?.http_port ?? PROXY_PORT_DEFAULT;
    const base = service_url(host, http_port);
    // The page is opened at the shown address; the other address of the service is the
    // same service, so a page a person reloads there is answered too.
    const hosts = session_hosts(summary.session, spec)
        .map((part) => new URL(service_url(hostname(label, part), http_port)).host);
    const grant: LoginGrant = { dir: summary.dir, service, hosts };
    // A stack that an older build brought up has no sign-in route yet: it gets it here.
    const refused = await ensure_login_route(deps.proxy, {
        summary,
        spec,
        logins: session_login_routes(logins, spec, deps.daemon_port()),
        host: new URL(base).host,
        http_port,
    });
    if (refused !== null) {
        throw new Refused(refused, 409);
    }
    const token = deps.tokens.issue(grant);
    const query = `next=${encodeURIComponent(next ?? "/")}`;
    return `${base}${SPINNER_PATH_PREFIX}login/${token}?${query}`;
}

/** The page for a grant, or null when the session, the login or the account is gone. */
function page_for(
    deps: PreviewLoginDeps,
    grant: LoginGrant,
    token: string,
    next: string,
): { html: string; nonce: string } | null {
    const read = read_session(deps.home, grant.dir);
    const spec = read.ok ? session_spec_or_null(read.summary) : null;
    if (!read.ok || spec === null) {
        return null;
    }
    // Read again here, not kept with the token: the page fills by the rules as they are now.
    const logins = session_logins(deps.home, deps.cwd, read.summary, spec);
    const found = logins.ok ? logins.logins[grant.service] : undefined;
    if (!logins.ok || found === undefined) {
        return null;
    }
    const values = account_values(deps.home, logins.project, found.login.account, found.account);
    if (values === null) {
        return null;
    }
    const nonce = login_nonce();
    const html = login_page({
        service: grant.service,
        login: found.login,
        values,
        next,
        report: `${SPINNER_PATH_PREFIX}login/${token}/done`,
        nonce,
    });
    return { html, nonce };
}

interface Report {
    result: PreviewLoginResult;
    reason?: PreviewLoginReason;
}

/** The report's body, or null for anything but a known result and a known reason. */
function parse_report(text: string): Report | null {
    if (text.length > REPORT_BODY_MAX) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return null;
    }
    const said_result: unknown = "result" in parsed ? parsed.result : undefined;
    const said_reason: unknown = "reason" in parsed ? parsed.reason : undefined;
    const result = PREVIEW_LOGIN_RESULTS.find((known) => known === said_result);
    if (result === undefined) {
        return null;
    }
    const reason = PREVIEW_LOGIN_REASONS.find((known) => known === said_reason);
    return reason === undefined ? { result } : { result, reason };
}

export function mount_preview_login_routes(app: Hono, deps: PreviewLoginDeps): void {
    const refused = (c: Context) => c.json(error_body(LOGIN_REFUSED), 403);

    app.post("/sessions/:dir/services/:service/login", async (c) => {
        let next: unknown;
        try {
            const text = await c.req.text();
            const input: unknown = text.trim() === "" ? {} : JSON.parse(text);
            next = typeof input === "object" && input !== null && "next" in input
                ? input.next
                : undefined;
        } catch {
            return c.json(error_body("the body must be JSON: {next?: string}"), 400);
        }
        try {
            const url = await issue_login(deps, c.req.param("dir"), c.req.param("service"), next);
            const body: PreviewLoginResponse = { url };
            return c.json(body);
        } catch (error) {
            if (error instanceof Refused) {
                return c.json(error_body(error.message), error.status);
            }
            throw error;
        }
    });

    app.get(`${SPINNER_PATH_PREFIX}login/:token`, (c) => {
        const token = c.req.param("token");
        const grant = deps.tokens.take("page", token, c.req.header("host"));
        const asked = c.req.query("next");
        const next = is_site_path(asked) ? asked : "/";
        const page = grant === null ? null : page_for(deps, grant, token, next);
        if (page === null) {
            return refused(c);
        }
        return c.body(page.html, 200, login_page_headers(page.nonce));
    });

    app.post(`${SPINNER_PATH_PREFIX}login/:token/done`, async (c) => {
        const report = parse_report(await c.req.text());
        const grant = deps.tokens.take("report", c.req.param("token"), c.req.header("host"));
        if (grant === null || report === null) {
            return refused(c);
        }
        const why = report.reason === undefined ? "" : ` (${report.reason})`;
        deps.log(`preview sign-in ${grant.dir}/${grant.service}: ${report.result}${why}`);
        deps.bus.publish({
            type: "preview.login",
            ts: new Date().toISOString(),
            session: grant.dir,
            service: grant.service,
            ...report,
        });
        return c.body(null, 204);
    });
}
