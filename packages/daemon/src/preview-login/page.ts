// The sign-in page of a preview: one small document the daemon answers on the service's own
// host (the proxy sends `/__spinner/` there to the daemon). It runs in the app's origin, so
// it can load the app's login page in a frame, fill it as a person does and press the
// button, and the session it gets is the app's own, in a tab, a frame and a native view
// alike. The account's values are in this page and in no address.
import { randomBytes } from "node:crypto";
import type { ServiceLogin } from "@spinner/protocol";
import { run_login, type LoginPageConfig } from "./page-script.js";

/** How often the page looks at the frame. */
export const LOGIN_POLL_MS = 100;

/** The pause between the form being there and the fill, for a redirect of a signed-in app. */
export const LOGIN_SETTLE_MS = 400;

/** The whole wait; after it the person gets the app's own login page. */
export const LOGIN_TOTAL_MS = 20_000;

/** How long the page waits for its report to the daemon before it moves on. */
export const LOGIN_REPORT_WAIT_MS = 1_500;

const NONCE_BYTES = 16;

export function login_nonce(): string {
    return randomBytes(NONCE_BYTES).toString("base64");
}

/**
 * Only the page's own script and style run (by nonce), frames are of this origin, and the
 * one request is the report to this origin. Who may frame the page is not said: the UI
 * shows previews in a frame of another origin.
 */
export function login_csp(nonce: string): string {
    return [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "frame-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
    ].join("; ");
}

export function login_page_headers(nonce: string): Record<string, string> {
    return {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex",
        "x-content-type-options": "nosniff",
        "content-security-policy": login_csp(nonce),
    };
}

export interface LoginPageInput {
    service: string;
    login: ServiceLogin;
    /** The account's values, by field. */
    values: Record<string, string>;
    next: string;
    /** The path the page posts its one report to. */
    report: string;
    nonce: string;
}

const HTML_ESCAPES: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};

function escape_html(text: string): string {
    return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** JSON that cannot end a script element or start a comment inside one. */
function script_json(value: LoginPageConfig): string {
    return JSON.stringify(value).replace(
        /[<>&\u2028\u2029]/g,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}

const STYLE =
    "html,body{height:100%;margin:0}" +
    "body{color-scheme:light dark;background:Canvas;color:GrayText;" +
    "font:13px/1.5 -apple-system,system-ui,sans-serif}" +
    "p{margin:0;padding:16px 20px}" +
    // The frame keeps a real size so the app lays its form out; it is not shown.
    "iframe{position:fixed;inset:0;width:100%;height:100%;border:0;opacity:0;" +
    "pointer-events:none}";

export function login_page(input: LoginPageInput): string {
    const { login, nonce } = input;
    const config: LoginPageConfig = {
        page: login.page,
        left: login.left ?? login.page,
        next: input.next,
        fill: login.fill.map((entry) => ({
            into: entry.into,
            value: input.values[entry.field] ?? "",
        })),
        submit: login.submit,
        report: input.report,
        poll_ms: LOGIN_POLL_MS,
        settle_ms: LOGIN_SETTLE_MS,
        total_ms: LOGIN_TOTAL_MS,
        report_wait_ms: LOGIN_REPORT_WAIT_MS,
    };
    const service = escape_html(input.service);
    return [
        '<!doctype html><html lang="en"><head><meta charset="utf-8">',
        '<meta name="robots" content="noindex">',
        `<title>Signing in to ${service}</title>`,
        `<style nonce="${nonce}">${STYLE}</style></head><body>`,
        `<p role="status">Signing in to ${service}…</p>`,
        `<iframe id="app" src="${escape_html(login.page)}" title="${service}" tabindex="-1">`,
        "</iframe>",
        `<script nonce="${nonce}">(${run_login.toString()})(${script_json(config)},window);`,
        "</script></body></html>",
    ].join("");
}
