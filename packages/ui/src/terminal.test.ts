import {
    BUILTIN_THEMES,
    derive_layers,
    TERMINAL_SLOTS_MAX,
    terminal_slots,
    type ThemeBuiltinName,
} from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";
import {
    HAD_KEYS_MAX,
    keptScreens,
    keyDecision,
    LIVE_SCREENS_MAX,
    lowestUnusedSlot,
    moveTargets,
    noteKey,
    placeIndex,
    reconnectDelay,
    resizeToSend,
    shownFirst,
    slotHoldings,
    slotLabel,
    startsByItself,
    slotTabLabel,
    tabTitle,
    terminalAddEntries,
    type SlotTab,
} from "./terminal.ts";

describe("terminal panel rules", () => {
    it("names a tab by place and number, then by the shell title", () => {
        expect(tabTitle("web", 1, null)).toBe("web · 1");
        expect(tabTitle("session", 2, "  ")).toBe("session · 2");
        expect(tabTitle("web", 1, "vim")).toBe("web · vim");
        expect(tabTitle("web", 1, "x".repeat(40)).length).toBe("web · ".length + 24);
    });

    it("numbers terminals in one place by creation order", () => {
        const tabs = [
            { id: "b", where: "web", created: "2026-12-01T00:00:02Z" },
            { id: "a", where: "web", created: "2026-12-01T00:00:01Z" },
            { id: "c", where: "session", created: "2026-12-01T00:00:03Z" },
        ];
        expect(placeIndex(tabs, "a")).toBe(1);
        expect(placeIndex(tabs, "b")).toBe(2);
        expect(placeIndex(tabs, "c")).toBe(1);
    });

    it("backs off five times and then stops", () => {
        expect(reconnectDelay(1)).toBe(250);
        expect(reconnectDelay(5)).toBe(5000);
        expect(reconnectDelay(6)).toBeNull();
        expect(reconnectDelay(0)).toBeNull();
    });

    it("keeps the app's command keys and leaves Ctrl+C to the shell", () => {
        const none = { meta: false, ctrl: false, alt: false, shift: false, selection: false };
        const cmd = { ...none, meta: true };
        expect(keyDecision({ ...cmd, key: "b" })).toBe("app");
        expect(keyDecision({ ...cmd, key: "c", selection: true })).toBe("copy");
        expect(keyDecision({ ...cmd, key: "c" })).toBe("app");
        expect(keyDecision({ ...none, key: "c", ctrl: true })).toBe("terminal");
        expect(keyDecision({ ...cmd, key: "v" })).toBe("paste");
    });

    it("hands the window its switcher, its next-needs jump and its key of a new session", () => {
        const none = { meta: false, ctrl: false, alt: false, shift: false, selection: false };
        const cmd = { ...none, meta: true };
        expect(keyDecision({ ...cmd, key: "k" })).toBe("app");
        expect(keyDecision({ ...cmd, key: "j" })).toBe("app");
        expect(keyDecision({ ...cmd, key: "n" })).toBe("app");
        // The key of the main view went with it, and the window has none with Shift.
        expect(keyDecision({ ...cmd, key: "H", shift: true })).toBe("terminal");
        expect(keyDecision({ ...cmd, key: "N", shift: true })).toBe("terminal");
        // The same letters with Ctrl are the shell's: kill-line, newline, backspace.
        expect(keyDecision({ ...none, key: "k", ctrl: true })).toBe("terminal");
        expect(keyDecision({ ...none, key: "j", ctrl: true })).toBe("terminal");
        expect(keyDecision({ ...none, key: "h", ctrl: true, shift: true })).toBe("terminal");
        expect(keyDecision({ ...cmd, key: "k", alt: true })).toBe("terminal");
    });

    it("hands the window its key of the dock's New tab, and keeps the shell's Ctrl+T", () => {
        const none = { meta: false, ctrl: false, alt: false, shift: false, selection: false };
        const cmd = { ...none, meta: true };
        expect(keyDecision({ ...cmd, key: "t" })).toBe("app");
        expect(keyDecision({ ...cmd, key: "T" })).toBe("app");
        expect(keyDecision({ ...cmd, key: "T", shift: true })).toBe("terminal");
        expect(keyDecision({ ...cmd, key: "t", alt: true })).toBe("terminal");
        // Ctrl+T is the shell's: it swaps the two characters at the cursor.
        expect(keyDecision({ ...none, key: "t", ctrl: true })).toBe("terminal");
        expect(keyDecision({ ...none, key: "t" })).toBe("terminal");
    });

    it("sends a resize only when the host is visible and the cells changed", () => {
        const next = { cols: 80, rows: 24 };
        expect(resizeToSend(null, next, 0, 400)).toBeNull();
        expect(resizeToSend(null, next, 800, 400)).toEqual(next);
        expect(resizeToSend(next, next, 800, 400)).toBeNull();
        expect(resizeToSend(next, { cols: 81, rows: 24 }, 800, 400))
            .toEqual({ cols: 81, rows: 24 });
    });
});

const NORMAL = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

describe("ANSI contrast on the terminal's screen, which has the card's fill", () => {
    it("keeps normal colours readable, except black on dark and white on light", () => {
        const lines: string[] = [];
        for (const name of Object.keys(BUILTIN_THEMES) as ThemeBuiltinName[]) {
            const palette = BUILTIN_THEMES[name];
            const background = derive_layers(palette).bg_pane;
            const onWhite = contrastRatio("#ffffff", background);
            const onBlack = contrastRatio("#000000", background);
            const dark = onWhite > onBlack;
            NORMAL.forEach((key, index) => {
                const ratio = contrastRatio(palette.terminal[key], background);
                lines.push(`${name} ansi-${index} ${key} ${ratio.toFixed(2)} on ${background}`);
                const exempt = (dark && key === "black") || (!dark && key === "white");
                if (!exempt) {
                    expect(ratio).toBeGreaterThanOrEqual(3);
                }
            });
        }
        console.log(lines.join("\n"));
    });
});

describe("terminal panels", () => {
    const tab = (id: string, slot: string, where: string): SlotTab => (
        { id, slot, where, created: `2026-12-01T00:00:0${id}Z` }
    );
    const tabs = [tab("1", "terminal", "web"), tab("2", "terminal-3", "web"),
        tab("3", "terminal-3", "api")];

    it("names a panel by its number, and by its one terminal's place", () => {
        expect(slotLabel("terminal")).toBe("Terminal");
        expect(slotLabel("terminal-3")).toBe("Terminal 3");
        expect(slotTabLabel("terminal", tabs)).toBe("Terminal · web");
        // Two terminals: the inner strip names them, so the dock tab does not.
        expect(slotTabLabel("terminal-3", tabs)).toBe("Terminal 3");
        expect(slotTabLabel("terminal-2", tabs)).toBe("Terminal 2");
        expect(slotHoldings("terminal-3", tabs, { 2: "vim" })).toBe(
            "Terminal 3 · web · vim, api · 1",
        );
    });

    it("offers the closed panels that hold terminals, and one new panel", () => {
        // Nothing open: the two closed panels that hold terminals, and a new one.
        expect(terminalAddEntries(new Set(), tabs, {})).toEqual([
            { panel: "terminal", label: "Terminal · web · 1", fresh: false },
            { panel: "terminal-3", label: "Terminal 3 · web · 2, api · 1", fresh: false },
            { panel: "terminal-2", label: "New terminal", fresh: true },
        ]);
        // Open panels are not offered; the new panel is the lowest unused one.
        expect(terminalAddEntries(new Set(["terminal", "terminal-3"]), tabs, {})).toEqual([
            { panel: "terminal-2", label: "New terminal", fresh: true },
        ]);
        // With no terminal anywhere the new panel is the first one, `Terminal`.
        expect(terminalAddEntries(new Set(), [], {})).toEqual([
            { panel: "terminal", label: "New terminal", fresh: true },
        ]);
        // At the bound nothing new is offered.
        const every = new Set(terminal_slots());
        expect(lowestUnusedSlot(every, [])).toBeNull();
        expect(terminalAddEntries(every, tabs, {})).toEqual([]);
        expect(terminal_slots().length).toBe(TERMINAL_SLOTS_MAX);
    });

    it("moves a terminal only to another panel that is open or in use", () => {
        expect(moveTargets("terminal", new Set(["terminal", "terminal-2"]), tabs)).toEqual([
            "terminal-2", "terminal-3",
        ]);
        expect(moveTargets("terminal-3", new Set(), tabs)).toEqual(["terminal"]);
    });

    it("keeps the most recently shown xterm instances and no more", () => {
        let recency: string[] = [];
        for (const id of ["a", "b", "c", "a"]) {
            recency = shownFirst(recency, id);
        }
        expect(recency).toEqual(["a", "c", "b"]);
        expect([...keptScreens(recency, 2)]).toEqual(["a", "c"]);
        expect(keptScreens(recency, LIVE_SCREENS_MAX).has("b")).toBe(true);
    });
});

describe("a Terminal panel that starts its first shell by itself", () => {
    const fresh = { shown: true, listed: true, count: 0, blocked: false, had: false };

    it("starts one when he looks at a panel that never had a shell", () => {
        expect(startsByItself(fresh)).toBe(true);
    });

    it("waits for the daemon's list, and for the panel to be in front", () => {
        expect(startsByItself({ ...fresh, listed: false })).toBe(false);
        expect(startsByItself({ ...fresh, shown: false })).toBe(false);
    });

    it("starts none beside a shell, a refusal or an older host", () => {
        expect(startsByItself({ ...fresh, count: 1 })).toBe(false);
        expect(startsByItself({ ...fresh, blocked: true })).toBe(false);
    });

    it("leaves a panel empty whose shells he ended or that exited", () => {
        expect(startsByItself({ ...fresh, had: true })).toBe(false);
    });

    it("remembers a bounded number of panels, the oldest dropped first", () => {
        const keys = new Set<string>();
        noteKey(keys, "s1/terminal", 2);
        noteKey(keys, "s1/terminal", 2);
        noteKey(keys, "s2/terminal", 2);
        expect([...keys]).toEqual(["s1/terminal", "s2/terminal"]);
        noteKey(keys, "s3/terminal", 2);
        expect([...keys]).toEqual(["s2/terminal", "s3/terminal"]);
        expect(HAD_KEYS_MAX).toBeGreaterThan(256);
    });
});
