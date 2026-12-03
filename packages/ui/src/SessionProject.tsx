// The project of the session in the title bar, before the session's name (the operator,
// 2026-12-03: "it will say at the top what project and session we are in"): the project's
// name as a dim link to its page, then a quiet separator. A session without a project
// draws nothing, so its bar is the session's name alone. What it says is `barProject`
// (`session-groups.ts`).
import type { SessionView } from "@spinner/protocol";

import { barProject } from "./session-groups.ts";

import "./session-project.css";

export interface SessionProjectProps {
    view: SessionView | undefined;
    /** The names of the machine's projects; undefined until the daemon answered. */
    projects: readonly string[] | undefined;
}

export function SessionProject(props: SessionProjectProps) {
    const project = barProject(props.view, props.projects);
    if (project === null) {
        return null;
    }
    return (
        <>
            {project.href === null ? (
                <span
                    className="context-project"
                    title={`${project.name}: this project is no longer on this machine`}
                >
                    {project.name}
                </span>
            ) : (
                <a className="context-project" href={project.href} title={project.name}>
                    {project.name}
                </a>
            )}
            <span className="context-sep" aria-hidden="true">›</span>
        </>
    );
}
