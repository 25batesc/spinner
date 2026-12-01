// The app's own banners for the daemon's `notify` events (#12). A banner the app posts carries
// Spinner's name and bundle icon, and its click brings the main window forward on the
// event's session; the daemon's `osascript` banner showed Script Editor and opened a script
// file. This file is pure so Vitest can drive it: `main.ts` supplies Electron's
// `Notification` and the focus function.
import assert from "node:assert/strict";
import type { NotifyEvent } from "@spinner/protocol";

/** What the poster needs from one Electron `Notification`. */
export interface NotificationLike {
    on(event: "click" | "close", listener: () => void): void;
    show(): void;
}

export type NotificationFactory = (options: { title: string; body: string }) => NotificationLike;

/**
 * Upper bound on banners held at once. Electron drops a click handler when the `Notification`
 * object is garbage collected, so the poster holds each one until it is clicked or closed;
 * past the bound the oldest goes, since Notification Center keeps few banners anyway.
 */
export const NOTIFICATIONS_HELD_MAX = 32;

/** At most one banner per session per minute. A newer one replaces a pending one. */
export const NOTIFY_GAP_MS = 60_000;

export interface PosterClock {
    now(): number;
    later(ms: number, run: () => void): void;
}

const real_clock: PosterClock = {
    now: () => Date.now(),
    later: (ms, run) => {
        setTimeout(run, ms);
    },
};

export class NotificationPoster {
    private readonly held = new Set<NotificationLike>();
    private readonly shown_at = new Map<string, number>();
    private readonly pending = new Map<string, NotifyEvent>();
    private readonly waiting = new Set<string>();

    constructor(
        private readonly create: NotificationFactory,
        /** Shows the main window, on `session` when it is not null. */
        private readonly focus_session: (session: string | null) => void,
        /** True when the focused window is showing this session. The daemon does not know. */
        private readonly looking_at: (session: string | null) => boolean = () => false,
        private readonly clock: PosterClock = real_clock,
    ) {}

    post(event: NotifyEvent): void {
        assert.equal(event.type, "notify");
        assert.ok(event.title.length > 0, "a notification needs a title");
        if (this.looking_at(event.session)) {
            return;
        }
        const key = event.session ?? "";
        const last = this.shown_at.get(key);
        const elapsed = last === undefined ? NOTIFY_GAP_MS : this.clock.now() - last;
        if (elapsed >= NOTIFY_GAP_MS) {
            this.show_now(key, event);
            return;
        }
        // Newest wins: the one waiting to show is replaced, not stacked.
        this.pending.set(key, event);
        if (this.waiting.has(key)) {
            return;
        }
        this.waiting.add(key);
        this.clock.later(NOTIFY_GAP_MS - elapsed, () => {
            this.waiting.delete(key);
            const next = this.pending.get(key);
            this.pending.delete(key);
            if (next !== undefined && !this.looking_at(next.session)) {
                this.show_now(key, next);
            }
        });
    }

    private show_now(key: string, event: NotifyEvent): void {
        this.shown_at.set(key, this.clock.now());
        const notification = this.create({ title: event.title, body: event.message });
        const release = () => {
            this.held.delete(notification);
        };
        notification.on("click", () => {
            release();
            this.focus_session(event.session);
        });
        notification.on("close", release);
        if (this.held.size >= NOTIFICATIONS_HELD_MAX) {
            const oldest = this.held.values().next().value;
            assert.ok(oldest !== undefined);
            this.held.delete(oldest);
        }
        this.held.add(notification);
        notification.show();
    }

    /** Banners held for their click; for tests. */
    get size(): number {
        return this.held.size;
    }
}
