// Goal: he finds one model among 300. The menu groups pi's list by provider and, for the
// gateway, by vendor; a variant stands after its base and an alias last; `gem neon` finds
// `gemini-4-neon`; the models he used last are on top; the foot says how old the list is
// and what a refresh found. A flat list in pi's order, or a search that needed the exact
// id, would fail these.
import { describe, expect, it } from "vitest";
import type { ModelView } from "@spinner/protocol";

import {
    MODEL_ROWS_MAX, RECENT_MAX, addedModels, boundGroups, footLine, groupLabel, matchesSearch,
    modelGroups, modelMenu, modelUses, nameText, orderGroup, recentModels, rowText, windowText,
    type ModelMenuInput,
} from "./model-picker.ts";

function model(provider: string, id: string, more: Partial<ModelView> = {}): ModelView {
    return { provider, id, contextWindow: 200_000, reasoning: false, ...more };
}

const NEON = model("openrouter", "google/gemini-4-neon", {
    name: "Gemini 4 Neon", contextWindow: 1_048_576, reasoning: true,
});
/** pi's order: the variants and the alias do not stand where the menu puts them. */
const LIST: ModelView[] = [
    model("anthropic", "claude-x", { contextWindow: 2000, reasoning: true }),
    model("openrouter", "~google/gemini-neon-latest", { name: "Gemini Neon (latest)" }),
    model("openrouter", "anthropic/claude-fable-5.1"),
    NEON,
    model("openrouter", "google/gemini-4-pro"),
    model("openai", "gpt-y", { contextWindow: 0 }),
    model("openrouter", "google/gemini-4-neon:batch"),
    model("openrouter", "anthropic/claude-fable-5.1:batch"),
    model("openrouter", "auto"),
];
const labels = (groups: readonly { label: string | null }[]) => groups.map((g) => g.label);
const texts = (group: { rows: readonly { text: string }[] } | undefined) =>
    group?.rows.map((row) => row.text);
const input = (more: Partial<ModelMenuInput> = {}): ModelMenuInput => ({
    models: LIST, current: "", uses: [], fresh: new Set(), none: null, ...more,
});

describe("groups", () => {
    it("labels a group by provider, and the gateway's by vendor", () => {
        expect(groupLabel(model("anthropic", "claude-x"))).toBe("anthropic");
        expect(groupLabel(NEON)).toBe("openrouter · google");
        expect(groupLabel(model("openrouter", "~google/gemini-neon-latest")))
            .toBe("openrouter · google");
        expect(groupLabel(model("openrouter", "auto"))).toBe("openrouter");
        expect(groupLabel(model("groq", "meta/llama-5"))).toBe("groq");
    });

    it("keeps pi's order of first appearance", () => {
        expect(labels(modelGroups(LIST))).toEqual([
            "anthropic", "openrouter · google", "openrouter · anthropic", "openai", "openrouter",
        ]);
    });

    it("puts a variant directly after its base and an alias after the plain ids", () => {
        const google = modelGroups(LIST)[1];
        expect(texts(google)).toEqual([
            "gemini-4-neon", "gemini-4-neon:batch", "gemini-4-pro", "~gemini-neon-latest",
        ]);
        expect(texts(modelGroups(LIST)[2]))
            .toEqual(["claude-fable-5.1", "claude-fable-5.1:batch"]);
    });

    it("leaves a variant whose base pi does not list where pi has it", () => {
        const group = [model("a", "m:free"), model("a", "n")];
        expect(orderGroup(group).map((entry) => entry.id)).toEqual(["m:free", "n"]);
    });
});

describe("a row", () => {
    it("reads the id without what the label says", () => {
        expect(rowText(NEON)).toBe("gemini-4-neon");
        expect(rowText(model("anthropic", "claude-x"))).toBe("claude-x");
        expect(rowText(model("openrouter", "auto"))).toBe("auto");
    });

    it("shows pi's name only when it adds something", () => {
        expect(nameText(NEON)).toBe("");
        const vendor = { name: "Google: Gemini 4 Neon" };
        expect(nameText(model("openrouter", "google/gemini-4-neon", vendor))).toBe("");
        expect(nameText(model("openrouter", "google/gemini-4-neon:batch", NEON))).toBe("");
        expect(nameText(model("openrouter", "mistralai/mistral-large-2512", {
            name: "Mistral Large 3",
        }))).toBe("Mistral Large 3");
        expect(nameText(model("anthropic", "claude-x"))).toBe("");
    });

    it("says the context window in words, and nothing for 0", () => {
        expect(windowText(1_048_576)).toBe("1.0M");
        expect(windowText(2_000_000)).toBe("2.0M");
        expect(windowText(200_000)).toBe("200k");
        expect(windowText(2000)).toBe("2k");
        expect(windowText(850)).toBe("850");
        expect(windowText(0)).toBe("");
    });

    it("carries the facts, the full id and the `new` mark", () => {
        const fresh = new Set(["openrouter/google/gemini-4-neon"]);
        const row = modelGroups(LIST, fresh)[1]?.rows[0];
        expect(row).toEqual({
            key: "openrouter/google/gemini-4-neon", value: "openrouter/google/gemini-4-neon",
            text: "gemini-4-neon", name: "", window: "1.0M", reasoning: true, fresh: true,
            listed: true,
        });
    });
});

describe("search", () => {
    it.each(["gem neon", "neon", "openrouter gemini 4", "NEON  gem", "Gemini 4 Neon"])(
        "`%s` finds google/gemini-4-neon",
        (query) => expect(matchesSearch(NEON, query.trim())).toBe(true),
    );

    it("needs every part", () => {
        expect(matchesSearch(NEON, "gem zinc")).toBe(false);
        expect(matchesSearch(NEON, "anthropic neon")).toBe(false);
    });

    it("keeps the groups as labels over their matches and draws no Recent", () => {
        const menu = modelMenu(input({ current: "anthropic/claude-x" }), " gem neon ");
        expect(labels(menu.groups)).toEqual(["openrouter · google"]);
        expect(texts(menu.groups[0])).toEqual([
            "gemini-4-neon", "gemini-4-neon:batch", "~gemini-neon-latest",
        ]);
        expect(menu.notes).toEqual([]);
    });

    it("says a miss in one line", () => {
        expect(modelMenu(input(), "zebra")).toEqual({
            groups: [], notes: ["No model matches “zebra”."],
        });
    });
});

describe("Recent", () => {
    const known = new Set(LIST.map((entry) => `${entry.provider}/${entry.id}`));
    const uses = [
        { model: "openai/gpt-y", at: "2026-12-01T10:00:00Z" },
        { model: "openrouter/google/gemini-4-neon", at: "2026-12-03T10:00:00Z" },
        { model: "openai/gpt-y", at: "2026-12-02T10:00:00Z" },
        { model: "retired/model", at: "2026-12-03T11:00:00Z" },
    ];

    it("lists the chosen model first, then the last used, each once", () => {
        expect(recentModels("anthropic/claude-x", uses, known)).toEqual([
            "anthropic/claude-x", "openrouter/google/gemini-4-neon", "openai/gpt-y",
        ]);
        expect(recentModels("openai/gpt-y", uses, known)).toEqual([
            "openai/gpt-y", "openrouter/google/gemini-4-neon",
        ]);
        expect(recentModels("", [], known)).toEqual([]);
    });

    it("stops at its bound", () => {
        const many = LIST.map((entry, index) => ({
            model: `${entry.provider}/${entry.id}`, at: `2026-12-0${index + 1}T00:00:00Z`,
        }));
        expect(recentModels("", many, known)).toHaveLength(RECENT_MAX);
    });

    it("reads the models of the sessions' agents, not `default`", () => {
        const view = {
            summary: { session: {
                created: "2026-12-01T00:00:00Z", last_interaction: "2026-12-02T00:00:00Z",
                agents: { lead: { model: "openai/gpt-y" }, aux: { model: "default" } },
            } },
        };
        expect(modelUses([["s1", view]])).toEqual([
            { model: "openai/gpt-y", at: "2026-12-02T00:00:00Z" },
        ]);
    });

    it("is drawn first, with the row for no model above it where a form has one", () => {
        const form = input({ current: "openai/gpt-y", uses, none: "default model" });
        const menu = modelMenu(form, "");
        expect(labels(menu.groups).slice(0, 3)).toEqual([null, "Recent", "anthropic"]);
        expect(texts(menu.groups[0])).toEqual(["default model"]);
        expect(texts(menu.groups[1])).toEqual(["openai/gpt-y", "openrouter/google/gemini-4-neon"]);
        expect(menu.groups[1]?.rows[0]?.key).toBe("recent openai/gpt-y");
    });

    it("lists a current model pi does not list, as not in the list", () => {
        const menu = modelMenu(input({ current: "retired/model" }), "");
        expect(menu.groups[0]?.rows).toEqual([{
            key: "recent retired/model", value: "retired/model", text: "retired/model", name: "",
            window: "", reasoning: false, fresh: false, listed: false,
        }]);
    });
});

describe("the bound on drawn rows", () => {
    const many = Array.from({ length: 2000 }, (_, index) => model("big", `m-${index}`));

    it("draws at most its bound and says how many more match", () => {
        const menu = modelMenu(input({ models: many }), "");
        const drawn = menu.groups.reduce((sum, group) => sum + group.rows.length, 0);
        expect(drawn).toBe(MODEL_ROWS_MAX);
        expect(menu.notes).toEqual([`${2000 - MODEL_ROWS_MAX} more match. Type to find one.`]);
        expect(modelMenu(input({ models: many }), "m-19").notes).toEqual([]);
    });

    it("cuts inside a group and drops the groups after it", () => {
        const { shown, hidden } = boundGroups(modelGroups(LIST), 3);
        expect(shown.map((group) => group.rows.length)).toEqual([1, 2]);
        expect(hidden).toBe(LIST.length - 3);
    });
});

describe("the foot", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const read = "2026-12-03T08:59:00Z";

    it("says the count and how old the list is", () => {
        expect(footLine(298, read, null, now)).toEqual({
            text: "298 models · read 3 h ago", warn: false,
        });
        expect(footLine(1, "2026-12-03T12:00:00Z", null, now).text)
            .toBe("1 model · read just now");
        expect(footLine(0, null, null, now)).toEqual({ text: "not read yet", warn: false });
    });

    it("says what a refresh found", () => {
        const done = "2026-12-03T12:00:00Z";
        expect(footLine(302, done, { kind: "done", added: 4 }, now).text)
            .toBe("302 models · +4 new");
        expect(footLine(298, done, { kind: "done", added: 0 }, now).text)
            .toBe("298 models · read just now");
    });

    it("says the daemon's note in the warn tone", () => {
        const note = "pi could not refresh its model catalog (exit 1).";
        expect(footLine(298, read, { kind: "note", note }, now))
            .toEqual({ text: note, warn: true });
    });

    it("counts the models a refresh added", () => {
        expect([...addedModels(LIST.slice(0, 3), LIST.slice(0, 5))]).toEqual([
            "openrouter/google/gemini-4-neon", "openrouter/google/gemini-4-pro",
        ]);
    });
});
