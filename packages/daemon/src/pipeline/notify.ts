// Local notifications for pipeline transitions and landed PRs. Every notification is a
// `notify` event on the event stream, carrying the session directory, so the desktop app posts
// it as a Spinner banner whose click opens that session (#12). While no desktop app is
// connected, the daemon shows the banner itself through `osascript`; macOS attributes that one
// to Script Editor, so it is the fallback only. The poller and `land` receive a `Notifier`, so
// tests capture the calls instead of showing banners.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { NotifyEvent } from "@spinner/protocol";

/** `session` is the session directory, or null when the notification names no session. */
export type Notifier = (title: string, message: string, session: string | null) => Promise<void>;

/** Runs one program with arguments; the seam a test replaces to capture `osascript`. */
export type ExecFile = (file: string, args: string[]) => Promise<unknown>;

/** Upper bound on notification text; macOS truncates long banners anyway. */
const MESSAGE_CHARS_MAX = 200;

/** The `osascript` banner, run through `exec`. */
export function macos_notifier_with(exec: ExecFile): Notifier {
    return async (title, message) => {
        assert.ok(title.length > 0, "notification needs a title");
        const text = message.slice(0, MESSAGE_CHARS_MAX);
        const script =
            `display notification ${applescript_string(text)} ` +
            `with title ${applescript_string(title)}`;
        await exec("osascript", ["-e", script]);
    };
}

export const macos_notifier: Notifier = macos_notifier_with(promisify(execFile));

/** Silently drops every notification; for tests and for `SPINNER_NOTIFY=off`. */
export const silent_notifier: Notifier = async () => {};

export interface EventNotifierDeps {
    publish: (event: NotifyEvent) => void;
    /** Open `/events` sockets that carry `?client=desktop`. */
    desktop_clients: () => number;
    /** The banner the daemon shows while no desktop app is connected. */
    fallback: Notifier;
    now?: () => Date;
}

/**
 * The daemon's notifier: publishes the `notify` event, then runs the fallback only when no
 * desktop app listens, so the operator never sees two banners for one notification. A daemon
 * whose fallback is `silent_notifier` (`SPINNER_NOTIFY=off`) stays silent: no event either,
 * or a connected app would post the banners that the setting turned off.
 */
export function event_notifier(deps: EventNotifierDeps): Notifier {
    if (deps.fallback === silent_notifier) {
        return silent_notifier;
    }
    const now = deps.now ?? (() => new Date());
    return async (title, message, session) => {
        assert.ok(title.length > 0, "notification needs a title");
        assert.ok(session === null || session.length > 0, "session must be a directory or null");
        const text = message.slice(0, MESSAGE_CHARS_MAX);
        deps.publish({ type: "notify", ts: now().toISOString(), session, title, message: text });
        const clients = deps.desktop_clients();
        assert.ok(clients >= 0, "desktop client count must not be negative");
        if (clients === 0) {
            // osascript always attributes the banner to Script Editor. The title names Spinner
            // so the operator can tell it from a script. A session title is what the app posts.
            await deps.fallback(banner_title(title, session), text, session);
        }
    };
}

/** The fallback banner's title. The app posts `title` itself; this one must say Spinner. */
export function banner_title(title: string, session: string | null): string {
    if (session === null) {
        return "Spinner";
    }
    return `Spinner: ${title}`;
}

/** At most one banner per session per minute. A newer one replaces one still waiting. */
export const NOTIFY_SESSION_GAP_MS = 60_000;

export interface BoundClock {
    now(): number;
    later(ms: number, run: () => void): void;
}

const real_bound_clock: BoundClock = {
    now: () => Date.now(),
    later: (ms, run) => {
        setTimeout(run, ms);
    },
};

/**
 * Wraps a notifier so one session does not stack banners. The newest call in the quiet
 * minute is the one that runs when the minute ends.
 */
export function bound_notifier(inner: Notifier, clock: BoundClock = real_bound_clock): Notifier {
    const shown_at = new Map<string, number>();
    const pending = new Map<string, { title: string; message: string; session: string | null }>();
    const waiting = new Set<string>();
    return async (title, message, session) => {
        const key = session ?? "";
        const last = shown_at.get(key);
        const elapsed = last === undefined ? NOTIFY_SESSION_GAP_MS : clock.now() - last;
        if (elapsed >= NOTIFY_SESSION_GAP_MS) {
            shown_at.set(key, clock.now());
            await inner(title, message, session);
            return;
        }
        pending.set(key, { title, message, session });
        if (waiting.has(key)) {
            return;
        }
        waiting.add(key);
        clock.later(NOTIFY_SESSION_GAP_MS - elapsed, () => {
            waiting.delete(key);
            const next = pending.get(key);
            pending.delete(key);
            if (next === undefined) {
                return;
            }
            shown_at.set(key, clock.now());
            void inner(next.title, next.message, next.session);
        });
    };
}

/** AppleScript string literal: double quotes and backslashes escaped. */
export function applescript_string(text: string): string {
    return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
