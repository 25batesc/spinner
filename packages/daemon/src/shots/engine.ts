// The one seam between the `screenshot` route and whatever takes the picture. The browser
// module (`browser.ts`) implements it; a route test passes a fake that returns a generated
// PNG. A later engine for a game window would be a second implementation.
import assert from "node:assert/strict";
import type { ShotScale, ShotTheme } from "@spinner/protocol";

/** One picture to take: an address the engine can open, and how to look at it. */
export interface ShootRequest {
    /** `http:`, `https:`, or the `file:` address of a file the route already checked. */
    url: string;
    /** The window in CSS pixels. */
    width: number;
    height: number;
    scale: ShotScale;
    theme: ShotTheme;
    /** The picture is this element's box, cut at the window. Null: the window. */
    selector: string | null;
    /** A selector that must match before the picture. Null: the page's load. */
    wait: string | null;
}

export interface ShootResult {
    png: Buffer;
    /** The page's address after redirects. */
    url: string;
    title: string;
    /** Console errors and failed requests since load. The route bounds them again. */
    console_errors: string[];
    /** Sentences about the picture itself: an element that was cut at the window. */
    notes: string[];
}

export interface ShotEngine {
    shoot(request: ShootRequest): Promise<ShootResult>;
}

/**
 * A picture that cannot be taken for a reason the agent can act on. The message is one
 * sentence that says what to do; the route answers it as it is, with `status`.
 */
export class ShotRefused extends Error {
    constructor(
        message: string,
        readonly status: 400 | 404 | 409 | 413 | 429 | 503 | 504,
    ) {
        super(message);
    }
}

/**
 * At most `running_max` tasks at a time and `waiting_max` in line, first come first served.
 * `run` answers null when the line is full, so the caller can refuse in a sentence.
 */
export class ShotQueue {
    private running = 0;
    private readonly waiting: (() => void)[] = [];

    constructor(
        private readonly running_max: number,
        private readonly waiting_max: number,
    ) {
        assert.ok(running_max >= 1 && waiting_max >= 0, "a queue needs room for one task");
    }

    run<T>(task: () => Promise<T>): Promise<T> | null {
        if (this.running >= this.running_max && this.waiting.length >= this.waiting_max) {
            return null;
        }
        return this.turn().then(task).finally(() => this.release());
    }

    private turn(): Promise<void> {
        if (this.running < this.running_max) {
            this.running += 1;
            return Promise.resolve();
        }
        return new Promise((resolve) => this.waiting.push(resolve));
    }

    /** The slot goes to the first in line, or back to the pool. */
    private release(): void {
        const next = this.waiting.shift();
        if (next === undefined) {
            this.running -= 1;
        } else {
            next();
        }
    }
}
