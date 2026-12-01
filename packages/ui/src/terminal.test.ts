import { BUILTIN_THEMES, derive_layers, type ThemeBuiltinName } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";
import {
    keyDecision,
    placeIndex,
    reconnectDelay,
    resizeToSend,
    tabTitle,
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
        expect(keyDecision({ key: "b", meta: true, ctrl: false, alt: false, selection: false }))
            .toBe("app");
        expect(keyDecision({ key: "c", meta: true, ctrl: false, alt: false, selection: true }))
            .toBe("copy");
        expect(keyDecision({ key: "c", meta: true, ctrl: false, alt: false, selection: false }))
            .toBe("app");
        expect(keyDecision({ key: "c", meta: false, ctrl: true, alt: false, selection: false }))
            .toBe("terminal");
        expect(keyDecision({ key: "v", meta: true, ctrl: false, alt: false, selection: false }))
            .toBe("paste");
        expect(keyDecision({ key: "k", meta: true, ctrl: false, alt: false, selection: false }))
            .toBe("clear");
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

describe("ANSI contrast on the pane", () => {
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
