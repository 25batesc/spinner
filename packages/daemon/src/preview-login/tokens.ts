// The capability in a preview's sign-in address. The page it opens is the one thing the
// daemon serves to a Host that is not its own, so the token is random, bound to one session
// and the hosts of one service, good for one load within a minute, and kept in memory only:
// a restart of the daemon ends every open one.
import { randomBytes } from "node:crypto";

/** Random bytes of a token; the address carries them as hex. */
export const LOGIN_TOKEN_BYTES = 32;

/** How long after it was made a token opens the page. */
export const LOGIN_TOKEN_MS = 60_000;

/** How long after the page was served its one report is accepted. */
export const LOGIN_REPORT_MS = 60_000;

/** Tokens kept at once; the oldest goes first. One preview's open takes one. */
export const LOGIN_TOKENS_MAX = 256;

const TOKEN_PATTERN = new RegExp(`^[0-9a-f]{${LOGIN_TOKEN_BYTES * 2}}$`);

export interface LoginGrant {
    /** The session directory. */
    dir: string;
    service: string;
    /**
     * The Host headers the page may be asked with: each address of the service (the one with
     * the short name and the one with the id), with a port unless 80.
     */
    hosts: string[];
}

interface Entry extends LoginGrant {
    issued_ms: number;
    /** When the page was served; null before. */
    served_ms: number | null;
}

export type LoginStep = "page" | "report";

export class LoginTokens {
    private readonly entries = new Map<string, Entry>();

    constructor(private readonly now_ms: () => number) {}

    issue(grant: LoginGrant): string {
        if (this.entries.size >= LOGIN_TOKENS_MAX) {
            const oldest = this.entries.keys().next().value;
            if (oldest !== undefined) {
                this.entries.delete(oldest);
            }
        }
        const token = randomBytes(LOGIN_TOKEN_BYTES).toString("hex");
        this.entries.set(token, { ...grant, issued_ms: this.now_ms(), served_ms: null });
        return token;
    }

    /** True when `take` would answer the grant. Nothing is used up. */
    admits(step: LoginStep, token: string, host: string | undefined): boolean {
        return this.live(step, token, host) !== null;
    }

    /**
     * The grant, once per step: the page while the token is fresh, then one report. A token
     * past its time, asked on a host that is not the service's, or already used for the step
     * answers null.
     */
    take(step: LoginStep, token: string, host: string | undefined): LoginGrant | null {
        const entry = this.live(step, token, host);
        if (entry === null) {
            return null;
        }
        if (step === "page") {
            entry.served_ms = this.now_ms();
        } else {
            this.entries.delete(token);
        }
        return { dir: entry.dir, service: entry.service, hosts: entry.hosts };
    }

    get size(): number {
        return this.entries.size;
    }

    private live(step: LoginStep, token: string, host: string | undefined): Entry | null {
        if (!TOKEN_PATTERN.test(token)) {
            return null;
        }
        const entry = this.entries.get(token);
        if (entry === undefined || host === undefined || !entry.hosts.includes(host)) {
            return null;
        }
        const now = this.now_ms();
        if (step === "page") {
            const fresh = entry.served_ms === null && now - entry.issued_ms < LOGIN_TOKEN_MS;
            if (!fresh && entry.served_ms === null) {
                this.entries.delete(token);
            }
            return fresh ? entry : null;
        }
        if (entry.served_ms === null || now - entry.served_ms >= LOGIN_REPORT_MS) {
            return null;
        }
        return entry;
    }
}
