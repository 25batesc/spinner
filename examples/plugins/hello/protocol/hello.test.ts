// Goal: the readers take whatever a file holds and never throw. Method: the pure functions.
import { describe, expect, it } from "vitest";
import { GREETING_DEFAULT, hello_settings, session_hello } from "./hello.js";

describe("session_hello", () => {
    it("reads the block, and fills in what is missing or of another type", () => {
        expect(session_hello({ note: "ship on Friday", pull_requests: 2 }))
            .toEqual({ note: "ship on Friday", pull_requests: 2 });
        expect(session_hello({ note: 7 })).toEqual({ note: "", pull_requests: 0 });
    });

    it("answers undefined for a session without the block, or with one that is no mapping", () => {
        expect(session_hello(undefined)).toBeUndefined();
        expect(session_hello("a note")).toBeUndefined();
        expect(session_hello(["a note"])).toBeUndefined();
    });
});

describe("hello_settings", () => {
    it("reads the greeting, and has a default for a file that states none", () => {
        expect(hello_settings({ greeting: "Hi" })).toEqual({ greeting: "Hi" });
        expect(hello_settings({})).toEqual({ greeting: GREETING_DEFAULT });
    });
});
