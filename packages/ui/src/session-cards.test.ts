// The card's three lines, the filter and each sort. A card that still said "planned" or
// "stack down" would fail these.
import { describe, expect, it } from "vitest";

import type { ChangePr, ChangeView, SessionSetup, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import {
    cardFace,
    cardsChanged,
    DEFAULT_CARDS,
    daemonSentence,
    loadCards,
    matchesQuery,
    memoryPastWarn,
    pendingTitle,
    saveCards,
    visibleSessions,
    type ListedSession,
} from "./session-cards.ts";
import { EMPTY_PLUGIN } from "./plugin-stub.ts";
import { setUiPlugins } from "./plugins.ts";
import type { SidebarStorage } from "./sidebar.ts";

const NOW = new Date("2026-11-30T12:00:00Z");

function change(partial: Partial<ChangeView> & Pick<ChangeView, "id" | "state">): ChangeView {
    return {
        title: partial.id,
        branch: `feat/${partial.id}`,
        current: false,
        stage: "building",
        needs_human: null,
        prs: [],
        on: null,
        started: "2026-11-01T00:00:00Z",
        ended: null,
        ...partial,
    };
}

function pull(number: number, repo: string, partial: Partial<ChangePr> = {}): ChangePr {
    return {
        repo, number, url: `https://github.com/acme/${repo}/pull/${number}`,
        state: "open", ...partial,
    };
}

function listed(
    dir: string,
    title: string,
    partial: Partial<SessionView> = {},
    archived = false,
): ListedSession {
    const base = session({
        id: dir.split("-")[0] ?? "s1",
        slug: "x",
        title,
        branch: `feat/${dir}`,
        last_interaction: "2026-11-30T11:00:00Z",
        repos: { web: { path: "~/web", changed: false } },
    });
    const built = view(dir, base, stackView("s1", "down"));
    return {
        dir,
        view: { ...built, ...partial, summary: partial.summary ?? built.summary },
        archived,
    };
}

describe("cardFace", () => {
    it("replaces the cost with the pause line, and shows the limit from 80%", () => {
        const paused = listed("s215-paused-spend", "Paused spend");
        paused.view.summary.session.paused = {
            reason: "spend",
            at: "2026-11-30T11:00:00Z",
            cost_usd: 12.4,
            limit_usd: 10,
        };
        const face = cardFace(paused.view, NOW);
        expect(face.cost).toBe("paused · $12.40 / $10.00");
        expect(face.costWarn).toBe(true);
        const warm = listed("s216-near-spend", "Near spend", {
            cost: { usd: 8.5, tokens_in: 1, tokens_out: 1, agents: {} },
            spend_limit_usd: 10,
        });
        expect(cardFace(warm.view, NOW).cost).toBe("$8.50 / $10.00");
        expect(cardFace(warm.view, NOW).costWarn).toBe(false);
    });

    it("shows the title and the cost, and no stack word", () => {
        const face = cardFace(listed("s001-a", "Maze robot").view, NOW);
        expect(face.title).toBe("Maze robot");
        expect(face.cost).toBe("$0.00");
        expect(face.costWarn).toBe(false);
        expect(face.working).toBe(false);
        expect(JSON.stringify(face)).not.toContain("planned");
        expect(JSON.stringify(face)).not.toContain("stack down");
    });

    it("marks a working agent", () => {
        const up = listed("s002-up", "Up", {
            stack: stackView("s2", "up"),
            agents_running: ["lead"],
            summary: {
                ...listed("s002-up", "Up").view.summary,
                session: {
                    ...listed("s002-up", "Up").view.summary.session,
                    agents: { lead: { harness: "rpc", model: "m", process: "running" } },
                },
            },
        });
        expect(cardFace(up.view, NOW).working).toBe(true);
    });

    it("counts pull requests in the PR view's words", () => {
        const changes = [
            change({
                id: "c1", state: "PR open", current: true, branch: "feat/vendor",
                needs_human: "verify the admin panel",
                prs: [pull(6198, "backend")],
            }),
            change({
                id: "c2", state: "PR open", prs: [pull(12, "web", { checks: "red" })],
            }),
            change({
                id: "c3", state: "merged", prs: [pull(4, "web", { state: "merged" })],
            }),
            change({ id: "c4", state: "building" }),
        ];
        const face = cardFace({ ...listed("s017-x", "Evals").view, changes }, NOW);
        expect(face.prs).toEqual([
            { text: "needs you", count: 1, tone: "warn" },
            { text: "CI failing", count: 1, tone: "fail" },
            { text: "merged", count: 1, tone: "plain" },
        ]);
        expect(face.branch).toBe("feat/vendor");
        const bare = cardFace(listed("s009-bare", "Bare").view, NOW);
        expect(bare.prs).toEqual([]);
    });
});

describe("visibleSessions", () => {
    const live = listed("s010-live", "Live refunds");
    const needs = listed("s011-needs", "Needs copy", {
        summary: {
            dir: "s011-needs",
            path: "/tmp/s011-needs",
            session: {
                ...listed("s011-needs", "Needs copy").view.summary.session,
                needs_human: "Approve the copy",
                last_interaction: "2026-11-29T11:00:00Z",
            },
        },
    });
    const costly = listed("s012-cost", "Costly", {
        cost: { usd: 22.32, tokens_in: 1, tokens_out: 1, agents: {} },
        summary: {
            dir: "s012-cost",
            path: "/tmp/s012-cost",
            session: {
                ...listed("s012-cost", "Costly").view.summary.session,
                last_interaction: "2026-11-28T11:00:00Z",
                branch: "feat/vendor-max",
                repos: { backend: { path: "~/backend", changed: true } },
            },
        },
        changes: [
            change({
                id: "c1", state: "PR open", current: true, branch: "feat/vendor-max",
                prs: [pull(6198, "backend")],
            }),
        ],
    });
    const archived = listed("s013-old", "Old deck", {}, true);
    const all = [live, needs, costly, archived];

    it("filters by stack, needs you and archived, and matches a branch, a repo and a PR", () => {
        expect(visibleSessions(all, "active", "", "worked").map((item) => item.dir))
            .toEqual(["s010-live", "s011-needs", "s012-cost"]);
        expect(visibleSessions(all, "needs", "", "worked").map((item) => item.dir))
            .toEqual(["s011-needs"]);
        expect(visibleSessions(all, "archived", "", "name").map((item) => item.dir))
            .toEqual(["s013-old"]);
        expect(visibleSessions(all, "active", "6198", "name").map((item) => item.dir))
            .toEqual(["s012-cost"]);
        expect(matchesQuery(costly, "backend")).toBe(true);
        expect(matchesQuery(costly, "vendor-max")).toBe(true);
        expect(matchesQuery(live, "6198")).toBe(false);
    });

    it("finds a session by the words a plugin of the build adds", () => {
        const base = listed("s17-refund", "Refund flow");
        const adds = { ...EMPTY_PLUGIN, searchTerms: () => ["ENG-2688", "Shipping rules"] };
        expect(matchesQuery(base, "ENG-2688")).toBe(false);
        setUiPlugins([adds]);
        try {
            expect(matchesQuery(base, "ENG-2688")).toBe(true);
            expect(matchesQuery(base, "shipping rules")).toBe(true);
            expect(matchesQuery(base, "ENG-9")).toBe(false);
        } finally {
            setUiPlugins([]);
        }
    });

    it("sorts by last worked, name and cost", () => {
        expect(visibleSessions(all, "active", "", "worked").map((item) => item.dir))
            .toEqual(["s010-live", "s011-needs", "s012-cost"]);
        expect(visibleSessions(all, "active", "", "name").map((item) => item.dir))
            .toEqual(["s012-cost", "s010-live", "s011-needs"]);
        expect(visibleSessions(all, "active", "", "cost")[0]?.dir).toBe("s012-cost");
    });

    it("sorts the sessions that need him first, each part by the last work", () => {
        expect(visibleSessions(all, "active", "", "needs").map((item) => item.dir))
            .toEqual(["s011-needs", "s010-live", "s012-cost"]);
        // A change of his does not move a row of this sort.
        const changed = { "s012-cost": "2026-12-03T10:00:00.000Z" };
        expect(visibleSessions(all, "active", "", "needs", changed).map((item) => item.dir))
            .toEqual(["s011-needs", "s010-live", "s012-cost"]);
    });

    it("sorts by his last change, and by the last work where he changed none", () => {
        const changed = { "s012-cost": "2026-12-03T10:00:00.000Z" };
        expect(visibleSessions(all, "active", "", "changed", changed).map((item) => item.dir))
            .toEqual(["s012-cost", "s010-live", "s011-needs"]);
        // Without a record the sort is the last work.
        expect(visibleSessions(all, "active", "", "changed").map((item) => item.dir))
            .toEqual(["s010-live", "s011-needs", "s012-cost"]);
    });
});

describe("loadCards", () => {
    it("keeps a known choice and falls back from a broken record", () => {
        const store: Record<string, string> = {};
        const storage: SidebarStorage = {
            getItem: (key) => store[key] ?? null,
            setItem: (key, value) => {
                store[key] = value;
            },
        };
        saveCards(storage, { filter: "archived", sort: "cost", grouped: false });
        expect(loadCards(storage)).toEqual({ filter: "archived", sort: "cost", grouped: false });
        saveCards(storage, { filter: "archived", sort: "cost", grouped: true });
        expect(loadCards(storage)).toEqual({ filter: "archived", sort: "cost", grouped: true });
        store["spinner.cards.v1"] = "{";
        expect(loadCards(storage)).toEqual(DEFAULT_CARDS);
        expect(loadCards(undefined)).toEqual(DEFAULT_CARDS);
    });

    it("takes the fresh choice for a field the record does not say or the list lacks", () => {
        const stored = (value: string): SidebarStorage => ({
            getItem: () => value,
            setItem: () => undefined,
        });
        expect(loadCards(stored("{\"filter\":\"up\"}")))
            .toEqual({ filter: "up", sort: "changed", grouped: true });
        expect(loadCards(stored("{\"filter\":\"up\",\"sort\":\"oldest\"}")))
            .toEqual({ filter: "up", sort: "changed", grouped: true });
        // The flat list offers `Needs you first` again: a window that stored it keeps it.
        expect(loadCards(stored("{\"filter\":\"up\",\"sort\":\"needs\"}")))
            .toEqual({ filter: "up", sort: "needs", grouped: true });
        expect(loadCards(stored("{\"filter\":\"active\",\"sort\":\"worked\"}")))
            .toEqual({ filter: "active", sort: "worked", grouped: true });
    });

    it("reads a stored sort `opened` as `changed`, and stores the new id", () => {
        const store: Record<string, string> = {
            // What a window of 2026-12-02 stored for the default sort.
            "spinner.cards.v1": "{\"filter\":\"up\",\"sort\":\"opened\",\"grouped\":false}",
        };
        const storage: SidebarStorage = {
            getItem: (key) => store[key] ?? null,
            setItem: (key, value) => {
                store[key] = value;
            },
        };
        const choice = loadCards(storage);
        expect(choice).toEqual({ filter: "up", sort: "changed", grouped: false });
        saveCards(storage, choice);
        expect(store["spinner.cards.v1"])
            .toBe("{\"filter\":\"up\",\"sort\":\"changed\",\"grouped\":false}");
        expect(loadCards(storage)).toEqual(choice);
    });

    it("reads a choice from before the groups as grouped, and keeps a stored flat list", () => {
        const stored = (value: string): SidebarStorage => ({
            getItem: () => value,
            setItem: () => undefined,
        });
        // What a window of 2026-12-02 stored: the flat list had no such field.
        expect(loadCards(stored("{\"filter\":\"active\",\"sort\":\"name\"}")).grouped)
            .toBe(true);
        expect(loadCards(stored("{\"filter\":\"active\",\"grouped\":false}")))
            .toEqual({ filter: "active", sort: "changed", grouped: false });
        // Only the stored `false` is the flat list: a value of another kind is the default.
        expect(loadCards(stored("{\"grouped\":\"no\"}")).grouped).toBe(true);
        expect(DEFAULT_CARDS.grouped).toBe(true);
    });
});

describe("card activity", () => {
    it("names the lead's step, a wake, an ask, and nothing when quiet", () => {
        const running = cardFace({
            ...listed("s230", "Tool").view,
            activity: {
                lead: {
                    kind: "tool", since: "2026-11-30T11:48:00Z", tool: "bash",
                    summary: "pytest -q",
                },
            },
            summary: {
                ...listed("s230", "Tool").view.summary,
                session: {
                    ...listed("s230", "Tool").view.summary.session,
                    agents: { lead: { harness: "rpc", model: "m", process: "running" } },
                },
            },
        }, NOW);
        expect(running.activity?.text).toBe("running: pytest -q · 12 min");
        expect(running.activity?.warn).toBe(false);
        const quiet = cardFace(listed("s009-bare", "Bare").view, NOW);
        expect(quiet.activity).toBeNull();
        const ask = cardFace({
            ...listed("s233", "You").view,
            waiting_on_operator: {
                since: "2026-11-30T11:00:00Z", agent: "lead",
                excerpt: "send me status",
            },
        }, NOW);
        expect(ask.activity?.text).toBe("waiting on you: send me status");
        expect(ask.activity?.needsYou).toBe(true);
        const item = listed("s233", "You", {
            waiting_on_operator: {
                since: "2026-11-30T11:00:00Z", agent: "lead", excerpt: "send me status",
            },
        });
        expect(visibleSessions([item], "needs", "", "worked")).toHaveLength(1);
    });
});

function withSetup(item: ListedSession, setup: SessionSetup): SessionView {
    return {
        ...item.view,
        setup,
        summary: {
            ...item.view.summary,
            session: { ...item.view.summary.session, setup },
        },
    };
}

describe("setup on the card", () => {
    const started = "2026-11-30T11:58:00Z";
    const running: SessionSetup = {
        state: "running",
        started,
        steps: [{
            repo: "web", what: "install", command: "npm install --legacy-peer-deps",
            state: "running", started,
        }],
    };

    it("names the install while the lead is idle, and suffixes it while the lead works", () => {
        const idle = cardFace(withSetup(listed("s240", "Setup"), running), NOW);
        expect(idle.activity?.text).toBe("setting up: web · npm install · 2 min");
        expect(idle.activity?.warn).toBe(false);
        const working = withSetup(listed("s241", "Working"), running);
        working.summary.session.agents = {
            lead: { harness: "rpc", model: "m", process: "running" },
        };
        working.activity = {
            lead: {
                kind: "tool", since: "2026-11-30T11:59:00Z", tool: "read", summary: "src/app.ts",
            },
        };
        const text = cardFace(working, NOW).activity?.text;
        expect(text).toBe("reading src/app.ts · 1 min · setting up web");
    });

    it("hides the elapsed time before a minute and yields to waiting on you", () => {
        const fresh: SessionSetup = {
            ...running,
            steps: [{ ...running.steps[0], started: "2026-11-30T11:59:30Z", repo: "web",
                what: "install", command: "npm install", state: "running" }],
        };
        expect(cardFace(withSetup(listed("s242", "Fresh"), fresh), NOW).activity?.text)
            .toBe("setting up: web · npm install");
        const ask = withSetup(listed("s243", "Ask"), running);
        ask.waiting_on_operator = {
            since: started, agent: "lead", excerpt: "which copy?",
        };
        expect(cardFace(ask, NOW).activity?.text).toBe("waiting on you: which copy?");
    });

    it("warns on a failed setup and counts it for Needs you", () => {
        const failed: SessionSetup = {
            state: "failed", started, finished: NOW.toISOString(),
            steps: [{
                repo: "web", what: "install", command: "npm install --legacy-peer-deps",
                state: "failed", error: "exit code 1",
            }],
        };
        const face = cardFace(withSetup(listed("s244", "Failed"), failed), NOW);
        expect(face.activity?.text).toBe("setup failed: web · npm install");
        expect(face.activity?.warn).toBe(true);
        expect(face.activity?.needsYou).toBe(true);
        const item = listed("s244", "Failed");
        item.view = withSetup(item, failed);
        expect(visibleSessions([item], "needs", "", "worked")).toHaveLength(1);
        const done: SessionSetup = { state: "done", started, steps: [] };
        expect(cardFace(withSetup(listed("s245", "Done"), done), NOW).activity).toBeNull();
    });
});

describe("memoryPastWarn", () => {
    it("warns only past 85 percent used", () => {
        expect(memoryPastWarn(86, 100)).toBe(true);
        expect(memoryPastWarn(85, 100)).toBe(false);
        expect(memoryPastWarn(1, 0)).toBe(false);
    });
});

describe("pendingTitle and daemonSentence", () => {
    it("uses the first line, and the daemon's error field", () => {
        expect(pendingTitle("\n  Ship refunds  \nmore")).toBe("Ship refunds");
        expect(pendingTitle("")).toBe("New session");
        const error = new Error('POST /sessions failed (409): {"error":"title is taken"}');
        expect(daemonSentence(error)).toBe("title is taken");
        expect(daemonSentence(new Error("offline"))).toBe("offline");
    });

    it("says when the list is sorted or filtered another way than a fresh one", () => {
        expect(cardsChanged(DEFAULT_CARDS)).toBe(false);
        expect(cardsChanged({ ...DEFAULT_CARDS, sort: "cost" })).toBe(true);
        expect(cardsChanged({ ...DEFAULT_CARDS, filter: "archived" })).toBe(true);
        expect(cardsChanged({ filter: "active", sort: "worked", grouped: true })).toBe(true);
        // `Group by project` hides no session, so it does not light the icon.
        expect(cardsChanged({ ...DEFAULT_CARDS, grouped: false })).toBe(false);
    });
});
