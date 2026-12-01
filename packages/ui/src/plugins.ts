// The UI's side of the plugin seam (docs/PLUGINS.md, "The UI seam"). A plugin is a package
// under `plugins/<id>/` whose `ui/index.ts` exports one `UiPlugin`; `plugin-loader.ts` finds
// them at build time and `main.tsx` registers them here before the first render. The base
// draws each slot below and knows nothing of its content. Without a plugin every slot is
// empty. This file names no plugin and imports no React at run time.
import type { ComponentType } from "react";

import type {
    ChangePr, ChangeView, ProjectSummary, ProjectView, SessionView, Settings,
} from "@spinner/protocol";

/** What a plugin's dock panel is drawn with. */
export interface UiPanelProps {
    sessions: readonly [string, SessionView][];
    selected: string | undefined;
    onSelect: (dir: string) => void;
    /** The plugin is switched off in Settings. */
    off: boolean;
}

/**
 * A dock panel a plugin adds. It is a view of the app, not of one session: the Layout menu
 * and the rail list it after Sessions, and it opens in the side column.
 */
export interface UiPanel {
    id: string;
    /** The tab's label. */
    label: string;
    /** The rail icon's name, as `Show <railLabel>`. */
    railLabel: string;
    /** The rail icon: the `d` of one path on a 16-unit grid, stroked like the base's. */
    icon: string;
    Panel: ComponentType<UiPanelProps>;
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

export interface UiPlugin {
    id: string;
    /** True when the settings leave the plugin on. */
    enabled(settings: Settings): boolean;
    panels: UiPanel[];
    /** A section at the top of the PRs panel, about the open session. */
    PrsSection: ComponentType<{ view: SessionView; off: boolean }>;
    /**
     * The badges of one row of the PR table: `line` among the row's quiet facts, `after`
     * at their end. `pr` is null for a change without a pull request.
     */
    prChips(view: SessionView, change: ChangeView, pr: ChangePr | null): {
        line: UiChip[];
        after: UiChip[];
    };
    /** The badges of a group's headline. */
    groupChips(view: SessionView, group: string): UiChip[];
    /** More words the sessions search finds the session by. */
    searchTerms(view: SessionView): string[];
    /** The control of the plugin's row in Settings, Integrations. */
    SettingsControl: ComponentType<{ settings: Settings; save: (next: Settings) => void }>;
    /** Chips on a project's card. */
    projectChips(project: ProjectView): string[];
    /** Lines of the Integrations list on a project's page. */
    projectFacts(summary: ProjectSummary): { label: string; text: string }[];
}

let registered: readonly UiPlugin[] = [];

/** Called once before the first render, and by a test that needs a plugin. */
export function setUiPlugins(plugins: readonly UiPlugin[]): void {
    registered = plugins;
}

export function uiPlugins(): readonly UiPlugin[] {
    return registered;
}

/** Every panel the plugins of this build add, in plugin order. */
export function pluginPanels(): UiPanel[] {
    return registered.flatMap((plugin) => plugin.panels);
}

/** True when the settings are loaded and switch the plugin off. */
export function pluginOff(plugin: UiPlugin, settings: Settings | null): boolean {
    return settings !== null && !plugin.enabled(settings);
}

/** The ids of the panels whose plugin is switched off: the rail and the `+` leave them out. */
export function panelsOff(settings: Settings | null): string[] {
    return registered
        .filter((plugin) => pluginOff(plugin, settings))
        .flatMap((plugin) => plugin.panels.map((panel) => panel.id));
}

export function pluginSearchTerms(view: SessionView): string[] {
    return registered.flatMap((plugin) => plugin.searchTerms(view));
}

export function pluginProjectChips(project: ProjectView): string[] {
    return registered.flatMap((plugin) => plugin.projectChips(project));
}
