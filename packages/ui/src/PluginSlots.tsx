// The slots the base draws a plugin's content in (`plugins.ts`, docs/PLUGINS.md). Each one
// asks every plugin of the build and draws what it answers; without a plugin it draws
// nothing, so no gap and no heading is left. The settings reach a slot through a context,
// so the panes between `App` and a slot carry nothing for the plugins.
import { createContext, useContext } from "react";

import type { ProjectSummary, SessionView, Settings } from "@spinner/protocol";

import { Icon } from "./PaneHead.tsx";
import { pluginOff, uiPlugins, type UiChip } from "./plugins.ts";

/** The settings as the app holds them; null before they load. */
export const PluginSettings = createContext<Settings | null>(null);

/** The plugins' sections at the top of the PRs panel. */
export function PrsSections({ view }: { view: SessionView }) {
    const settings = useContext(PluginSettings);
    return uiPlugins().map((plugin) => (
        <plugin.PrsSection key={plugin.id} view={view} off={pluginOff(plugin, settings)} />
    ));
}

/** A plugin's badges on a pull-request row or a group headline. A click follows the link. */
export function Chips({ chips }: { chips: readonly UiChip[] }) {
    return chips.map((chip) => (
        <a
            key={chip.key}
            className="ui-badge pr-chip"
            href={chip.href}
            target="_blank"
            rel="noreferrer"
            title={chip.title}
            onClick={(event) => event.stopPropagation()}
        >
            <Icon name={{ path: chip.icon }} /> {chip.text}
        </a>
    ));
}

/** The plugins' lines of the Integrations list on a project's page. */
export function ProjectFacts({ summary }: { summary: ProjectSummary }) {
    return uiPlugins().flatMap((plugin) => plugin.projectFacts(summary)).map((fact) => (
        <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.text}</dd>
        </div>
    ));
}
