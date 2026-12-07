// Goal: what the plugin answers the base's slots, from a view whose `plugins.hello` is the
// session's block as the daemon half sends it. Method: the pure functions on a view of the
// fixture kit, `@spinner/ui/plugin-fixture`.
import { describe, expect, it } from "vitest";
import type { SessionView } from "@spinner/protocol";
import { fixtureView } from "@spinner/ui/plugin-fixture";

import type { SessionHello } from "../protocol/hello.ts";
import {
    countLine, greetingOf, noted, noteOf, searchTerms, servicesLine, withGreeting,
} from "./hello.ts";
import { plugin } from "./index.ts";

function view_with(hello?: SessionHello): SessionView {
    const base = fixtureView("s17-refund", "Refund flow");
    return hello === undefined ? base : { ...base, plugins: { hello } };
}

describe("the session's note", () => {
    it("is read from the plugin's slice, and is the session's search word", () => {
        const view = view_with({ note: "ship on Friday", pull_requests: 0 });
        expect(noteOf(view)).toBe("ship on Friday");
        expect(searchTerms(view)).toEqual(["ship on Friday"]);
    });

    it("is empty without the slice, as when the plugin is off", () => {
        expect(noteOf(view_with())).toBe("");
        expect(searchTerms(view_with())).toEqual([]);
    });
});

describe("the line of the PRs panel", () => {
    it("counts in words, and is absent when there is nothing to count", () => {
        expect(countLine(view_with({ note: "", pull_requests: 1 }))).toBe("1 pull request counted");
        expect(countLine(view_with({ note: "", pull_requests: 3 })))
            .toBe("3 pull requests counted");
        expect(countLine(view_with({ note: "mine", pull_requests: 0 }))).toBeNull();
        expect(countLine(view_with())).toBeNull();
    });
});

describe("the greeting setting", () => {
    it("is stored trimmed, and removed by an empty box", () => {
        expect(withGreeting({}, "  Hi ")).toEqual({ greeting: "Hi" });
        expect(withGreeting({ greeting: "Hi" }, "  ")).toEqual({});
    });
});

describe("the project section", () => {
    it("reads the line and the state its project route answers, and nothing else", () => {
        expect(greetingOf({ line: "Hello, acme", greeted: true }))
            .toEqual({ line: "Hello, acme", greeted: true });
        expect(greetingOf({ line: "Hello, acme" }))
            .toEqual({ line: "Hello, acme", greeted: false });
        expect(greetingOf({ error: "no" })).toBeNull();
        expect(greetingOf(null)).toBeNull();
    });

    it("is one of the slots the plugin fills", () => {
        expect(plugin.ProjectSection).toBeDefined();
    });
});

describe("the section of the Services panel", () => {
    it("says the session's note, with its project when it has one", () => {
        const noted_view = view_with({ note: "ship on Friday", pull_requests: 0 });
        expect(servicesLine(noted_view)).toBe("Note: ship on Friday");
        const { summary } = noted_view;
        const of_project: SessionView = {
            ...noted_view,
            summary: { ...summary, session: { ...summary.session, project: "acme" } },
        };
        expect(servicesLine(of_project)).toBe("Note for acme: ship on Friday");
    });

    it("draws nothing without a note, and is one of the slots the plugin fills", () => {
        expect(servicesLine(view_with())).toBeNull();
        expect(servicesLine(view_with({ note: "", pull_requests: 2 }))).toBeNull();
        expect(plugin.ServicesSection).toBeDefined();
    });
});

describe("the plugin", () => {
    it("adds one panel and states the id its daemon half states", () => {
        expect(plugin.id).toBe("hello");
        expect(plugin.panels?.map((panel) => panel.id)).toEqual(["hello"]);
    });

    it("adds one page, which lists and counts the sessions with a note", () => {
        const sessions: [string, SessionView][] = [
            ["s17-refund", view_with({ note: "ship on Friday", pull_requests: 0 })],
            ["s18-quiet", view_with()],
        ];
        expect(noted(sessions).map(([dir]) => dir)).toEqual(["s17-refund"]);
        expect(plugin.mainTabs?.map((tab) => [tab.id, tab.label, tab.count?.(sessions)]))
            .toEqual([["hello", "Hello", 1]]);
    });
});
