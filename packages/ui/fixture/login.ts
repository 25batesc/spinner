// The fixture's side of signing a preview in: a project's accounts, the sign-in address of a
// session's service, and a page on that address that stands in for the daemon's own. What
// is "entered" is in memory: the project `webshop` starts with its account entered, every
// other with it missing. `POST /fixture/login-result` picks how the next sign-ins end.
import type { ServerResponse } from "node:http";

import type {
    PreviewLoginReason,
    PreviewLoginResult,
    ProjectAccountView,
    ProjectCheckLine,
    ServiceView,
    SessionView,
    SpinnerEvent,
} from "@spinner/protocol";
import { PREVIEW_LOGIN_REASONS, PREVIEW_LOGIN_RESULTS } from "@spinner/protocol";

/** The part of the fixture daemon these routes use. */
export interface LoginHost {
    sessions: Map<string, SessionView>;
    update(next: SessionView): void;
    emit(event: SpinnerEvent): void;
}

/** The one service of a fixture stack that has a `login`. */
const LOGIN_SERVICE = "web";
const ACCOUNT = "dev";
const LABEL = "Your acme dev account";
/** Projects whose spec has no `accounts`: the example, and one that asks nothing. */
const NO_ACCOUNTS = new Set(["sample-stack", "notes"]);
/** How long the stand-in page shows its line before it reports and moves on. */
const SIGN_IN_MS = 700;

interface End {
    result: PreviewLoginResult;
    reason?: PreviewLoginReason;
}

export class LoginFixture {
    private readonly entered = new Set<string>(["webshop"]);
    private readonly open = new Map<string, { dir: string; next: string }>();
    private counter = 0;
    /** How the next sign-ins end. */
    end: End = { result: "signed-in" };

    constructor(private readonly host: LoginHost) {}

    accounts(project: string): ProjectAccountView[] {
        if (NO_ACCOUNTS.has(project)) {
            return [];
        }
        return [{
            name: ACCOUNT,
            label: LABEL,
            fields: ["email", "password"],
            services: [LOGIN_SERVICE],
            entered: this.entered.has(project),
        }];
    }

    /** The `account.dev` line of a project's check, after its repo lines. */
    checkLines(project: string): ProjectCheckLine[] {
        return this.accounts(project).map((account) => ({
            id: `account.${account.name}`,
            name: `account ${account.name}`,
            state: account.entered ? "ok" : "missing",
            detail: `${account.entered ? "entered" : "not entered"}; signs in to web`,
            ...(account.entered ? {} : { help: "Enter it under Accounts on the project's page." }),
        }));
    }

    /** A session's view with its `web` service's `login`, as the daemon sends it. */
    withLogin(view: SessionView): SessionView {
        const project = view.summary.session.project;
        if (project === undefined || NO_ACCOUNTS.has(project)) {
            return view;
        }
        const login = { account: ACCOUNT, label: LABEL, entered: this.entered.has(project) };
        const has = (service: ServiceView): boolean =>
            service.name === LOGIN_SERVICE && service.url !== null;
        const services = view.stack.services.map((service) =>
            has(service) ? { ...service, login } : service,
        );
        return { ...view, stack: { ...view.stack, services } };
    }

    /** A project was renamed: whether its account is entered follows the name. */
    renamed(from: string, to: string): void {
        if (this.entered.delete(from)) {
            this.entered.add(to);
        }
    }

    private setEntered(project: string, entered: boolean): void {
        if (entered) {
            this.entered.add(project);
        } else {
            this.entered.delete(project);
        }
        for (const view of this.host.sessions.values()) {
            if (view.summary.session.project === project) {
                this.host.update(this.withLogin(view));
            }
        }
    }

    /** Answers the account routes, the sign-in route and the result switch; else false. */
    handle(
        method: string,
        path: string,
        body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const send = (answer: object, status = 200): true => {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(answer));
            return true;
        };
        if (method === "POST" && path === "/fixture/login-result") {
            const result = PREVIEW_LOGIN_RESULTS.find((known) => known === body["result"]);
            const reason = PREVIEW_LOGIN_REASONS.find((known) => known === body["reason"]);
            if (result === undefined) {
                return send({ error: "`result` must be signed-in, already or by-hand" }, 400);
            }
            this.end = reason === undefined ? { result } : { result, reason };
            return send({ ok: true });
        }
        const account = /^\/projects\/([^/]+)\/accounts(?:\/([^/]+))?$/.exec(path);
        if (account !== null) {
            return this.accountRoute(method, account[1] ?? "", account[2], body, send);
        }
        const login = /^\/sessions\/([^/]+)\/services\/([^/]+)\/login$/.exec(path);
        if (login !== null && method === "POST") {
            return this.loginRoute(login[1] ?? "", login[2] ?? "", body, send);
        }
        return false;
    }

    private accountRoute(
        method: string,
        encoded: string,
        name: string | undefined,
        body: Record<string, unknown>,
        send: (answer: object, status?: number) => true,
    ): boolean {
        const project = decodeURIComponent(encoded);
        if (name === undefined) {
            return method === "GET" && send({ accounts: this.accounts(project) });
        }
        const known = this.accounts(project).find((entry) => entry.name === name);
        if (known === undefined) {
            return send({ error: `the project ${project} has no account "${name}"` }, 404);
        }
        if (method === "DELETE") {
            this.setEntered(project, false);
            return send({ accounts: this.accounts(project) });
        }
        if (method !== "PUT") {
            return false;
        }
        const values = body["values"];
        const given = typeof values === "object" && values !== null ? Object.keys(values) : [];
        const lacking = known.fields.find((field) => !given.includes(field));
        if (lacking !== undefined) {
            const error = `\`values.${lacking}\` is required: the account has `
                + known.fields.join(", ");
            return send({ error }, 400);
        }
        // The fixture keeps that the account is entered and none of what was typed.
        this.setEntered(project, true);
        return send({ accounts: this.accounts(project) });
    }

    private loginRoute(
        dir: string,
        name: string,
        body: Record<string, unknown>,
        send: (answer: object, status?: number) => true,
    ): boolean {
        const view = this.host.sessions.get(dir);
        const service = view?.stack.services.find((entry) => entry.name === name);
        if (view === undefined || service === undefined || service.url === null) {
            return send({ error: `no service ${name} in ${dir}` }, 404);
        }
        if (service.login === undefined) {
            const error = `The service ${name} has no \`login\` in the project file.`;
            return send({ error }, 409);
        }
        if (!service.login.entered) {
            const error = `The account ${service.login.account} is not entered; enter it under `
                + "Accounts on the project's page.";
            return send({ error }, 409);
        }
        if (view.stack.state !== "up") {
            const id = view.summary.session.id;
            return send({ error: `The stack of ${id} is not up; start it, then sign in.` }, 409);
        }
        this.counter += 1;
        const token = this.counter.toString(16).padStart(64, "0");
        const next = typeof body["next"] === "string" ? body["next"] : "/";
        this.open.set(token, { dir, next });
        const query = `next=${encodeURIComponent(next)}`;
        return send({ url: `${service.url}/__spinner/login/${token}?${query}` });
    }

    /**
     * The stand-in for the daemon's sign-in page, on a service's host: its line, then where
     * the real one would go. The `preview.login` event follows as the daemon publishes it.
     * False for a path that is no open sign-in.
     */
    page(path: string, response: ServerResponse): boolean {
        const token = /^\/__spinner\/login\/([0-9a-f]{64})$/.exec(path)?.[1];
        const open = token === undefined ? undefined : this.open.get(token);
        if (token === undefined || open === undefined) {
            if (!path.startsWith("/__spinner/")) {
                return false;
            }
            response.writeHead(403, { "content-type": "application/json" });
            const error = "This sign-in address is not valid; open the preview from Spinner again.";
            response.end(JSON.stringify({ error }));
            return true;
        }
        this.open.delete(token);
        const end = this.end;
        const target = end.result === "by-hand" ? "/login" : open.next;
        setTimeout(() => {
            const ts = new Date().toISOString();
            const base = { type: "preview.login" as const, ts, session: open.dir };
            this.host.emit({ ...base, service: LOGIN_SERVICE, ...end });
        }, SIGN_IN_MS);
        response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
        response.end([
            "<!doctype html><meta charset=\"utf-8\"><title>Signing in to web</title>",
            "<style>body{color-scheme:light dark;background:Canvas;color:GrayText;",
            "font:13px/1.5 -apple-system,system-ui,sans-serif;margin:0}",
            "p{margin:0;padding:16px 20px}</style>",
            "<p role=\"status\">Signing in to web…</p>",
            `<script>setTimeout(()=>location.replace(${JSON.stringify(target)}),`,
            `${SIGN_IN_MS + 100})</script>`,
        ].join(""));
        return true;
    }
}
