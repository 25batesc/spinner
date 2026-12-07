// Goal: a sign-in token opens the page once within a minute for its service's hosts, takes one
// report after that, and the store never holds more than its bound. Method: the store on a
// clock the test moves.
import { describe, expect, it } from "vitest";
import {
    LOGIN_REPORT_MS,
    LOGIN_TOKENS_MAX,
    LOGIN_TOKEN_BYTES,
    LOGIN_TOKEN_MS,
    LoginTokens,
} from "./tokens.js";

const HOST = "web.s001.localhost";
const NAMED = "web.shop.webshop.localhost";
const grant = { dir: "s001-shop", service: "web", hosts: [NAMED, HOST] };

function store(): { tokens: LoginTokens; clock: { ms: number } } {
    const clock = { ms: 1_000_000 };
    return { tokens: new LoginTokens(() => clock.ms), clock };
}

describe("LoginTokens", () => {
    it("makes 32 random bytes as hex, different each time", () => {
        const { tokens } = store();
        const first = tokens.issue(grant);
        expect(first).toMatch(new RegExp(`^[0-9a-f]{${LOGIN_TOKEN_BYTES * 2}}$`));
        expect(tokens.issue(grant)).not.toBe(first);
    });

    it("opens the page once, for its own host only", () => {
        const { tokens } = store();
        const token = tokens.issue(grant);
        expect(tokens.admits("page", token, "admin.s001.localhost")).toBe(false);
        expect(tokens.admits("page", token, undefined)).toBe(false);
        expect(tokens.take("page", token, "web.s002.localhost")).toBeNull();
        expect(tokens.admits("page", token, "web.other.webshop.localhost")).toBe(false);
        expect(tokens.admits("page", token, NAMED)).toBe(true);
        expect(tokens.admits("page", token, HOST)).toBe(true);
        expect(tokens.take("page", token, HOST)).toEqual(grant);
        expect(tokens.admits("page", token, HOST)).toBe(false);
        expect(tokens.take("page", token, HOST)).toBeNull();
    });

    it("is dead a minute after it was made", () => {
        const { tokens, clock } = store();
        const token = tokens.issue(grant);
        clock.ms += LOGIN_TOKEN_MS - 1;
        expect(tokens.admits("page", token, HOST)).toBe(true);
        clock.ms += 1;
        expect(tokens.admits("page", token, HOST)).toBe(false);
        expect(tokens.take("page", token, HOST)).toBeNull();
        expect(tokens.size).toBe(0);
    });

    it("takes one report, only after the page and within its time", () => {
        const { tokens, clock } = store();
        const token = tokens.issue(grant);
        expect(tokens.take("report", token, HOST)).toBeNull();
        tokens.take("page", token, HOST);
        expect(tokens.take("report", token, "admin.s001.localhost")).toBeNull();
        // The report may come from the service's other address: it is the same service.
        expect(tokens.take("report", token, NAMED)).toEqual(grant);
        expect(tokens.take("report", token, HOST)).toBeNull();

        const late = tokens.issue(grant);
        tokens.take("page", late, HOST);
        clock.ms += LOGIN_REPORT_MS;
        expect(tokens.take("report", late, HOST)).toBeNull();
    });

    it("refuses what is not a token without a lookup by that text", () => {
        const { tokens } = store();
        tokens.issue(grant);
        expect(tokens.admits("page", "__proto__", HOST)).toBe(false);
        expect(tokens.admits("page", "", HOST)).toBe(false);
    });

    it("keeps at most the bound; the oldest goes first", () => {
        const { tokens } = store();
        const first = tokens.issue(grant);
        const second = tokens.issue(grant);
        for (let made = 2; made < LOGIN_TOKENS_MAX + 1; made += 1) {
            tokens.issue(grant);
        }
        expect(tokens.size).toBe(LOGIN_TOKENS_MAX);
        expect(tokens.admits("page", first, HOST)).toBe(false);
        expect(tokens.admits("page", second, HOST)).toBe(true);
    });
});
