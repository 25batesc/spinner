// Signing a preview in, as data: when the pane asks the daemon for a sign-in address, which
// address a preview loads, the one line the pane says, and the request of the account form.
// Pure; `PreviewPane.tsx`, `Preview.tsx` and `ProjectAccounts.tsx` draw it.
import {
    PASSWORD_FIELD,
    type PreviewKey,
    type PreviewLoginReason,
    type PreviewLoginResult,
    type ProjectAccountRequest,
    type ServiceView,
    type Settings,
} from "@spinner/protocol";

/** Wait for the preferences before requesting a one-use address. */
export function autoSignIn(settings: Settings | null, project: string | undefined): boolean {
    return settings !== null && project !== undefined
        && !settings.manual_preview_projects?.includes(project);
}

export function withAutoSignIn(settings: Settings, project: string, on: boolean): Settings {
    const manual = new Set(settings.manual_preview_projects);
    if (on) {
        manual.delete(project);
    } else {
        manual.add(project);
    }
    const next = { ...settings };
    if (manual.size === 0) {
        delete next.manual_preview_projects;
    } else {
        next.manual_preview_projects = [...manual];
    }
    return next;
}

/** How a sign-in ended, from the `preview.login` event. */
export interface PreviewLoginEnd {
    result: PreviewLoginResult;
    reason?: PreviewLoginReason;
    /** ISO 8601 time of the event. */
    ts: string;
}

/** A sign-in address the daemon answered: good for one load. `seq` tells two apart. */
export interface SignInOpen {
    url: string;
    seq: number;
}

/**
 * What the pane knows of one preview's sign-in: it is asking the daemon, it holds an
 * address the preview has not loaded yet, the preview loaded it, or the daemon refused.
 * `at` is when the pane asked (ISO 8601): an end before that belongs to an earlier try.
 */
export type SignIn =
    | { phase: "asking"; at: string }
    | { phase: "open"; at: string; open: SignInOpen }
    | { phase: "used"; at: string }
    | { phase: "refused"; at: string; why: string };

/**
 * True when the preview itself can hold a login: the desktop app's native view always, a
 * frame of the browser UI unless the app needs a top-level page (`preview: top-level`: its
 * cookie is not kept in a frame, so a sign-in there would only fail slowly).
 */
export function holdsLogin(service: ServiceView, native: boolean): boolean {
    return native || service.preview !== "top-level";
}

/**
 * True when the pane asks for a sign-in by itself: the service has a `login` whose account
 * is entered, the preview is on show and can hold a login, and this window has not signed
 * it in before.
 */
export function asksSignIn(
    service: ServiceView,
    key: PreviewKey,
    seen: ReadonlySet<PreviewKey>,
    shown: boolean,
    native: boolean,
): boolean {
    const entered = service.login?.entered === true;
    return entered && shown && !seen.has(key) && holdsLogin(service, native);
}

const SIGN_IN_PREFIX = "/__spinner/login/";

function serviceAddress(current: string, serviceUrl: string): URL | null {
    try {
        const at = new URL(current);
        return at.origin === new URL(serviceUrl).origin ? at : null;
    } catch {
        return null;
    }
}

/** A one-use Spinner address is not a page to reload or return to after signing in. */
export function isSignInAddress(current: string, serviceUrl: string): boolean {
    return serviceAddress(current, serviceUrl)?.pathname.startsWith(SIGN_IN_PREFIX) ?? false;
}

/** Return to the app, never to another host or an earlier sign-in attempt. */
export function nextPath(current: string, serviceUrl: string): string {
    const at = serviceAddress(current, serviceUrl);
    if (at === null || at.pathname.startsWith(SIGN_IN_PREFIX)) {
        return "/";
    }
    return `${at.pathname}${at.search}${at.hash}`;
}

export function loginRoute(dir: string, service: string): string {
    return `/sessions/${encodeURIComponent(dir)}/services/${encodeURIComponent(service)}/login`;
}

/** The address a preview loads first: the sign-in while it is unused, else its own. */
export function firstAddress(url: string, signIn: SignInOpen | undefined, used: number): string {
    return signIn !== undefined && signIn.seq !== used ? signIn.url : url;
}

/** The address of a project's page, where its Accounts are. */
export function projectAddress(project: string): string {
    return `#/projects/${encodeURIComponent(project)}`;
}

/** One quiet line above a preview. `href` makes the whole line a link. */
export interface SignInLine {
    text: string;
    href?: string;
}

const BY_HAND: Record<PreviewLoginReason, (service: string, account: string) => string> = {
    "no-form": (service) =>
        `Spinner did not find the login form of ${service}. Sign in on the app's own page.`,
    // The page cannot tell a wrong password from a second step: the app stayed, that is all.
    stayed: (service, account) =>
        `${service} stayed on its login pages with the account ${account} (a wrong ` +
        "password, or a second step). Sign in on the app's own page, or change the account " +
        "on the project's page.",
    unreadable: (service) =>
        `Spinner could not read the login page of ${service} (a single sign-on, or a page ` +
        "that refuses a frame). Sign in on the app's own page.",
};

/**
 * The line for a service's preview, or null when there is nothing to say: no `login`, a
 * sign-in that worked, or one still running.
 */
export function signInLine(
    service: ServiceView,
    project: string | undefined,
    signIn: SignIn | undefined,
    end: PreviewLoginEnd | undefined,
): SignInLine | null {
    const login = service.login;
    if (login === undefined) {
        return null;
    }
    if (!login.entered) {
        const text = `Enter ${login.label} on the project's page to be signed in here.`;
        return project === undefined ? { text } : { text, href: projectAddress(project) };
    }
    if (signIn?.phase === "refused") {
        return { text: `Spinner did not sign in to ${service.name}. ${signIn.why}` };
    }
    // An end from before the pane last asked belongs to an earlier try. An end the pane
    // did not ask for is a sign-in in a tab, which is said too.
    if (end === undefined || (signIn !== undefined && end.ts < signIn.at)) {
        return null;
    }
    if (end.result !== "by-hand") {
        return null;
    }
    return { text: BY_HAND[end.reason ?? "no-form"](service.name, login.account) };
}

/** True for a field whose input hides what is typed. */
export function isSecretField(field: string): boolean {
    return field === PASSWORD_FIELD;
}

export function accountRoute(project: string, account: string): string {
    return `/projects/${encodeURIComponent(project)}/accounts/${encodeURIComponent(account)}`;
}

/** The body of the form's `PUT`, or null while a field is empty. */
export function accountRequest(
    fields: readonly string[],
    typed: Readonly<Record<string, string>>,
): ProjectAccountRequest | null {
    const values: Record<string, string> = {};
    for (const field of fields) {
        const value = typed[field] ?? "";
        if (value === "") {
            return null;
        }
        values[field] = value;
    }
    return { values };
}
