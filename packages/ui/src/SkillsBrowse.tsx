// The Browse half of the Skills page: the sources (repositories he lists), one source's
// skills against the machine's, the review of one skill before an add, and pi's packages.
// A source is read by a job of the daemon (a shallow clone); the page shows its steps. A
// skill from a source is instructions and scripts for an agent, so nothing is added before
// he saw its SKILL.md and every file, and pressed the button that says so.
import { useCallback, useEffect, useState } from "react";

import type {
    Job, PiPackage, PiPackagesResponse, SkillReviewResponse, SkillSource, SkillsResponse,
    SourceSkillsResponse,
} from "@spinner/protocol";

import { PI_PACKAGE_GALLERY_URL } from "@spinner/protocol";

import { Icon } from "./PaneHead.tsx";
import { daemonSentence } from "./session-cards.ts";
import {
    addSkill, addSource, deleteSource, fetchPackages, fetchReview, fetchSources,
    fetchSourceSkills, installPackage, refreshSource, removePackage,
} from "./skills-client.ts";
import {
    cacheLine, carriesLine, characters, filesLine, firstLine, statusWords,
} from "./skills.ts";
import { SkillFiles } from "./SkillsPage.tsx";
import { StateMark } from "./StateMark.tsx";

export interface SkillsBrowseProps {
    jobs: Readonly<Record<string, Job>>;
    /** After an add: the list as it is now, and the skill's name. */
    onInstalled: (list: SkillsResponse, name: string) => void;
}

/** The job the page started last, and what it was for. */
interface Started {
    id: string;
    title: string;
}

export function SkillsBrowse({ jobs, onInstalled }: SkillsBrowseProps) {
    const [sources, setSources] = useState<SkillSource[] | null>(null);
    const [packages, setPackages] = useState<PiPackagesResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [listing, setListing] = useState<SourceSkillsResponse | null>(null);
    const [reviewing, setReviewing] = useState<string | null>(null);
    const [started, setStarted] = useState<Started | null>(null);

    const job = started === null ? undefined : jobs[started.id];
    const jobState = job?.state;
    const fail = (failure: unknown) => setError(daemonSentence(failure));
    const reload = useCallback(() => {
        fetchSources().then((answer) => setSources(answer.sources), fail);
        fetchPackages().then(setPackages, fail);
    }, []);
    useEffect(reload, [reload, jobState]);

    const openSource = sources?.find((source) => source.id === open) ?? null;
    const cached = openSource?.cache?.commit;
    useEffect(() => {
        setListing(null);
        if (open === null || cached === undefined) {
            return;
        }
        const abort = new AbortController();
        fetchSourceSkills(open, abort.signal).then(setListing, (failure: unknown) => {
            if (!abort.signal.aborted) {
                fail(failure);
            }
        });
        return () => abort.abort();
    }, [open, cached]);

    const run = (title: string, start: () => Promise<Job>) => {
        setError(null);
        start().then((accepted) => setStarted({ id: accepted.id, title }), fail);
    };
    const refresh = (source: SkillSource) =>
        run(`Reading ${source.label}`, () => refreshSource(source.id));
    const show = (source: SkillSource) => {
        setOpen(source.id);
        setReviewing(null);
        if (source.cache === null) {
            refresh(source);
        }
    };

    if (openSource !== null && reviewing !== null) {
        return (
            <div className="sk-browse">
                <SkillReview
                    source={openSource}
                    path={reviewing}
                    onBack={() => setReviewing(null)}
                    onAdded={(list, name) => {
                        setReviewing(null);
                        setListing(null);
                        fetchSourceSkills(openSource.id).then(setListing, fail);
                        onInstalled(list, name);
                    }}
                />
            </div>
        );
    }
    return (
        <div className="sk-browse">
            <div className="ps">
                {error !== null && <p className="ps-fail" role="alert">{error}</p>}
                {started !== null && <JobSteps title={started.title} job={job} />}
                {openSource === null ? (
                    <>
                        <SourceList
                            sources={sources}
                            busy={jobState === "running"}
                            onOpen={show}
                            onRefresh={refresh}
                            onRemove={(source) => {
                                deleteSource(source.id).then(
                                    (answer) => setSources(answer.sources), fail,
                                );
                            }}
                            onAdd={(url) => addSource(url).then(
                                (answer) => {
                                    setSources(answer.sources);
                                    setError(null);
                                    return true;
                                },
                                (failure: unknown) => {
                                    fail(failure);
                                    return false;
                                },
                            )}
                        />
                        <Packages
                            packages={packages}
                            busy={jobState === "running"}
                            onInstall={(source) =>
                                run(`Installing ${source}`, () => installPackage(source))}
                            onRemove={(source) =>
                                run(`Removing ${source}`, () => removePackage(source))}
                        />
                    </>
                ) : (
                    <SourceSkills
                        source={openSource}
                        listing={listing}
                        busy={jobState === "running"}
                        onBack={() => setOpen(null)}
                        onRefresh={() => refresh(openSource)}
                        onReview={setReviewing}
                    />
                )}
            </div>
        </div>
    );
}

/** The steps of the job as they come; the last one runs, failed or is done. */
function JobSteps({ title, job }: { title: string; job: Job | undefined }) {
    const lines = job?.log ?? [];
    const last = job === undefined || job.state === "running"
        ? "running"
        : job.state === "failed" ? "failed" : "done";
    return (
        <section className="ps-step" aria-label={title}>
            <h3 className="ui-label">{title}</h3>
            <ol className="ps-log" aria-live="polite">
                {lines.length === 0 && <li className="muted">Starting…</li>}
                {lines.map((line, index) => {
                    const state = index === lines.length - 1 ? last : "done";
                    return (
                        <li key={`${index}:${line}`} data-state={state}>
                            <span className="ps-log-mark" aria-hidden="true">
                                {state === "done" && <Icon name="check" />}
                                {state === "running" && <StateMark state="working" />}
                                {state === "failed" && <span className="ui-dot ui-dot-fail" />}
                            </span>
                            <span>{line}</span>
                        </li>
                    );
                })}
            </ol>
            {job?.state === "failed" && (
                <p className="ps-fail" role="alert">{job.error}</p>
            )}
        </section>
    );
}

function SourceList(props: {
    sources: SkillSource[] | null;
    busy: boolean;
    onOpen: (source: SkillSource) => void;
    onRefresh: (source: SkillSource) => void;
    onRemove: (source: SkillSource) => void;
    onAdd: (url: string) => Promise<boolean>;
}) {
    const [url, setUrl] = useState("");
    const { sources } = props;
    return (
        <section className="ps-step" aria-labelledby="sk-sources">
            <h3 id="sk-sources" className="ui-label">Sources</h3>
            <p className="muted">
                A source is a git repository with skills in it. The daemon reads one with a
                shallow clone when you open or refresh it; it sends nothing else anywhere.
            </p>
            {sources !== null && sources.length === 0 && (
                <p className="muted">The list is empty. Add a repository below.</p>
            )}
            {sources !== null && sources.length > 0 && (
                <ul className="ui-group">
                    {sources.map((source) => (
                        <li key={source.id} className="sk-source" data-source={source.label}>
                            <span className="sk-source-name">{source.label}</span>
                            <p className="sk-source-line">{cacheLine(source)}</p>
                            <span className="sk-source-actions">
                                <button
                                    type="button"
                                    className="ui-btn"
                                    disabled={props.busy}
                                    onClick={() => props.onOpen(source)}
                                >
                                    Open
                                </button>
                                <button
                                    type="button"
                                    className="ui-btn"
                                    disabled={props.busy}
                                    onClick={() => props.onRefresh(source)}
                                >
                                    Refresh
                                </button>
                                <button
                                    type="button"
                                    className="ui-btn"
                                    disabled={props.busy}
                                    onClick={() => props.onRemove(source)}
                                    aria-label={`Remove the source ${source.label}`}
                                >
                                    Remove
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <form
                className="sk-add"
                onSubmit={(event) => {
                    event.preventDefault();
                    void props.onAdd(url).then((added) => {
                        if (added) {
                            setUrl("");
                        }
                    });
                }}
            >
                <input
                    className="ui-input"
                    aria-label="A repository to add as a source"
                    placeholder="owner/repo, an https or ssh URL, or a path"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                />
                <button type="submit" className="ui-btn" disabled={url.trim() === ""}>
                    Add source
                </button>
            </form>
        </section>
    );
}

function SourceSkills(props: {
    source: SkillSource;
    listing: SourceSkillsResponse | null;
    busy: boolean;
    onBack: () => void;
    onRefresh: () => void;
    onReview: (path: string) => void;
}) {
    const { source, listing } = props;
    return (
        <section className="ps-step" aria-label={`Skills of ${source.label}`}>
            <div className="ps-actions">
                <button type="button" className="ui-btn" onClick={props.onBack}>Sources</button>
                <button
                    type="button"
                    className="ui-btn"
                    disabled={props.busy}
                    onClick={props.onRefresh}
                >
                    Refresh
                </button>
            </div>
            <p className="ps-name">{source.label}</p>
            <p className="muted">
                {source.url === source.label ? "" : `${source.url} · `}{cacheLine(source)}
            </p>
            {source.cache !== null && listing !== null && listing.skills.length === 0 && (
                <p className="muted">This repository has no directory with a SKILL.md.</p>
            )}
            {listing !== null && listing.skills.length > 0 && (
                <table className="ui-table sk-source-table">
                    <thead>
                        <tr><th>Skill</th><th>What it does</th><th>Here</th><th /></tr>
                    </thead>
                    <tbody>
                        {listing.skills.map((skill) => (
                            <tr
                                key={skill.path}
                                data-source-skill={skill.name}
                                data-status={skill.status}
                            >
                                <td>
                                    <span className="sk-row-name">{skill.name}</span>
                                    <span className="sk-path muted">{skill.path}</span>
                                </td>
                                <td>{skill.problem ?? firstLine(skill.description)}</td>
                                <td>
                                    <span className="sk-row-state">
                                        {skill.status === "different" && (
                                            <StateMark
                                                state="seen"
                                                title="The copy here is different"
                                            />
                                        )}
                                        {skill.status === "installed" && (
                                            <span className="ui-dot ui-dot-ok" aria-hidden="true" />
                                        )}
                                        {statusWords(skill.status)}
                                    </span>
                                </td>
                                <td>
                                    <button
                                        type="button"
                                        className="ui-btn"
                                        onClick={() => props.onReview(skill.path)}
                                    >
                                        Review
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {listing?.truncated === true && (
                <p className="sk-note">The repository has more skills than the page lists.</p>
            )}
        </section>
    );
}

function SkillReview(props: {
    source: SkillSource;
    path: string;
    onBack: () => void;
    onAdded: (list: SkillsResponse, name: string) => void;
}) {
    const { source, path } = props;
    const [review, setReview] = useState<SkillReviewResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const abort = new AbortController();
        fetchReview(source.id, path, abort.signal).then(setReview, (failure: unknown) => {
            if (!abort.signal.aborted) {
                setError(daemonSentence(failure));
            }
        });
        return () => abort.abort();
    }, [source.id, path]);
    const add = () => {
        if (review === null) {
            return;
        }
        setBusy(true);
        addSkill(source.id, path, review.commit).then(
            (answer) => props.onAdded(answer.skills, review.skill.name),
            (failure: unknown) => {
                setError(daemonSentence(failure));
                setBusy(false);
            },
        );
    };
    return (
        <div className="ps" data-review={review?.skill.name}>
            <section className="ps-step">
                <div className="ps-actions">
                    <button type="button" className="ui-btn" onClick={props.onBack}>
                        Back to the source
                    </button>
                </div>
                {review === null && error === null && <p className="muted">Reading the skill…</p>}
            </section>
            {review !== null && (
                <>
                    <section className="ps-step" aria-labelledby="sk-r-a">
                        <h3 id="sk-r-a" className="ui-label">The skill</h3>
                        <p className="ps-name">{review.skill.name}</p>
                        <p>{review.skill.description}</p>
                        <p className="muted">
                            From {source.label}, {path === "" ? "its root" : path}, commit{" "}
                            {review.commit.slice(0, 7)}. It adds {characters(review.skill.cost)} to
                            every prompt. It goes to {review.target}.
                        </p>
                    </section>
                    <section className="ps-step" aria-labelledby="sk-r-b">
                        <h3 id="sk-r-b" className="ui-label">Its files</h3>
                        <p className="muted">
                            {filesLine(review.content.files, review.content.bytes)}. An agent that
                            loads this skill can run its scripts with your rights.
                        </p>
                        <SkillFiles
                            files={review.content.files}
                            truncated={review.content.files_truncated}
                        />
                    </section>
                    <section className="ps-step" aria-labelledby="sk-r-c">
                        <h3 id="sk-r-c" className="ui-label">SKILL.md, as the agent reads it</h3>
                        <pre className="ps-mono sk-review-text" tabIndex={0}>{review.text}</pre>
                        {review.text_truncated && (
                            <p className="sk-note">The file is longer than the page reads.</p>
                        )}
                    </section>
                    <section className="ps-step" aria-labelledby="sk-r-d">
                        <h3 id="sk-r-d" className="ui-label">Add</h3>
                        {review.blockers.map((blocker) => (
                            <p key={blocker} className="ps-fail" role="alert">{blocker}</p>
                        ))}
                        {review.blockers.length === 0 && (
                            <>
                                <p className="muted">
                                    The add copies these files and runs none of them. The page
                                    shows the scripts' names and sizes, not what they do: open
                                    them before you trust the skill.
                                </p>
                                <div className="ps-actions">
                                    <button
                                        type="button"
                                        className="ui-btn ui-btn-primary"
                                        disabled={busy}
                                        onClick={add}
                                    >
                                        I read it. Add {review.skill.name}
                                    </button>
                                </div>
                            </>
                        )}
                    </section>
                </>
            )}
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
        </div>
    );
}

function Packages(props: {
    packages: PiPackagesResponse | null;
    busy: boolean;
    onInstall: (source: string) => void;
    onRemove: (source: string) => void;
}) {
    const [source, setSource] = useState("");
    const [understood, setUnderstood] = useState(false);
    const [removing, setRemoving] = useState<PiPackage | null>(null);
    const { packages } = props;
    return (
        <section className="ps-step" aria-labelledby="sk-packages">
            <h3 id="sk-packages" className="ui-label">pi packages</h3>
            <p className="muted">
                A package is installed by pi itself and can carry skills, prompts, themes and
                extensions. The gallery is at{" "}
                <a
                    href={packages?.gallery ?? PI_PACKAGE_GALLERY_URL}
                    target="_blank"
                    rel="noreferrer"
                >
                    pi.dev/packages
                </a>; copy a package's source from there.
            </p>
            {packages !== null && packages.packages.length === 0 && (
                <p className="muted">pi has no package installed.</p>
            )}
            {packages !== null && packages.packages.length > 0 && (
                <ul className="ui-group">
                    {packages.packages.map((pkg) => (
                        <li key={pkg.source} className="sk-source" data-package={pkg.source}>
                            <span className="sk-source-name">{pkg.source}</span>
                            <p className="sk-source-line">
                                {pkg.path === null
                                    ? "Not installed here yet"
                                    : `Carries ${carriesLine(pkg)}`}
                                {pkg.filtered ? " · filtered in pi's settings" : ""}
                            </p>
                            <span className="sk-source-actions">
                                <button
                                    type="button"
                                    className="ui-btn ui-btn-danger"
                                    disabled={props.busy}
                                    onClick={() => setRemoving(pkg)}
                                >
                                    Remove…
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <form
                className="sk-add"
                onSubmit={(event) => {
                    event.preventDefault();
                    props.onInstall(source.trim());
                    setSource("");
                    setUnderstood(false);
                }}
            >
                <input
                    className="ui-input"
                    aria-label="A package to install"
                    placeholder="npm:@scope/name, git:github.com/owner/repo, or a URL"
                    value={source}
                    onChange={(event) => setSource(event.target.value)}
                />
                <button
                    type="submit"
                    className="ui-btn"
                    disabled={props.busy || source.trim() === "" || !understood}
                >
                    Install with pi
                </button>
                <label className="sk-check">
                    <input
                        type="checkbox"
                        className="ui-check"
                        checked={understood}
                        onChange={(event) => setUnderstood(event.target.checked)}
                    />
                    <span>
                        I know that a package can carry extensions, which are code that runs
                        inside pi with my rights, and I read this package's source.
                    </span>
                </label>
            </form>
            {removing !== null && (
                <div className="sc-dialog" role="presentation">
                    <form
                        className="ui-dialog"
                        role="dialog"
                        aria-label={`Remove the package ${removing.source}`}
                        onSubmit={(event) => {
                            event.preventDefault();
                            props.onRemove(removing.source);
                            setRemoving(null);
                        }}
                    >
                        <h3>Remove the package {removing.source}?</h3>
                        <p>
                            pi removes the whole package with `pi remove`. Everything it carries
                            leaves with it: {carriesLine(removing)}.
                        </p>
                        <ul className="sk-carries">
                            {[...removing.skills, ...removing.extensions, ...removing.prompts,
                                ...removing.themes].map((item) => <li key={item}>{item}</li>)}
                        </ul>
                        <div className="ui-dialog-actions">
                            <button
                                type="button"
                                className="ui-btn"
                                onClick={() => setRemoving(null)}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="ui-btn ui-btn-fill">
                                Remove the package
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </section>
    );
}
