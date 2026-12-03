// What a session's previews sign in with, read from the project's spec as it is now, not
// from the copy the session took when it was made. A sign-in rule says how a page is filled:
// it is the project's, it holds for every session of the project at once, and adding or
// fixing one must reach a session that has been up for weeks. What the stack is (its
// services, hosts and ports) still comes from the session's own copy and record, because
// that cannot change under a running session. A service the live `login` names that the
// session's stack does not have, or has without a host, is ignored.
import { service_login } from "@spinner/protocol";
import type {
    ServiceLogin,
    ServiceLoginView,
    SessionSummary,
    StackAccount,
    StackSpec,
} from "@spinner/protocol";
import { account_values } from "../accounts.js";
import type { SpinnerHome } from "../home.js";
import type { LoginRoute } from "../stack/host-service.js";
import { project_spec_path, read_spec_file } from "../stack/spec.js";

export interface SessionLogin {
    login: ServiceLogin;
    account: StackAccount;
}

export type SessionLogins =
    | {
          ok: true;
          /** The project's name, which keys its accounts on this machine. */
          project: string;
          /** By service name: only services the session's own stack has, with a host. */
          logins: Record<string, SessionLogin>;
      }
    /** `why` is one sentence for the person: the project is gone or its spec does not load. */
    | { ok: false; why: string };

/**
 * The sign-in rules of a session. `copy` is the session's own spec. The project is resolved
 * as the plugins resolve it (`project_spec_path`); there is no fallback to the copy: a
 * project that is gone has no accounts to enter, so its sessions have no sign-in.
 */
export function session_logins(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    copy: StackSpec,
): SessionLogins {
    const project = summary.session.project;
    const none = "so its previews have no sign-in.";
    if (project === undefined) {
        return { ok: false, why: `The session ${summary.session.id} names no project, ${none}` };
    }
    const path = project_spec_path(project, home, cwd);
    if (path === null) {
        return { ok: false, why: `The project ${project} of this session was not found, ${none}` };
    }
    const read = read_spec_file(path);
    if (!read.ok) {
        return { ok: false, why: `The spec of the project ${project} does not load, ${none}` };
    }
    const logins: Record<string, SessionLogin> = {};
    for (const name of Object.keys(read.spec.services)) {
        const found = service_login(read.spec, name);
        if (found !== null && copy.services[name]?.host !== undefined) {
            logins[name] = found;
        }
    }
    return { ok: true, project: read.spec.name, logins };
}

/** `ServiceView.login` per service: the account and whether this machine has its values. */
export function login_views(
    home: SpinnerHome,
    found: SessionLogins,
): Record<string, ServiceLoginView> {
    const views: Record<string, ServiceLoginView> = {};
    if (!found.ok) {
        return views;
    }
    for (const [service, { login, account }] of Object.entries(found.logins)) {
        const entered = account_values(home, found.project, login.account, account) !== null;
        views[service] = { account: login.account, label: account.label, entered };
    }
    return views;
}

/** One proxy route per service that signs in: `/__spinner/` on its hostname to the daemon. */
export function session_login_routes(
    found: SessionLogins,
    copy: StackSpec,
    daemon_port: number,
): LoginRoute[] {
    const routes: LoginRoute[] = [];
    if (!found.ok) {
        return routes;
    }
    for (const name of Object.keys(found.logins)) {
        const host = copy.services[name]?.host;
        if (host !== undefined) {
            routes.push({ name, host, port: daemon_port });
        }
    }
    return routes;
}
