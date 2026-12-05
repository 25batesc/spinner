// The Skills page (`#/skills`): the pi skills of this machine as pi finds them, each with
// its state and what it costs in every prompt, and beside the list one skill with what it
// does, its files and its actions. `Browse` is the other half (`SkillsBrowse.tsx`). The page
// acts on pi's own configuration through the daemon and holds no copy of it: every action
// answers with the list as it is after it. The words and the lists are `skills.ts`.
import { useCallback, useEffect, useState } from "react";

import type {
    InstalledSkill, Job, SkillDetailResponse, SkillsResponse, SkillState,
} from "@spinner/protocol";

import { Markdown } from "./Markdown.tsx";
import { IconButton } from "./PaneHead.tsx";
import { daemonSentence } from "./session-cards.ts";
import {
    fetchSkill, fetchSkills, removeSkill, revealSkill, switchSkill,
} from "./skills-client.ts";
import {
    costWords, fileKindWords, filesLine, fileSize, firstLine, groupLine, groupName, groupRows,
    headLine, NO_FILTER, originLine, promptWords, removeWords, SCOPE_SENTENCE, shownLine,
    skillTotals, STATE_FILTERS, stateWords, switchNotice, type SkillFilter, type StateFilter,
} from "./skills.ts";
import { SkillsBrowse } from "./SkillsBrowse.tsx";
import { StateMark } from "./StateMark.tsx";
import "./hub-pages.css";
import "./project-share.css";
import "./session-chrome.css";
import "./skills.css";

export interface SkillsPageProps {
    /** True while the page shows: it reads the list again each time he comes back. */
    shown: boolean;
    jobs: Readonly<Record<string, Job>>;
}

type View = "installed" | "browse";

/** A state's one small mark; the words beside it say the state. */
export function SkillStateMark({ state }: { state: SkillState }) {
    if (state === "shadowed") {
        return <StateMark state="seen" title="Shadowed by a skill of the same name" />;
    }
    if (state === "not_loaded") {
        return <StateMark state="failed" title="pi does not load it" />;
    }
    return <span className={state === "on" ? "ui-dot ui-dot-ok" : "ui-dot"} aria-hidden="true" />;
}

export function SkillsPage({ shown, jobs }: SkillsPageProps) {
    const [view, setView] = useState<View>("installed");
    const [list, setList] = useState<SkillsResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<SkillFilter>(NO_FILTER);
    const [selected, setSelected] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const jobsDone = Object.values(jobs)
        .filter((job) => job.action === "skills" && job.state !== "running").length;
    const reload = useCallback(() => {
        fetchSkills().then(
            (answer) => {
                setList(answer);
                setError(null);
            },
            (failure: unknown) => setError(daemonSentence(failure)),
        );
    }, []);
    useEffect(() => {
        if (shown) {
            reload();
        }
    }, [shown, jobsDone, reload]);

    const totals = skillTotals(list?.skills ?? []);
    const chosen = list?.skills.find((skill) => skill.id === selected) ?? null;
    return (
        <section className="hub-page sk-page" aria-label="Skills">
            <header className="hub-head ui-pane-head">
                <div className="ui-tabs sk-tabs" role="tablist" aria-label="Skills">
                    {(["installed", "browse"] as const).map((name) => (
                        <button
                            key={name}
                            type="button"
                            role="tab"
                            className="ui-tab"
                            aria-selected={view === name}
                            onClick={() => setView(name)}
                        >
                            {name === "installed" ? "Installed" : "Browse"}
                        </button>
                    ))}
                </div>
                <span className="sk-headline" data-skills-total="">
                    {list === null ? "" : headLine(totals)}
                </span>
                {view === "installed" && (
                    <FilterBar list={list} filter={filter} onFilter={setFilter} />
                )}
            </header>
            {view === "installed" && (
                <div className="sk-body" data-detail={chosen === null ? undefined : ""}>
                    <div className="sk-list">
                        <p className="muted sk-scope">{SCOPE_SENTENCE}</p>
                        {error !== null && <p className="ps-fail" role="alert">{error}</p>}
                        {list?.settings_error != null && (
                            <p className="ui-notice ui-notice-warn" role="alert">
                                {list.settings_error}
                            </p>
                        )}
                        {notice !== null && (
                            <p className="ui-notice ui-notice-ok sk-notice" role="status">
                                <span>{notice}</span>
                                <button
                                    type="button"
                                    className="ui-btn"
                                    onClick={() => setNotice(null)}
                                >
                                    Dismiss
                                </button>
                            </p>
                        )}
                        {list !== null && (
                            <SkillGroups
                                list={list}
                                filter={filter}
                                selected={selected}
                                onSelect={setSelected}
                                onBrowse={() => setView("browse")}
                            />
                        )}
                    </div>
                    {chosen !== null && list !== null && (
                        <SkillDetail
                            key={chosen.id}
                            skill={chosen}
                            list={list}
                            onClose={() => setSelected(null)}
                            onList={setList}
                            onNotice={setNotice}
                        />
                    )}
                </div>
            )}
            {view === "browse" && (
                <SkillsBrowse
                    jobs={jobs}
                    onInstalled={(answer, name) => {
                        setList(answer);
                        setNotice(`${name} is in your skills. pi loads it at its next start.`);
                    }}
                />
            )}
        </section>
    );
}

function FilterBar(props: {
    list: SkillsResponse | null;
    filter: SkillFilter;
    onFilter: (filter: SkillFilter) => void;
}) {
    const { list, filter } = props;
    return (
        <span className="sk-filters">
            <select
                className="ui-select"
                aria-label="Filter by state"
                value={filter.state}
                onChange={(event) =>
                    props.onFilter({ ...filter, state: event.target.value as StateFilter })}
            >
                {STATE_FILTERS.map((entry) => (
                    <option key={entry.value} value={entry.value}>{entry.label}</option>
                ))}
            </select>
            <select
                className="ui-select"
                aria-label="Filter by source"
                value={filter.group}
                onChange={(event) => props.onFilter({ ...filter, group: event.target.value })}
            >
                <option value="all">Every source</option>
                {(list?.groups ?? []).map((group) => (
                    <option key={group.id} value={group.id}>{groupName(group)}</option>
                ))}
            </select>
            <input
                className="hub-search ui-input"
                type="search"
                placeholder="Search skills"
                aria-label="Search skills"
                value={filter.query}
                onChange={(event) => props.onFilter({ ...filter, query: event.target.value })}
            />
        </span>
    );
}

function SkillGroups(props: {
    list: SkillsResponse;
    filter: SkillFilter;
    selected: string | null;
    onSelect: (id: string) => void;
    onBrowse: () => void;
}) {
    const { list, filter } = props;
    const groups = groupRows(list, filter);
    const count = groups.reduce((sum, group) => sum + group.skills.length, 0);
    const hidden = shownLine(count, list.skills.length);
    if (list.skills.length === 0) {
        return (
            <div className="sk-first">
                <p>pi has no skills on this machine yet.</p>
                <p className="muted">
                    A skill is a directory with a SKILL.md: instructions, and sometimes scripts,
                    that an agent reads when a task matches the skill's description. pi looks
                    in {list.config_dir}/skills.
                </p>
                <button type="button" className="ui-btn ui-btn-primary" onClick={props.onBrowse}>
                    Browse skills to add
                </button>
            </div>
        );
    }
    return (
        <>
            {count === 0 && <p className="muted">No skill matches the search and the filters.</p>}
            {count > 0 && (
                <div className="sk-cols" aria-hidden="true">
                    <span>Skill</span>
                    <span>What it does</span>
                    <span>State</span>
                    <span>Characters</span>
                </div>
            )}
            {groups.map(({ group, skills, totals }) => (
                <section key={group.id} className="sk-group" data-group={group.kind}>
                    <h3 className="sk-group-head">
                        <span className="sk-group-name">{groupName(group)}</span>
                        <span className="muted">{groupLine(totals)}</span>
                    </h3>
                    {group.kind !== "user" && group.path !== null && (
                        <p className="sk-path">{group.path}</p>
                    )}
                    {group.note !== null && <p className="sk-note">{group.note}</p>}
                    {skills.length > 0 && (
                        <ul className="ui-group sk-rows">
                            {skills.map((skill) => (
                                <li key={skill.id}>
                                    <SkillRow
                                        skill={skill}
                                        selected={props.selected === skill.id}
                                        onSelect={() => props.onSelect(skill.id)}
                                    />
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            ))}
            {list.truncated && (
                <p className="sk-note">This machine has more skills than the page lists.</p>
            )}
            {hidden !== null && count > 0 && <p className="muted sk-foot">{hidden}</p>}
        </>
    );
}

function SkillRow(props: { skill: InstalledSkill; selected: boolean; onSelect: () => void }) {
    const { skill } = props;
    return (
        <button
            type="button"
            className="ui-row sk-row"
            data-selected={props.selected ? "" : undefined}
            data-skill={skill.name}
            data-state={skill.state}
            onClick={props.onSelect}
        >
            <span className="sk-row-name">{skill.name}</span>
            <span className="sk-row-text">{firstLine(skill.description)}</span>
            <span className="sk-row-state">
                <SkillStateMark state={skill.state} />
                {stateWords(skill.state)}
            </span>
            <span className="sk-row-cost" title="Characters of the name and the description">
                {costWords(skill)}
            </span>
        </button>
    );
}

function SkillDetail(props: {
    skill: InstalledSkill;
    list: SkillsResponse;
    onClose: () => void;
    onList: (list: SkillsResponse) => void;
    onNotice: (text: string | null) => void;
}) {
    const { skill, list } = props;
    const [detail, setDetail] = useState<SkillDetailResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState(false);
    useEffect(() => {
        const abort = new AbortController();
        fetchSkill(skill.id, abort.signal).then(setDetail, (failure: unknown) => {
            if (!abort.signal.aborted) {
                setError(daemonSentence(failure));
            }
        });
        return () => abort.abort();
    }, [skill.id, skill.state]);

    const act = (work: () => Promise<void>) => {
        setBusy(true);
        setError(null);
        work().catch((failure: unknown) => setError(daemonSentence(failure)))
            .finally(() => setBusy(false));
    };
    const on = skill.state !== "off";
    const flip = () => act(async () => {
        const answer = await switchSkill(skill.id, !on);
        props.onList(answer.skills);
        props.onNotice(switchNotice(skill.name, !on, answer.backup));
    });
    const remove = () => act(async () => {
        const answer = await removeSkill(skill.id);
        setConfirming(false);
        props.onList(answer.skills);
        props.onNotice(`${skill.name} moved to ${answer.moved_to}`);
        props.onClose();
    });
    const words = removeWords(skill, list.removed_dir);
    const content = detail?.content;
    return (
        <aside className="sk-detail" aria-label={`Skill ${skill.name}`}>
            <header className="sk-detail-head">
                <button type="button" className="ui-btn sk-back" onClick={props.onClose}>
                    All skills
                </button>
                <h2>{skill.name}</h2>
                <span className="sk-row-state">
                    <SkillStateMark state={skill.state} />
                    {stateWords(skill.state)}
                </span>
                <IconButton
                    icon="close"
                    label="Close the skill"
                    className="sk-close"
                    onClick={props.onClose}
                />
            </header>
            {skill.reason !== null && <p className="sk-note">{skill.reason}</p>}
            <p className="sk-description">{skill.description}</p>
            <dl className="hub-facts sk-facts">
                <div><dt>In the prompt</dt><dd>{promptWords(skill)}</dd></div>
                <div><dt>Where</dt><dd className="sk-path">{skill.path}</dd></div>
                {skill.link_target !== null && (
                    <div><dt>Link to</dt><dd className="sk-path">{skill.link_target}</dd></div>
                )}
                <div><dt>From</dt><dd>{skill.origin === null
                    ? "Not added by this page."
                    : originLine(skill.origin, detail?.origin_differs ?? null)}</dd></div>
                {content?.license != null && <div><dt>License</dt><dd>{content.license}</dd></div>}
                {content?.compatibility != null && (
                    <div><dt>Needs</dt><dd>{content.compatibility}</dd></div>
                )}
                {content?.allowed_tools != null && (
                    <div><dt>Allowed tools</dt><dd>{content.allowed_tools}</dd></div>
                )}
            </dl>
            <div className="ps-actions sk-actions">
                {skill.state !== "not_loaded" && (
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={busy || list.settings_error !== null}
                        onClick={flip}
                        data-skill-switch=""
                    >
                        {on ? "Switch off" : "Switch on"}
                    </button>
                )}
                <button
                    type="button"
                    className="ui-btn"
                    disabled={busy}
                    onClick={() => act(() => revealSkill(skill.id))}
                >
                    Reveal in Finder
                </button>
                {words !== null && (
                    <button
                        type="button"
                        className="ui-btn ui-btn-danger"
                        disabled={busy}
                        onClick={() => setConfirming(true)}
                    >
                        Remove…
                    </button>
                )}
            </div>
            {words === null && skill.removal_note !== null && (
                <p className="muted sk-small">Remove: {skill.removal_note}</p>
            )}
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
            {skill.notes.length > 0 && (
                <section className="sk-section">
                    <h3 className="ui-label">Against the specification</h3>
                    <ul className="sk-notes">
                        {skill.notes.map((note) => <li key={note}>{note}</li>)}
                    </ul>
                </section>
            )}
            {content !== undefined && (
                <>
                    <section className="sk-section">
                        <h3 className="ui-label">SKILL.md</h3>
                        {content.body === ""
                            ? <p className="muted">The file has no text after its frontmatter.</p>
                            : <Markdown text={content.body} label={`${skill.name} SKILL.md`} />}
                        {content.body_truncated && (
                            <p className="sk-note">The file is longer than the page reads.</p>
                        )}
                    </section>
                    <section className="sk-section">
                        <h3 className="ui-label">Files</h3>
                        <p className="muted sk-small">{filesLine(content.files, content.bytes)}</p>
                        <SkillFiles files={content.files} truncated={content.files_truncated} />
                    </section>
                </>
            )}
            {confirming && words !== null && (
                <div className="sc-dialog" role="presentation">
                    <form
                        className="ui-dialog"
                        role="dialog"
                        aria-label={words.title}
                        onSubmit={(event) => {
                            event.preventDefault();
                            remove();
                        }}
                    >
                        <h3>{words.title}</h3>
                        {words.body.map((line) => <p key={line}>{line}</p>)}
                        <div className="ui-dialog-actions">
                            <button
                                type="button"
                                className="ui-btn"
                                onClick={() => setConfirming(false)}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="ui-btn ui-btn-fill" disabled={busy}>
                                {words.button}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </aside>
    );
}

/** A skill's files with sizes; a script and a link say what they are. */
export function SkillFiles(props: {
    files: SkillDetailResponse["content"]["files"];
    truncated: boolean;
}) {
    return (
        <>
            <table className="ui-table sk-files">
                <thead><tr><th>File</th><th>Kind</th><th>Size</th></tr></thead>
                <tbody>
                    {props.files.map((file) => (
                        <tr key={file.path} data-kind={file.kind}>
                            <td className="sk-path">{file.path}</td>
                            <td>
                                {file.kind !== "file" && (
                                    <span className="sk-row-state">
                                        <StateMark
                                            state={file.kind === "link_outside" ? "failed" : "seen"}
                                            title={fileKindWords(file)}
                                        />
                                        {fileKindWords(file)}
                                    </span>
                                )}
                            </td>
                            <td>{file.kind === "link" || file.kind === "link_outside"
                                ? ""
                                : fileSize(file.bytes)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {props.truncated && (
                <p className="sk-note">The skill has more files than the page lists.</p>
            )}
        </>
    );
}
