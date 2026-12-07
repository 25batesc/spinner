// The UI's side of the plugin seam (docs/PLUGINS.md, "The UI seam"). A plugin is a package
// under `plugins/<id>/` whose `ui/index.ts` exports one `UiPlugin`; `plugin-loader.ts` finds
// them at build time and `main.tsx` registers them here before the first render. The base
// draws each slot below and knows nothing of its content. Without a plugin every slot is
// empty. The switch is the base's (`pluginOn`): no slot of a plugin that is off is drawn.
// This file names no plugin and imports no React at run time.
import type { ComponentType } from "react";

import type {
    ApprovalView, ChangePr, ChangeView, IntegrationAgents, Job, PluginBlock, ProjectSummary,
    ProjectView, SessionView, Settings,
} from "@spinner/protocol";
import { PLUGIN_SWITCH_KEY, plugin_enabled } from "@spinner/protocol";

import { RESERVED_TABS } from "./route.ts";

/** What a plugin's dock panel is drawn with. */
export interface UiPanelProps {
    sessions: readonly [string, SessionView][];
    selected: string | undefined;
    onSelect: (dir: string) => void;
}

/**
 * A dock panel a plugin adds. It is a panel of the session level, as the base's are: the
 * Layout menu and each group's `+` list it, and it opens as a tab of the largest group.
 */
export interface UiPanel {
    id: string;
    /** The tab's label. */
    label: string;
    /**
     * The name and the glyph of the panel's icon on the rail. The rail went on 2026-12-01
     * and the base reads neither; a plugin written for it still compiles under `api: 1`.
     */
    railLabel?: string;
    icon?: string;
    Panel: ComponentType<UiPanelProps>;
}

/** What a plugin's page is drawn with. */
export interface UiMainTabProps {
    sessions: readonly [string, SessionView][];
    /** The session the operator was in last, if any: its rows may be marked. */
    selected: string | undefined;
    /** Enters a session: the work area leaves the page for it. */
    onSelect: (dir: string) => void;
}

/**
 * A page a plugin adds to the work area: a page about the app, not about one session.
 * The drawer's foot lists it after Projects, by its label and count. It keeps the name
 * `main tab` of the seam (`api: 1`), from when the pages were tabs of a main view. Its id
 * is the page's address (`#/<id>`), so it is not one of the base's (`RESERVED_TABS` in
 * `route.ts`).
 */
export interface UiMainTab {
    id: string;
    /** The tab's label. */
    label: string;
    /** The number beside the label; none without it. */
    count?(sessions: readonly [string, SessionView][]): number;
    Tab: ComponentType<UiMainTabProps>;
}

/** A badge on a pull-request row or a group headline: an icon, a few characters, a link. */
export interface UiChip {
    key: string;
    text: string;
    href: string;
    title: string;
    /** As `UiPanel.icon`. */
    icon: string;
}

/** What a plugin's own settings are drawn with, under its row of Settings, Integrations. */
export interface UiSettingsProps {
    /** The plugin's own keys of `integrations.<id>`; the base's switch is not among them. */
    block: PluginBlock;
    /** Stores the plugin's own keys. The base keeps the switch as it is. */
    save: (next: PluginBlock) => void;
}

/** What a plugin's section of a project's page is drawn with. */
export interface UiProjectSectionProps {
    /** The project's name, as `:name` of the plugin's project routes. */
    name: string;
    /** What the project's page shows of the spec; `summary.plugins.<id>` is the plugin's. */
    summary: ProjectSummary;
    /** The jobs this window knows, by id, so a section can follow a fix it started. */
    jobs: Readonly<Record<string, Job>>;
    /**
     * The plugin's own approvals that wait for this project. The base draws each one on
     * the page; a section points at one with `reviewApproval`.
     */
    approvals?: readonly ApprovalView[];
}

/** What a plugin's section of the Services panel is drawn with. */
export interface UiServicesSectionProps {
    /** The open session's view; `view.summary.session.project` is its project, if it has one. */
    view: SessionView;
    /** The jobs this window knows, by id, so a section can follow a job it started. */
    jobs: Readonly<Record<string, Job>>;
}

/** What a plugin adds to the UI. It states the points it uses; the base skips the others. */
export interface UiPlugin {
    /** The plugin's id, as its daemon half states it. */
    id: string;
    panels?: UiPanel[];
    /** Pages of the work area, listed at the drawer's foot. */
    mainTabs?: UiMainTab[];
    /** A section at the top of the PRs panel, about the open session. */
    PrsSection?: ComponentType<{ view: SessionView }>;
    /**
     * The badges of one row of the PR table: `line` among the row's quiet facts, `after`
     * at their end. `pr` is null for a change without a pull request.
     */
    prChips?(view: SessionView, change: ChangeView, pr: ChangePr | null): {
        line: UiChip[];
        after: UiChip[];
    };
    /** The badges of a group's headline. */
    groupChips?(view: SessionView, group: string): UiChip[];
    /** More words the sessions search finds the session by. */
    searchTerms?(view: SessionView): string[];
    /** The plugin's own settings, drawn under its row in Settings while it is on. */
    SettingsSection?: ComponentType<UiSettingsProps>;
    /** Chips on a project's card. */
    projectChips?(project: ProjectView): string[];
    /** Lines of the Integrations list on a project's page. */
    projectFacts?(summary: ProjectSummary): { label: string; text: string }[];
    /**
     * A section of a project's page, after `This machine`. The plugin draws its own
     * heading (`ui-label`) inside a `hub-section`; a section with nothing to say draws none.
     */
    ProjectSection?: ComponentType<UiProjectSectionProps>;
    /**
     * A section of a session's Services panel, under the base's own services; a session
     * without a stack has it too. The panel stays mounted while it is hidden, so a section
     * that reads on a timer looks whether it is in sight. One with nothing to say draws none.
     */
    ServicesSection?: ComponentType<UiServicesSectionProps>;
}

let registered: readonly UiPlugin[] = [];
/** The ids of the registered plugins whose manifest says `default_enabled`. */
let onByDefault: readonly string[] = [];

/**
 * Called once before the first render, and by a test that needs a plugin. `defaultOn` names
 * the plugins that are on while the settings do not say.
 */
export function setUiPlugins(
    plugins: readonly UiPlugin[],
    defaultOn: readonly string[] = [],
): void {
    registered = plugins;
    onByDefault = defaultOn;
}

export function uiPlugins(): readonly UiPlugin[] {
    return registered;
}

/** Every panel the plugins of this build add, in plugin order, on or off. */
export function pluginPanels(): UiPanel[] {
    return registered.flatMap((plugin) => plugin.panels ?? []);
}

/**
 * The plugin's switch: `integrations.<id>.enabled`, else its manifest's default, which also
 * holds before the settings load.
 */
export function pluginOn(plugin: UiPlugin, settings: Settings | null): boolean {
    return plugin_enabled(settings?.integrations?.[plugin.id], onByDefault.includes(plugin.id));
}

/** The plugins the settings leave on: the ones whose slots the base draws. */
export function pluginsOn(settings: Settings | null): UiPlugin[] {
    return registered.filter((plugin) => pluginOn(plugin, settings));
}

/**
 * The pages of the plugins that are on, in plugin order. A page that takes an
 * address of the base is left out: the base's page would answer its link.
 */
export function mainTabsOn(settings: Settings | null): UiMainTab[] {
    return pluginsOn(settings)
        .flatMap((plugin) => plugin.mainTabs ?? [])
        .filter((tab) => !RESERVED_TABS.includes(tab.id));
}

/** The ids of the panels whose plugin is switched off: the dock and each `+` omit them. */
export function panelsOff(settings: Settings | null): string[] {
    return registered
        .filter((plugin) => !pluginOn(plugin, settings))
        .flatMap((plugin) => (plugin.panels ?? []).map((panel) => panel.id));
}

/** The settings with the plugin's switch set, and every other key as it was. */
export function withPluginSwitch(settings: Settings, id: string, enabled: boolean): Settings {
    const block = { ...settings.integrations?.[id], [PLUGIN_SWITCH_KEY]: enabled };
    return { ...settings, integrations: { ...settings.integrations, [id]: block } };
}

/** The plugin's own keys of its block: the block without the base's switch. */
export function pluginOwnBlock(settings: Settings, id: string): PluginBlock {
    const own = { ...settings.integrations?.[id] };
    delete own[PLUGIN_SWITCH_KEY];
    return own;
}

/** The settings with the plugin's own keys replaced, and its switch as it was. */
export function withPluginBlock(settings: Settings, id: string, own: PluginBlock): Settings {
    const enabled = settings.integrations?.[id]?.[PLUGIN_SWITCH_KEY];
    const block = enabled === undefined ? own : { ...own, [PLUGIN_SWITCH_KEY]: enabled };
    return { ...settings, integrations: { ...settings.integrations, [id]: block } };
}

/**
 * A session's search words from the plugins. The daemon sends no slice of a plugin that is
 * off, so such a plugin has nothing to answer from.
 */
export function pluginSearchTerms(view: SessionView): string[] {
    return registered.flatMap((plugin) => plugin.searchTerms?.(view) ?? []);
}

/** A project's chips from the plugins; as with the search, none from a plugin that is off. */
export function pluginProjectChips(project: ProjectView): string[] {
    return registered.flatMap((plugin) => plugin.projectChips?.(project) ?? []);
}

/**
 * What a plugin's row of Settings says it adds to an agent, one fact per line: the names of
 * the variables of the last start (never a value), the size of the prompt lines, the check
 * of `bash` commands, and why the base took nothing of its last answer.
 */
export function agentsAdded(
    agents: IntegrationAgents | undefined,
): { label: string; text: string }[] {
    const facts: { label: string; text: string }[] = [];
    if (agents === undefined) {
        return facts;
    }
    if (agents.problem !== undefined) {
        facts.push({ label: "Not applied", text: agents.problem });
    }
    if (agents.env !== undefined) {
        const { set, unset, agent, session } = agents.env;
        const parts = [
            set.length === 0 ? "" : `sets ${set.join(", ")}`,
            unset.length === 0 ? "" : `removes ${unset.join(", ")}`,
        ].filter((part) => part !== "");
        const text = parts.length === 0 ? "changes none" : parts.join("; ");
        facts.push({ label: "Agent variables", text: `${text} (${agent} of ${session})` });
    }
    if (agents.prompt !== undefined) {
        const { lines, chars, session } = agents.prompt;
        const noun = lines.length === 1 ? "line" : "lines";
        const text = `${lines.length} ${noun}, ${chars} characters (${session})`;
        facts.push({ label: "Agent prompt", text });
    }
    if (agents.tools !== undefined) {
        const { names, chars } = agents.tools;
        const noun = names.length === 1 ? "tool" : "tools";
        const text = `${names.length} ${noun} (${names.join(", ")}), ${chars} characters`;
        facts.push({ label: "Agent tools", text });
    }
    if (agents.bash_guard === true) {
        facts.push({ label: "Agent shell", text: "checks a command before it runs" });
    }
    return facts;
}
