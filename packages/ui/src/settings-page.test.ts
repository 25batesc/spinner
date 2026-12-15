// Goal: a control writes one key and leaves the rest, and the page lists Integrations only
// in a build that has a plugin.
import { describe, expect, it } from "vitest";
import type { Settings } from "@spinner/protocol";

import {
    AS_PI_DECIDES,
    SETTINGS_SECTIONS,
    preselectedProject,
    withDefaultModel,
    withDefaultProject,
    withDefaultThinking,
    withMotion,
    withSubagentModel,
    withSubagentThinking,
    settingsSections,
} from "./settings-page.ts";

const BASE: Settings = { theme: "dark", agents: { github: "guarded" } };

describe("settings documents", () => {
    it("lists the five sections in page order", () => {
        expect(SETTINGS_SECTIONS.map((section) => section.label)).toEqual([
            "General", "New sessions", "Integrations", "Usage and costs", "About",
        ]);
        expect(AS_PI_DECIDES).toBe("as pi decides");
    });

    it("sets and clears the new-session defaults without dropping the theme", () => {
        expect(withDefaultProject(BASE, "/tmp/acme/spinner.yaml").default_project)
            .toBe("/tmp/acme/spinner.yaml");
        expect(withDefaultProject(BASE, "").default_project).toBeUndefined();
        expect(withDefaultModel(BASE, "openai/gpt-y").default_model).toBe("openai/gpt-y");
        expect(withDefaultModel({ ...BASE, default_model: "openai/gpt-y" }, "").default_model)
            .toBeUndefined();
        const thinking = withDefaultThinking(BASE, "high");
        expect(thinking.default_thinking).toBe("high");
        expect(thinking.theme).toBe("dark");
        expect(withDefaultThinking(thinking, "").default_thinking).toBeUndefined();
    });

    it("sets and clears the subagent model and thinking level and keeps the defaults", () => {
        const base: Settings = { ...BASE, default_model: "openai/gpt-y" };
        const model = withSubagentModel(base, "openrouter/openai/gpt-sub");
        expect(model.subagent_model).toBe("openrouter/openai/gpt-sub");
        expect(model.default_model).toBe("openai/gpt-y");
        expect(withSubagentModel(model, "").subagent_model).toBeUndefined();
        const thinking = withSubagentThinking(model, "high");
        expect(thinking.subagent_thinking).toBe("high");
        expect(thinking.subagent_model).toBe("openrouter/openai/gpt-sub");
        expect(withSubagentThinking(thinking, "").subagent_thinking).toBeUndefined();
    });

    it("writes motion only when it is off, so an old document stays as it was", () => {
        const off = withMotion(BASE, false);
        expect(off).toEqual({ ...BASE, motion: false });
        expect(withMotion(off, true)).toEqual(BASE);
        expect(withMotion(BASE, true)).toEqual(BASE);
    });

    it("leaves Integrations out of a build without a plugin", () => {
        expect(settingsSections(0).map((section) => section.id)).toEqual([
            "general", "sessions", "usage", "about",
        ]);
        expect(settingsSections(1)).toEqual([...SETTINGS_SECTIONS]);
    });

    it("preselects the default project unless the draft names one", () => {
        expect(preselectedProject("", { theme: "system", default_project: "/p" })).toBe("/p");
        expect(preselectedProject("/other", { theme: "system", default_project: "/p" }))
            .toBe("/other");
    });
});
