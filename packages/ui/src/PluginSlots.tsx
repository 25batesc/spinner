// The slots the base draws a plugin's content in (`plugins.ts`, docs/PLUGINS.md). Each one
// asks every plugin that is switched on and draws what it answers; without one it draws
// nothing, so no gap and no heading is left. The settings reach a slot through a context,
// so the panes between `App` and a slot carry nothing for the plugins.
import { Fragment, createContext, useContext } from "react";

import type {
    ApprovalView, Job, ProjectSummary, SessionView, Settings,
} from "@spinner/protocol";

import { JobNotice } from "./JobNotice.tsx";
import { Icon } from "./PaneHead.tsx";
import { pluginsOn, type UiChip, type UiPlugin } from "./plugins.ts";

/** The settings as the app holds them; null before they load. */
export const PluginSettings = createContext<Settings | null>(null);

/** The plugins that are switched on, as the settings say now. */
export function usePluginsOn(): UiPlugin[] {
    return pluginsOn(useContext(PluginSettings));
}

/** The plugins' sections at the top of the PRs panel. */
export function PrsSections({ view }: { view: SessionView }) {
    return usePluginsOn().map(({ id, PrsSection }) => (
        PrsSection === undefined ? null : <PrsSection key={id} view={view} />
    ));
}

/** The plugins' sections of a session's Services panel, under the base's own services. */
export function ServicesSections({ view, jobs }: {
    view: SessionView;
    jobs: Readonly<Record<string, Job>>;
}) {
    return usePluginsOn().map(({ id, ServicesSection }) => (
        ServicesSection === undefined ? null : <ServicesSection key={id} view={view} jobs={jobs} />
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
 * jobs of that plugin that run for the project, by the title the plugin gave each. The
 * problems of a plugin's block stand once, at the top of the page (`ProjectsProject`): the
 * page says nothing twice.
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
        // A job that the plugin's section draws itself gets no strip: nothing stands twice.
        const running = Object.values(jobs).filter((job) =>
            job.state === "running" && job.plugin?.id === id && job.plugin.project === name &&
            job.plugin.in_section !== true);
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
