// Goal: an open window loads its page again once for a new build of the daemon, never while
// text he typed or a write would be lost, never twice for one build, and never by itself
// under Vite. Method: the pure rule on plain facts, row by row, and the reload record on a
// stand-in for `sessionStorage`.
import { describe, expect, it } from "vitest";

import {
    BUILD_CHECK_MS, BUILD_CHECK_MS_MIN, BUILD_CLEAR_MS, buildCheckMs, fieldHoldsText,
    newBuildStep, pageHolds, RELOADED_KEY, reloadedFor, rememberReload,
    type Field, type NewBuildFacts, type ReloadStorage,
} from "./new-build.ts";

const NEXT = "b7d9c20";

/** A new build with nothing in its way. */
const CLEAR: NewBuildFacts = {
    loaded: "a5c8b18",
    current: NEXT,
    textHeld: false,
    writeInFlight: false,
    clearMs: Infinity,
    reloadedForCurrent: false,
    dev: false,
};

function memory(): ReloadStorage & { values: Map<string, string> } {
    const values = new Map<string, string>();
    return {
        values,
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
            values.set(key, value);
        },
    };
}

describe("what the page does about the daemon's build", () => {
    it("does nothing while the daemon runs the build the page was loaded for", () => {
        expect(newBuildStep({ ...CLEAR, current: "a5c8b18" })).toBe("nothing");
        expect(newBuildStep({ ...CLEAR, current: "a5c8b18", textHeld: true })).toBe("nothing");
    });

    it("does nothing before the daemon named a build, and for a daemon that names none", () => {
        expect(newBuildStep({ ...CLEAR, loaded: null })).toBe("nothing");
        expect(newBuildStep({ ...CLEAR, current: null })).toBe("nothing");
        expect(newBuildStep({ ...CLEAR, loaded: null, current: null })).toBe("nothing");
    });

    it("reloads at once for a new build when nothing holds text and no write is out", () => {
        expect(newBuildStep(CLEAR)).toBe("reload");
    });

    it("offers the control and waits while something holds text", () => {
        expect(newBuildStep({ ...CLEAR, textHeld: true, clearMs: 0 })).toBe("offer");
    });

    it("offers the control and waits while a write is in flight", () => {
        expect(newBuildStep({ ...CLEAR, writeInFlight: true, clearMs: 0 })).toBe("offer");
    });

    it("waits until the text and the write have been gone for the whole pause", () => {
        expect(newBuildStep({ ...CLEAR, clearMs: 0 })).toBe("offer");
        expect(newBuildStep({ ...CLEAR, clearMs: BUILD_CLEAR_MS - 1 })).toBe("offer");
        expect(newBuildStep({ ...CLEAR, clearMs: BUILD_CLEAR_MS })).toBe("reload");
    });

    it("does not reload under text that came back during the pause", () => {
        const facts = { ...CLEAR, textHeld: true, clearMs: BUILD_CLEAR_MS * 2 };
        expect(newBuildStep(facts)).toBe("offer");
    });

    it("offers the control and never reloads again for a build it reloaded for", () => {
        expect(newBuildStep({ ...CLEAR, reloadedForCurrent: true })).toBe("offer");
    });

    it("offers the control and never reloads by itself under Vite", () => {
        expect(newBuildStep({ ...CLEAR, dev: true })).toBe("offer");
        expect(newBuildStep({ ...CLEAR, dev: true, current: "a5c8b18" })).toBe("nothing");
    });
});

describe("the reload record", () => {
    it("knows no build in a new window", () => {
        expect(reloadedFor(memory(), "b7d9c20")).toBe(false);
    });

    it("keeps each build the window reloaded for, so two builds in a row reload once each", () => {
        const storage = memory();
        expect(rememberReload(storage, "b7d9c20")).toBe(true);
        expect(reloadedFor(storage, "b7d9c20")).toBe(true);
        expect(reloadedFor(storage, "c1e2f30")).toBe(false);
        expect(rememberReload(storage, "c1e2f30")).toBe(true);
        expect(reloadedFor(storage, "b7d9c20")).toBe(true);
        expect(reloadedFor(storage, "c1e2f30")).toBe(true);
    });

    it("stops the loop: the page that still sees the build after its reload is offered", () => {
        const storage = memory();
        let reloads = 0;
        // The same facts at every load: a cache in between keeps answering the build before.
        for (let load = 0; load < 5; load += 1) {
            const reloadedForCurrent = reloadedFor(storage, NEXT);
            const step = newBuildStep({ ...CLEAR, reloadedForCurrent });
            if (step === "reload" && rememberReload(storage, NEXT)) {
                reloads += 1;
            }
        }
        expect(reloads).toBe(1);
        expect(storage.values.get(RELOADED_KEY)).toBe(NEXT);
    });

    it("counts a window without storage as reloaded, and records nothing for it", () => {
        expect(reloadedFor(undefined, "b7d9c20")).toBe(true);
        expect(rememberReload(undefined, "b7d9c20")).toBe(false);
    });

    it("says so when the store refuses the record", () => {
        const refusing: ReloadStorage = {
            getItem: () => null,
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        };
        expect(rememberReload(refusing, "b7d9c20")).toBe(false);
    });
});

describe("a field that holds text he typed", () => {
    const typed: Field = { kind: "textarea", value: "refund the", asSaved: false, terminal: false };

    it("is a text input, a textarea or an editable element with text in it", () => {
        expect(fieldHoldsText(typed)).toBe(true);
        expect(fieldHoldsText({ ...typed, kind: "text" })).toBe(true);
        expect(fieldHoldsText({ ...typed, kind: "search" })).toBe(true);
        expect(fieldHoldsText({ ...typed, kind: "password" })).toBe(true);
        expect(fieldHoldsText({ ...typed, kind: "editable" })).toBe(true);
    });

    it("is not an empty field, nor one with spaces only", () => {
        expect(fieldHoldsText({ ...typed, value: "" })).toBe(false);
        expect(fieldHoldsText({ ...typed, value: "  \n" })).toBe(false);
    });

    it("is not a checkbox, a radio or a file input, whatever its value", () => {
        expect(fieldHoldsText({ ...typed, kind: "checkbox", value: "on" })).toBe(false);
        expect(fieldHoldsText({ ...typed, kind: "radio", value: "clone" })).toBe(false);
        expect(fieldHoldsText({ ...typed, kind: "file", value: "C:\\fakepath\\a" })).toBe(false);
    });

    it("is not a field that shows what is saved", () => {
        expect(fieldHoldsText({ ...typed, asSaved: true })).toBe(false);
    });

    it("is not a terminal's hidden textarea: the shell outlives the page", () => {
        expect(fieldHoldsText({ ...typed, terminal: true })).toBe(false);
    });
});

describe("what the page holds that a reload would lose", () => {
    const typed: Field = { kind: "textarea", value: "refund the", asSaved: false, terminal: false };
    const empty: Field = { ...typed, value: "" };

    it("is text in a field, or an open dialog", () => {
        expect(pageHolds({ dialog: false, fields: [empty, typed], holders: 0 })).toBe(true);
        expect(pageHolds({ dialog: true, fields: [], holders: 0 })).toBe(true);
        expect(pageHolds({ dialog: false, fields: [empty], holders: 0 })).toBe(false);
    });

    it("is a file attached to a chat message, also when its box holds no text", () => {
        expect(pageHolds({ dialog: false, fields: [empty], holders: 1 })).toBe(true);
        // The reload waits for it as for text: the control, and no reload.
        const facts = {
            loaded: "9f2c1ab", current: "b7d9c20", writeInFlight: false, clearMs: Infinity,
            reloadedForCurrent: false, dev: false,
        };
        const held = pageHolds({ dialog: false, fields: [empty], holders: 1 });
        expect(newBuildStep({ ...facts, textHeld: held })).toBe("offer");
        const sent = pageHolds({ dialog: false, fields: [empty], holders: 0 });
        expect(newBuildStep({ ...facts, textHeld: sent })).toBe("reload");
    });
});

describe("the check's period", () => {
    it("is a minute", () => {
        expect(buildCheckMs("")).toBe(BUILD_CHECK_MS);
        expect(buildCheckMs("?pane=previews")).toBe(BUILD_CHECK_MS);
    });

    it("is what the address asks for, between a second and a minute", () => {
        expect(buildCheckMs("?build-check-ms=1500")).toBe(1500);
        expect(buildCheckMs("?build-check-ms=5")).toBe(BUILD_CHECK_MS_MIN);
        expect(buildCheckMs("?build-check-ms=900000")).toBe(BUILD_CHECK_MS);
    });

    it("is a minute for a value that is not a period", () => {
        expect(buildCheckMs("?build-check-ms=soon")).toBe(BUILD_CHECK_MS);
        expect(buildCheckMs("?build-check-ms=0")).toBe(BUILD_CHECK_MS);
        expect(buildCheckMs("?build-check-ms=-4")).toBe(BUILD_CHECK_MS);
    });
});
