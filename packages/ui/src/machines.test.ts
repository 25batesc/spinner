// Goal: the limits of the machine marks (docs/DESIGN.md, "The machine marks") hold in the
// style sheets.
// A mark moves by `transform` and `opacity` only, every animation of a mark is declared where
// motion is allowed, and no other style sheet moves a state's mark. The working mark is the
// blade and its name is `Running`; a state's mark is the still blade in the state's tone. The
// plain controls' glyphs are drawn in the same hand.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MachineMark } from "./MachineMark.tsx";
import { Icon } from "./PaneHead.tsx";
import { StateMark } from "./StateMark.tsx";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const MACHINES = readFileSync(new URL("./machines.css", import.meta.url), "utf8");

/** The text between the brace that follows `at` and its closing brace. */
function blockAt(css: string, at: number): string {
    const open = css.indexOf("{", at);
    let depth = 0;
    for (let index = open; index < css.length; index += 1) {
        if (css[index] === "{") {
            depth += 1;
        } else if (css[index] === "}") {
            depth -= 1;
            if (depth === 0) {
                return css.slice(open + 1, index);
            }
        }
    }
    throw new Error("a block does not close");
}

function keyframes(css: string): { name: string; body: string }[] {
    return [...css.matchAll(/@keyframes ([\w-]+)/g)].map((match) => ({
        name: match[1] ?? "", body: blockAt(css, match.index),
    }));
}

describe("the machine marks' motion", () => {
    it("moves by transform and opacity only", () => {
        const frames = keyframes(MACHINES);
        expect(frames.map((frame) => frame.name)).toEqual([
            "machine-index", "machine-platen", "machine-squeeze", "machine-land", "machine-ship",
        ]);
        const properties = frames.flatMap((frame) =>
            [...frame.body.matchAll(/([a-z-]+):/g)].map((match) => match[1]));
        expect([...new Set(properties)].sort()).toEqual(["opacity", "transform"]);
    });

    it("declares every animation under no reduced motion and Motion on", () => {
        const allowed = blockAt(MACHINES, MACHINES.indexOf("@media (prefers-reduced-motion"));
        const count = (css: string) => [...css.matchAll(/\banimation:/g)].length;
        expect(count(allowed)).toBe(6);
        expect(count(MACHINES)).toBe(count(allowed));
        const bare = allowed.replace(/\/\*[\s\S]*?\*\//g, "");
        const rules = [...bare.matchAll(/^ {4}([^\s}][^{]*)\{/gm)].map((match) => match[1] ?? "");
        expect(rules).toHaveLength(6);
        for (const rule of rules) {
            expect(rule).toMatch(/^:root:not\(\[data-motion="off"\]\) \.machine\[/);
        }
    });

    it("turns the blade one tooth of five in 0.38 s of each second", () => {
        expect(MACHINES).toContain("--machine-step: 72deg;");
        expect(MACHINES).toContain("animation: machine-index 1s cubic-bezier(0.3, 0, 0.1, 1)");
        expect(blockAt(MACHINES, MACHINES.indexOf("@keyframes machine-index")))
            .toContain("38%, 100% { transform: rotate(var(--machine-step)); }");
    });

    it("is the only motion of a state: no other style sheet has the old pulses", () => {
        const others = readdirSync(SRC).filter((name) => name.endsWith(".css")
            && name !== "machines.css");
        const names = others.flatMap((name) =>
            keyframes(readFileSync(`${SRC}/${name}`, "utf8")).map((frame) => frame.name));
        // A row that was just changed flashes once, Home's big blade turns once when Home
        // appears (`home.test.ts`), and the rainbow theme cycles its accent.
        expect(names.sort()).toEqual(["flash", "home-arrive", "rainbow-accent"]);
    });
});

describe("a plain control's glyph", () => {
    it("has square caps and mitred joins, and a pull-request glyph keeps its round ends", () => {
        const plain = renderToStaticMarkup(createElement(Icon, { name: "close" }));
        expect(plain)
            .toContain('stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"');
        for (const name of ["pull-request", "pr-merged", "pr-closed"] as const) {
            const glyph = renderToStaticMarkup(createElement(Icon, { name }));
            expect(glyph).toContain('stroke-linecap="round" stroke-linejoin="round"');
        }
        const plugin = renderToStaticMarkup(createElement(Icon, { name: { path: "M2 2h12" } }));
        expect(plugin).toContain('stroke-linecap="square"');
    });
});

describe("a machine mark", () => {
    it("is the blade for work that runs, with the tip Running, unheard without a label", () => {
        const html = renderToStaticMarkup(createElement(StateMark, { state: "working" }));
        expect(html).toContain('class="machine" data-kind="blade" data-motion="run"');
        expect(html).toContain("<title>Running</title>");
        expect(html).toContain('aria-hidden="true"');
        expect(html).not.toContain("role=");
    });

    it("is the still blade with its state for every state but work that runs", () => {
        for (const state of ["needs", "seen", "failed", "ok", "plain"] as const) {
            const html = renderToStaticMarkup(createElement(StateMark, { state }));
            expect(html).toContain(`class="machine" data-kind="blade" data-state="${state}"`);
            expect(html).not.toContain("data-motion");
            expect(html).toContain('width="12" height="12"');
        }
        expect(renderToStaticMarkup(createElement(StateMark, { state: "working" })))
            .not.toContain("data-state");
        expect(renderToStaticMarkup(createElement(StateMark, { state: "needs", size: 10 })))
            .toContain('width="10" height="10"');
    });

    it("says seen and not seen in words, which differ by brightness alone", () => {
        const tip = (state: "needs" | "seen" | "failed") =>
            renderToStaticMarkup(createElement(StateMark, { state }));
        expect(tip("needs")).toContain("<title>Needs you, not seen yet</title>");
        expect(tip("seen")).toContain("<title>Waits on you</title>");
        expect(tip("failed")).toContain("<title>Failed</title>");
    });

    it("gives each state its tone through a token, and the dimmed warn tone to seen", () => {
        const tones = {
            needs: "warn", seen: "warn-dim", failed: "fail", ok: "ok", plain: "text-3",
        };
        for (const [state, token] of Object.entries(tones)) {
            expect(MACHINES)
                .toContain(`.machine[data-state="${state}"] { color: var(--${token}); }`);
        }
    });

    it("is an image with its name when a label is given", () => {
        const html = renderToStaticMarkup(
            createElement(StateMark, { state: "working", label: "Running" }),
        );
        expect(html).toContain('role="img" aria-label="Running"');
        expect(html).not.toContain("aria-hidden");
    });

    it("is 12 px unless it is given 9 or 14, and still unless it is given a motion", () => {
        const plain = renderToStaticMarkup(createElement(MachineMark, { kind: "gear" }));
        expect(plain).toContain('width="12" height="12"');
        expect(plain).not.toContain("data-motion");
        const press = renderToStaticMarkup(
            createElement(MachineMark, { kind: "press", size: 14, motion: "settle" }),
        );
        expect(press).toContain('viewBox="0 0 14 14" width="14" height="14"');
        expect(press).toContain('data-motion="settle"');
        expect(press).toContain('class="machine-platen"');
    });
});
