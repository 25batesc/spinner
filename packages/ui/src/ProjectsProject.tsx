// One project's page: the spec the daemon already serves, read-only. A fact the detail
// route does not carry (the git remote, Show in Finder) is left out.
import type { ProjectDetailResponse, ProjectServiceSummary } from "@spinner/protocol";

import { useLoaded } from "./remote.ts";
import { fetchProjectDetail } from "./remote.ts";
import "./hub-pages.css";

export interface ProjectsProjectProps {
    name: string;
    /** Changes when the project list is read again, so a save elsewhere shows up. */
    revision: string;
    onBack: () => void;
    onSession: (dir: string) => void;
}

export function ProjectsProject(props: ProjectsProjectProps) {
    const loaded = useLoaded(
        `${props.name}#${props.revision}`,
        (signal) => fetchProjectDetail(props.name, signal),
    );
    const detail = loaded.value;
    return (
        <section className="hub-page" aria-label={props.name}>
            <header className="hub-project-head ui-pane-head">
                <button type="button" className="ui-btn" onClick={props.onBack}>
                    Projects
                </button>
                <h2>{props.name}</h2>
            </header>
            <div className="hub-project-body">
                {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
                {detail === undefined && loaded.error === null && (
                    <p className="muted">Loading {props.name}…</p>
                )}
                {detail !== undefined && (
                    <ProjectBody detail={detail} onSession={props.onSession} />
                )}
            </div>
        </section>
    );
}

function ProjectBody({ detail, onSession }: {
    detail: ProjectDetailResponse;
    onSession: (dir: string) => void;
}) {
    const { summary } = detail;
    return (
        <>
            <section className="hub-section">
                <h3 className="ui-label">Repos</h3>
                {summary.repos.length === 0 && <p className="muted">No repos in the spec.</p>}
                <table className="hub-table ui-table">
                    <thead>
                        <tr><th>Name</th><th>Path</th><th>Default branch</th></tr>
                    </thead>
                    <tbody>
                        {summary.repos.map((repo) => (
                            <tr key={repo.key}>
                                <td>{repo.key}</td>
                                <td className="hub-path">{repo.path}</td>
                                <td>{repo.base}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>
            <section className="hub-section">
                <h3 className="ui-label">Stack</h3>
                {summary.services.length === 0 && (
                    <p className="muted">No services. Sessions still get the repos.</p>
                )}
                {summary.services.length > 0 && <ServiceTable services={summary.services} />}
            </section>
            <section className="hub-section">
                <h3 className="ui-label">Integrations</h3>
                <dl className="hub-facts">
                    <div>
                        <dt>Linear</dt>
                        <dd>
                            {summary.linear === undefined || summary.linear === null
                                ? "No linear block"
                                : `team ${summary.linear.team}${labelText(summary.linear.labels)}`}
                        </dd>
                    </div>
                    <div>
                        <dt>Slack</dt>
                        <dd>{summary.pipeline.slack_channel ?? "No channel"}</dd>
                    </div>
                </dl>
            </section>
            <section className="hub-section">
                <h3 className="ui-label">Sessions</h3>
                {detail.sessions.length === 0 && (
                    <p className="muted">No live session uses this project.</p>
                )}
                <ul className="hub-sessions">
                    {detail.sessions.map((session) => (
                        <li key={session.dir}>
                            <button type="button" onClick={() => onSession(session.dir)}>
                                <span>{session.title}</span>
                                <span className="muted">{session.id} · {session.stack}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </section>
            <section className="hub-section">
                <h3 className="ui-label">spinner.yaml</h3>
                <details>
                    <summary>Show the file</summary>
                    <pre className="hub-spec">{detail.spec}</pre>
                </details>
            </section>
        </>
    );
}

function labelText(labels: Record<string, string>): string {
    const pairs = Object.entries(labels);
    if (pairs.length === 0) {
        return "";
    }
    return `, labels ${pairs.map(([key, name]) => `${key}: ${name}`).join(", ")}`;
}

function ServiceTable({ services }: { services: readonly ProjectServiceSummary[] }) {
    return (
        <table className="hub-table ui-table">
            <thead>
                <tr>
                    <th>Name</th><th>Command or image</th><th>Port</th>
                    <th>Preview</th><th>Depends on</th>
                </tr>
            </thead>
            <tbody>
                {services.map((service) => (
                    <tr key={service.name}>
                        <td>{service.name}</td>
                        <td>{service.command ?? service.image ?? "—"}</td>
                        <td>{service.port ?? "—"}</td>
                        <td>{service.host === null ? "no" : "yes"}</td>
                        <td>
                            {service.depends_on.length === 0
                                ? "—"
                                : service.depends_on.join(", ")}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}
