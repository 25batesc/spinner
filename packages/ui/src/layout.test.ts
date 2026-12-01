// The side panel: a drag clamps, a drag past the snap hides it, a narrow window
// shrinks then hides it without changing the stored width, and the old three-pane
// record still yields the sessions width.
import { describe, expect, it } from "vitest";

import {
    DEFAULT_SIDE,
    STORAGE_KEY,
    columns,
    fitSide,
    loadSide,
    reduceSide,
    saveSide,
    type LayoutStorage,
    type SideState,
} from "./layout.ts";

function memory(initial: Record<string, string> = {}): LayoutStorage & { store: typeof initial } {
    const store = { ...initial };
    return {
        store,
        getItem: (key) => store[key] ?? null,
        setItem: (key, value) => {
            store[key] = value;
        },
    };
}

describe("reduceSide", () => {
    it("clamps a drag and hides only on collapse", () => {
        const wide = reduceSide(DEFAULT_SIDE, { kind: "drag", width: 999 });
        expect(wide).toEqual({ width: 480, hidden: false });
        const narrow = reduceSide(DEFAULT_SIDE, { kind: "drag", width: 60 });
        expect(narrow).toEqual({ width: 140, hidden: false });
        const hidden = reduceSide(wide, { kind: "collapse", remember: 300 });
        expect(hidden).toEqual({ width: 300, hidden: true });
        expect(reduceSide(hidden, { kind: "restore" })).toEqual({ width: 300, hidden: false });
    });
});

describe("fitSide and columns", () => {
    it("leaves a layout that fits, and one not measured yet, alone", () => {
        expect(fitSide(DEFAULT_SIDE, 0)).toBe(DEFAULT_SIDE);
        expect(fitSide(DEFAULT_SIDE, 1200)).toBe(DEFAULT_SIDE);
        expect(columns(DEFAULT_SIDE)).toBe("260px 6px minmax(0, 1fr)");
    });

    it("steps the side panel down, then hides it, so the dock keeps 280 px", () => {
        // Room for 200 px: below full (240), so the panel steps to the pills width.
        expect(fitSide(DEFAULT_SIDE, 200 + 6 + 280)).toEqual({ width: 190, hidden: false });
        expect(fitSide(DEFAULT_SIDE, 140 + 6 + 280)).toEqual({ width: 140, hidden: false });
        const hidden = fitSide(DEFAULT_SIDE, 400);
        expect(hidden.hidden).toBe(true);
        expect(columns(hidden)).toBe("minmax(0, 1fr)");
        expect(DEFAULT_SIDE).toEqual({ width: 260, hidden: false });
    });
});

describe("loadSide and saveSide", () => {
    it("reads the sessions pane of the old record and writes the width back", () => {
        const storage = memory({
            [STORAGE_KEY]: JSON.stringify({
                panes: {
                    sessions: { width: 300, collapsed: false, hidden: true, popped: false },
                    agents: { width: 640, collapsed: false, hidden: false },
                    previews: { width: 520, collapsed: true, hidden: false },
                },
                expanded: true,
            }),
        });
        const loaded = loadSide(storage);
        expect(loaded).toEqual({ width: 300, hidden: true });
        const next: SideState = { width: 220, hidden: false };
        saveSide(storage, next);
        const raw = JSON.parse(storage.store[STORAGE_KEY] ?? "{}") as {
            panes: { agents: { width: number }; sessions: { width: number; hidden: boolean } };
            expanded: boolean;
        };
        expect(raw.panes.sessions).toMatchObject({ width: 220, hidden: false });
        expect(raw.panes.agents.width).toBe(640);
        expect(raw.expanded).toBe(true);
        expect(loadSide(memory())).toEqual(DEFAULT_SIDE);
    });
});
