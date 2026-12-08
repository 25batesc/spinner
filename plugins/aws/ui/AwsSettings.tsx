// The plugin's part of Settings, under its row: each bound project with its profile, its
// account and who the profile is in the section's own words, and what Spinner keeps. The
// row itself, with the switch and the line that says whether the CLI was found, is the
// base's. Nothing here is a setting to change: a project is bound on its own page.
import { useEffect, useState } from "react";

import { fetchProjects } from "@spinner/ui/plugin-kit";

import "./aws.css";
import { NO_CREDENTIAL_SENTENCE, boundProjects, type BoundProject } from "./aws.ts";

export function AwsSettings() {
    const [bound, setBound] = useState<BoundProject[] | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        fetchProjects(abort.signal).then(
            (projects) => setBound(boundProjects(projects)),
            // The row above still says how many projects are bound.
            () => undefined,
        );
        return () => abort.abort();
    }, []);
    return (
        <div className="aws-bound" aria-label="AWS bindings">
            {bound !== null && bound.length === 0 && (
                <p>No project is bound. Bind one under AWS on the project's page.</p>
            )}
            {bound !== null && bound.length > 0 && (
                <ul>
                    {bound.map((project) => (
                        <li key={project.name}>
                            <strong>{project.name}</strong>: profile{" "}
                            <span className="aws-mono">{project.profile}</span>, account{" "}
                            <span className="aws-mono">{project.account}</span>,{" "}
                            {project.identity}
                            {project.agents !== null && (
                                <>
                                    ; agents read with{" "}
                                    <span className="aws-mono">{project.agents.profile}</span>,{" "}
                                    {project.agents.identity}
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <p>{NO_CREDENTIAL_SENTENCE}</p>
        </div>
    );
}
