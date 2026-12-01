// The settings page's sections and the documents a control writes. Each control saves the
// whole document at once; these functions are the only place a key is added or removed.
import type { Settings, ThinkingLevel } from "@spinner/protocol";

export const SETTINGS_SECTIONS = [
    { id: "general", label: "General" },
    { id: "sessions", label: "New sessions" },
    { id: "integrations", label: "Integrations" },
    { id: "usage", label: "Usage and costs" },
    { id: "about", label: "About" },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export const AS_PI_DECIDES = "as pi decides";

/** Absent, or anything but false, means the poller keeps syncing. */
export function linearSwitchOn(settings: Settings): boolean {
    return settings.integrations?.linear?.enabled !== false;
}

export function withTheme(settings: Settings, theme: string): Settings {
    return { ...settings, theme };
}

export function withGithub(settings: Settings, github: "guarded" | "full"): Settings {
    return { ...settings, agents: { ...settings.agents, github } };
}

export function withDefaultProject(settings: Settings, project: string): Settings {
    const next = { ...settings };
    if (project === "") {
        delete next.default_project;
    } else {
        next.default_project = project;
    }
    return next;
}

export function withDefaultModel(settings: Settings, model: string): Settings {
    const next = { ...settings };
    if (model === "") {
        delete next.default_model;
    } else {
        next.default_model = model;
    }
    return next;
}

export function withDefaultThinking(settings: Settings, level: ThinkingLevel | ""): Settings {
    const next = { ...settings };
    if (level === "") {
        delete next.default_thinking;
    } else {
        next.default_thinking = level;
    }
    return next;
}

/** Empty or 0 drops the key: absent means no limit, which is today's behaviour. */
export function withSpendLimit(settings: Settings, usd: number | null): Settings {
    const next: Settings = { ...settings, sessions: { ...settings.sessions } };
    if (usd === null || usd <= 0) {
        delete next.sessions?.spend_limit_usd;
        if (next.sessions !== undefined && Object.keys(next.sessions).length === 0) {
            delete next.sessions;
        }
        return next;
    }
    next.sessions = { ...next.sessions, spend_limit_usd: usd };
    return next;
}

export function withLinearEnabled(settings: Settings, enabled: boolean): Settings {
    return {
        ...settings,
        integrations: { ...settings.integrations, linear: { enabled } },
    };
}

/**
 * The project path the new-session form should show. Empty when the operator chose none,
 * so a later open does not put the default back after they cleared it in this draft.
 */
export function preselectedProject(current: string, settings: Settings | null): string {
    if (current !== "" || settings?.default_project === undefined) {
        return current;
    }
    return settings.default_project;
}
