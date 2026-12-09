// One project's page: the spec the daemon already serves, read-only. A fact the detail
// route does not carry (the git remote, Show in Finder) is left out. `Export…` shows the
// project as one file to send; `This machine` is the check of what the machine lacks, which
// runs when he presses its button, because it runs the project's own commands. `Code` lists
// the main checkout of each repo with what is checked out there; a row opens that checkout
// in the Library's tree and reader (`ProjectCode.tsx`), as a page of the project.
import { useState, type ReactNode } from "react";

import {
    library_where,
    type ApprovalView,
    type Job,
    type LibraryPlace,
    type ProjectBlockProblem,
    type ProjectDetailResponse,
    type ProjectServiceSummary,
} from "@spinner/protocol";

import { ProjectApprovals } from "./Approval.tsx";
import { waitingFor } from "./approval.ts";
import { ProjectFacts, ProjectSections } from "./PluginSlots.tsx";
import { ProjectAccounts } from "./ProjectAccounts.tsx";
import { ProjectCheck } from "./ProjectCheck.tsx";
import { ProjectExport } from "./ProjectExport.tsx";
import { ProjectLibraryPublish } from "./ProjectLibraryPublish.tsx";
import { ProjectRename } from "./ProjectRename.tsx";
import { projectCodeRows } from "./project-code.ts";
import { projectLibraryBase, projectLibraryHref } from "./project-library.ts";
import { fetchLibrary, fetchProjectCode, fetchProjectDetail, useLoaded } from "./remote.ts";
import { sizeLabel } from "./session-files.ts";
import "./hub-pages.css";

export interface ProjectsProjectProps {
    name: string;
    /** Changes when the project list is read again, so a save elsewhere shows up. */
    revision: string;
    jobs: Readonly<Record<string, Job>>;
    /** The approvals this window knows, by id; the page shows the ones that wait for it. */
    approvals: Readonly<Record<string, ApprovalView>>;
    onBack: () => void;
    onSession: (dir: string) => void;
    /** Starts a session without a project whose first message is `text`. */
    onAsk: (text: string) => void;
    /** What a rename's blockers read of the window (`renameWatch`). */
    renameWatch: string;
    /** The project was renamed from this page: the page of the new name follows. */
    onRenamed: (to: string) => void;
}

export function ProjectsProject(props: ProjectsProjectProps) {
    const loaded = useLoaded(
        `${props.name}#${props.revision}`,
        (signal) => fetchProjectDetail(props.name, signal),
    );
    const detail = loaded.value;
    const [exporting, setExporting] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const waiting = waitingFor(props.approvals, props.name);
    const ofProject = Object.values(props.approvals)
        .filter((approval) => approval.project === props.name);
    return (
        <section className="hub-page" aria-label={props.name}>
            <header className="hub-project-head ui-pane-head">
                <button type="button" className="ui-btn" onClick={props.onBack}>
                    Projects
                </button>
                <h2>{props.name}</h2>
                {detail?.writable === true && (
                    <button
                        type="button"
                        className="hub-rename"
                        aria-haspopup="dialog"
                        onClick={() => setRenaming(true)}
                    >
                        rename
                    </button>
                )}
                <button
                    type="button"
                    className="hub-export ui-btn"
                    aria-expanded={exporting}
                    onClick={() => setExporting((old) => !old)}
                >
                    Export…
                </button>
            </header>
            {renaming && (
                <ProjectRename
                    name={props.name}
                    watch={props.renameWatch}
                    onClose={() => setRenaming(false)}
                    onRenamed={props.onRenamed}
                />
            )}
            <div className="hub-project-body">
                {exporting && (
                    <ProjectExport name={props.name} onClose={() => setExporting(false)} />
                )}
                {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
                <ProjectApprovals approvals={waiting} all={ofProject} />
                {detail !== undefined && (
                    <BlockProblems problems={detail.project.block_problems ?? []} />
                )}
                {detail === undefined && loaded.error === null && (
                    <p className="muted">Loading {props.name}…</p>
                )}
                {detail !== undefined && (
                    <ProjectBody
                        detail={detail}
                        onSession={props.onSession}
                        code={<ProjectCodeSection name={props.name} revision={props.revision} />}
                        library={detail.summary.library === undefined ? null : (
                            <ProjectLibrarySection
                                name={props.name}
                                place={detail.summary.library}
                                repos={detail.project.repos}
                                revision={props.revision}
                            />
                        )}
                    >
                        <ProjectAccounts name={props.name} />
                        <section className="hub-section">
                            <h3 className="ui-label">This machine</h3>
                            <ProjectCheck
                                name={props.name}
                                path={detail.project.path}
                                jobs={props.jobs}
                                auto={false}
                                onAsk={props.onAsk}
                            />
                        </section>
                        <ProjectSections
                            name={props.name}
                            summary={detail.summary}
                            jobs={props.jobs}
                            approvals={waiting}
                        />
                    </ProjectBody>
                )}
            </div>
        </section>
    );
}

/**
 * What the plugins found wrong with their blocks of the project's file, as warnings at
 * the top of the page: the project loaded, and each plugin refuses its own work until its
 * block is right.
 */
function BlockProblems({ problems }: { problems: readonly ProjectBlockProblem[] }) {
    if (problems.length === 0) {
        return null;
    }
    return (
        <section className="ui-notice ui-notice-warn hub-block-problems" aria-label="Problems">
            <p>
                The project file loaded with {problems.length === 1 ? "a problem" : "problems"}
                {" "}in a plugin's block. The plugin does nothing that needs the block until
                it is corrected.
            </p>
            <ul>
                {problems.map((problem) => (
                    <li key={`${problem.plugin} ${problem.message}`}>
                        <code>{problem.plugin}</code>: {problem.message}
                    </li>
                ))}
            </ul>
        </section>
    );
}

/**
 * `Code`: the main checkout of each repo, as it is on this machine now. The address of a
 * row is a place of the window, so Back returns from the checkout to this page.
 */
function ProjectCodeSection({ name, revision }: { name: string; revision: string }) {
    const loaded = useLoaded(`${name}#code#${revision}`, (signal) =>
        fetchProjectCode(name, signal));
    const rows = projectCodeRows(name, loaded.value?.repos ?? []);
    if (loaded.error === null && rows.length === 0) {
        return null;
    }
    return (
        <section className="hub-section">
            <h3 className="ui-label">Code</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            <table className="hub-table ui-table hub-code">
                <thead>
                    <tr><th>Repo</th><th>Main checkout</th><th>Checked out</th></tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.key}>
                            <td>
                                {row.href === null ? row.key : <a href={row.href}>{row.key}</a>}
                            </td>
                            <td className="hub-path">{row.path}</td>
                            <td className={row.href === null ? "muted" : undefined}>
                                {row.checkout}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

/**
 * `Library`: one line saying where the project library is (`docs/ of web` or `private, in
 * Spinner's home`) and its documents from the main checkout (or private folder), each
 * linking to the rendered reader.
 */
function ProjectLibrarySection({ name, place, repos, revision }: {
    name: string;
    place: LibraryPlace;
    repos: readonly string[];
    revision: string;
}) {
    const base = projectLibraryBase(name);
    const loaded = useLoaded(`${name}#library#${revision}`, (signal) => fetchLibrary(base, signal));
    const files = (loaded.value?.entries ?? []).filter((entry) => entry.kind === "file");
    const [publishing, setPublishing] = useState(false);
    const canPublish = place.repo === null && repos.length > 0;
    return (
        <section className="hub-section" aria-label="Library">
            <div className="hub-library-head">
                <h3 className="ui-label">Library</h3>
                {canPublish && (
                    <button
                        type="button"
                        className="ui-btn hub-library-publish"
                        aria-haspopup="dialog"
                        onClick={() => setPublishing(true)}
                    >
                        Publish to repo
                    </button>
                )}
            </div>
            {publishing && canPublish && (
                <ProjectLibraryPublish
                    project={name}
                    repos={repos}
                    onClose={() => setPublishing(false)}
                />
            )}
            <p className="hub-library-where">{library_where(place)}</p>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {loaded.error === null && loaded.value !== undefined && files.length === 0 && (
                <p className="muted">No documents yet.</p>
            )}
            {files.length > 0 && (
                <table className="hub-table ui-table hub-code">
                    <thead>
                        <tr><th>Document</th><th>Size</th></tr>
                    </thead>
                    <tbody>
                        {files.map((entry) => (
                            <tr key={entry.path}>
                                <td>
                                    <a href={projectLibraryHref(name, entry.path)}>
                                        {entry.path}
                                    </a>
                                </td>
                                <td className="muted">{sizeLabel(entry.bytes)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}

function ProjectBody({ detail, onSession, code, library, children }: {
    detail: ProjectDetailResponse;
    onSession: (dir: string) => void;
    /** The `Code` section, after the repos it reads. */
    code: ReactNode;
    /** The `Library` section, when the project has a library. */
    library: ReactNode;
    /** The accounts and the check of the machine, after the stack they are about. */
    children: ReactNode;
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
            {code}
            {library}
            <section className="hub-section">
                <h3 className="ui-label">Stack</h3>
                {summary.services.length === 0 && (
                    <p className="muted">No services. Sessions still get the repos.</p>
                )}
                {summary.services.length > 0 && <ServiceTable services={summary.services} />}
            </section>
            {children}
            <section className="hub-section">
                <h3 className="ui-label">Integrations</h3>
                <dl className="hub-facts">
                    <ProjectFacts summary={summary} />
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
