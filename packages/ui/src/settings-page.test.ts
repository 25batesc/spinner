// Goal: a control writes one key and leaves the rest, and an absent Linear switch stays on.
import { describe, expect, it } from "vitest";
import { SETTINGS_DEFAULT, type Settings } from "@spinner/protocol";

import {
    AS_PI_DECIDES,
    SETTINGS_SECTIONS,
    linearSwitchOn,
    preselectedProject,
    withDefaultModel,
    withDefaultProject,
    withDefaultThinking,
    withLinearEnabled,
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

    it("treats a missing Linear switch as on, and writes false without dropping GitHub", () => {
        expect(linearSwitchOn(SETTINGS_DEFAULT)).toBe(true);
        expect(linearSwitchOn({ theme: "system", integrations: {} })).toBe(true);
        const off = withLinearEnabled(BASE, false);
        expect(off.integrations?.linear?.enabled).toBe(false);
        expect(off.agents?.github).toBe("guarded");
        expect(linearSwitchOn(off)).toBe(false);
        expect(preselectedProject("", { theme: "system", default_project: "/p" })).toBe("/p");
        expect(preselectedProject("/other", { theme: "system", default_project: "/p" }))
            .toBe("/other");
    });
});
