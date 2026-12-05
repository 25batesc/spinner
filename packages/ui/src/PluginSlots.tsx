// The slots the base draws a plugin's content in (`plugins.ts`, docs/PLUGINS.md). Each one
// asks every plugin that is switched on and draws what it answers; without one it draws
// nothing, so no gap and no heading is left. The settings reach a slot through a context,
// so the panes between `App` and a slot carry nothing for the plugins.
import { Fragment, createContext, useContext, useEffect, useRef } from "react";

import type {
    ApprovalView, Job, ProjectSummary, SessionView, Settings,
} from "@spinner/protocol";

import { isOpen } from "./dock.ts";
import { JobNotice } from "./JobNotice.tsx";
import { Icon } from "./PaneHead.tsx";
import { pluginsOn, type UiChip, type UiPlugin } from "./plugins.ts";
import type { DockApi } from "./useDock.ts";

/** The settings as the app holds them; null before they load. */
export const PluginSettings = createContext<Settings | null>(null);

/** The plugins that are switched on, as the settings say now. */
export function usePluginsOn(): UiPlugin[] {
    return pluginsOn(useContext(PluginSettings));
}

/**
 * A plugin that is switched off has no panel in the dock. One that is open closes, and
 * opens again in its place when the switch goes on in this window. `off` is the panels of
 * the plugins that are off; nothing moves before the settings are `loaded`.
 */
export function usePanelSwitch(dock: DockApi, off: readonly string[], loaded: boolean): void {
    const closed = useRef<string[]>([]);
    const { tree, open, close } = dock;
    const offKey = off.join(" ");
    useEffect(() => {
        if (!loaded) {
            return;
        }
        const back = closed.current.filter((panel) => !off.includes(panel));
        closed.current = closed.current.filter((panel) => off.includes(panel));
        back.forEach(open);
        for (const panel of off) {
            if (isOpen(tree, panel)) {
                close(panel);
                // Once: an effect can run twice over the same tree.
                if (!closed.current.includes(panel)) {
                    closed.current.push(panel);
                }
            }
        }
        // `offKey` stands for `off`, which is a new array at each render.
    }, [loaded, offKey, tree, open, close]);
}

/** The plugins' sections at the top of the PRs panel. */
export function PrsSections({ view }: { view: SessionView }) {
    return usePluginsOn().map(({ id, PrsSection }) => (
        PrsSection === undefined ? null : <PrsSection key={id} view={view} />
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
    const facts = usePluginsOn().flatMap((plugin) => plugin.projectFacts?.(summary) ?? []);
    return facts.map((fact) => (
        <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.text}</dd>
        </div>
    ));
}

/**
 * The plugins' sections of a project's page. Above a plugin's section the base draws the
 * jobs of that plugin that run for the project, by the title the plugin gave each.
 */
export function ProjectSections({ name, summary, jobs, approvals }: {
    name: string;
    summary: ProjectSummary;
    jobs: Readonly<Record<string, Job>>;
    /** The approvals that wait for the project; each section gets its plugin's. */
    approvals: readonly ApprovalView[];
}) {
    return usePluginsOn().map(({ id, ProjectSection }) => {
        if (ProjectSection === undefined) {
            return null;
        }
        const running = Object.values(jobs).filter((job) =>
            job.state === "running" && job.plugin?.id === id && job.plugin.project === name);
        const own = approvals.filter((approval) => approval.plugin === id);
        return (
            <Fragment key={id}>
                {running.length > 0 && (
                    <div className="hub-plugin-jobs">
                        {running.map((job) => (
                            <JobNotice
                                key={job.id} job={job} error={null}
                                onDismiss={() => undefined}
                            />
                        ))}
                    </div>
                )}
                <ProjectSection name={name} summary={summary} jobs={jobs} approvals={own} />
            </Fragment>
        );
    });
}
