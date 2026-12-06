// The Skills page (`#/skills`): the pi skills of this machine as pi finds them, each with
// its state and what it costs in every prompt, and beside the list one skill with what it
// does, its files and its actions. `Browse` is the other half (`SkillsBrowse.tsx`). The page
// acts on pi's own configuration through the daemon and holds no copy of it: every action
// answers with the list as it is after it. The words and the lists are `skills.ts`.
import { useCallback, useEffect, useState } from "react";

import type {
    InstalledSkill, Job, SkillDetailResponse, SkillsResponse, SkillState, SkillUpdate,
} from "@spinner/protocol";

import { Markdown } from "./Markdown.tsx";
import { IconButton } from "./PaneHead.tsx";
import { daemonSentence } from "./session-cards.ts";
import { SkillFiles } from "./SkillFiles.tsx";
import {
    fetchSkill, fetchSkillFile, fetchSkills, removeSkill, revealSkill, switchSkill,
} from "./skills-client.ts";
import {
    addedNotice, agentCostWords, costSentence, costWords, filesLine, firstLine, groupLine,
    groupName, groupRows, headLine, listTime, NO_FILTER, NO_USE_SENTENCE, originLine,
    promptWords, removeWords, rowStateWords, SCOPE_SENTENCE, shownLine, skillTotals, SORTS,
    STATE_FILTERS, stateWords, switchNotice, unusedSentence, USAGE_SENTENCE, usedCell,
    type SkillFilter, type SkillSort, type StateFilter,
} from "./skills.ts";
import { SkillsBrowse, type UpdateAsk } from "./SkillsBrowse.tsx";
import { OtherSkillDetail, OtherUsedSkills, UsageDetail } from "./SkillUsage.tsx";
import { StateMark } from "./StateMark.tsx";
import "./hub-pages.css";
import "./project-share.css";
import "./session-chrome.css";
import "./skills.css";

export interface SkillsPageProps {
    /** True while the page shows: it reads the list again each time he comes back. */
    shown: boolean;
    jobs: Readonly<Record<string, Job>>;
    /** Goes up when an agent used a skill: the counts are read again. */
    uses: number;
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
    return <StateMark state={state === "on" ? "ok" : "plain"} />;
}

export function SkillsPage({ shown, jobs, uses }: SkillsPageProps) {
    const [view, setView] = useState<View>("installed");
    const [list, setList] = useState<SkillsResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<SkillFilter>(NO_FILTER);
    const [selected, setSelected] = useState<string | null>(null);
    const [other, setOther] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [ask, setAsk] = useState<UpdateAsk | undefined>(undefined);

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
    }, [shown, jobsDone, uses, reload]);

    const totals = skillTotals(list?.skills ?? [], list?.cost_frame ?? 0);
    const chosen = list?.skills.find((skill) => skill.id === selected) ?? null;
    const chosenOther = chosen !== null
        ? null
        : list?.usage.others.find((skill) => skill.dir === other) ?? null;
    const now = list === null ? new Date() : listTime(list);
    const unused = list === null ? null : unusedSentence(list.skills, now);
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
                <div
                    className="sk-body"
                    data-detail={chosen === null && chosenOther === null ? undefined : ""}
                >
                    <div className="sk-list">
                        <p className="muted sk-scope">{SCOPE_SENTENCE}</p>
                        {list !== null && list.skills.length > 0 && (
                            <p className="muted sk-scope" data-cost-line="">
                                {costSentence(list.cost_frame)}
                            </p>
                        )}
                        {list !== null && list.skills.length > 0 && (
                            <p className="muted sk-scope" data-usage-line="">
                                {list.usage.recorded === 0 ? NO_USE_SENTENCE : USAGE_SENTENCE}
                                {list.usage.backfill === "running"
                                    ? " The stored sessions are still read."
                                    : ""}
                            </p>
                        )}
                        {unused !== null && (
                            <p className="ui-notice sk-unused" data-unused-line="">
                                <span>{unused}</span>
                                <button
                                    type="button"
                                    className="ui-btn"
                                    onClick={() => setFilter({ ...NO_FILTER, state: "unused" })}
                                >
                                    Show them
                                </button>
                            </p>
                        )}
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
                                onSelect={(id) => {
                                    setOther(null);
                                    setSelected(id);
                                }}
                                onSort={(sort) => setFilter({ ...filter, sort })}
                                onBrowse={() => setView("browse")}
                            />
                        )}
                        {list !== null && (
                            <OtherUsedSkills
                                others={list.usage.others}
                                now={now}
                                selected={chosenOther?.dir ?? null}
                                onSelect={(dir) => {
                                    setSelected(null);
                                    setOther(dir);
                                }}
                            />
                        )}
                    </div>
                    {chosenOther !== null && (
                        <OtherSkillDetail
                            key={chosenOther.dir}
                            skill={chosenOther}
                            now={now}
                            onClose={() => setOther(null)}
                        />
                    )}
                    {chosen !== null && list !== null && (
                        <SkillDetail
                            key={chosen.id}
                            skill={chosen}
                            list={list}
                            onClose={() => setSelected(null)}
                            onList={setList}
                            onNotice={setNotice}
                            onUpdate={(update) => {
                                setAsk({
                                    turn: (ask?.turn ?? 0) + 1, source: update.source,
                                    path: chosen.origin?.path ?? "", skill: chosen.id,
                                });
                                setView("browse");
                            }}
                        />
                    )}
                </div>
            )}
            {view === "browse" && (
                <SkillsBrowse
                    jobs={jobs}
                    removedDir={list?.removed_dir ?? ""}
                    ask={ask}
                    onInstalled={(answer, name) => {
                        setList(answer.skills);
                        setAsk(undefined);
                        setNotice(addedNotice(name, answer.replaced));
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
                aria-label="Sort"
                value={filter.sort}
                onChange={(event) =>
                    props.onFilter({ ...filter, sort: event.target.value as SkillSort })}
            >
                {SORTS.map((entry) => (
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
    onSort: (sort: SkillSort) => void;
    onBrowse: () => void;
}) {
    const { list, filter } = props;
    const groups = groupRows(list, filter);
    const now = listTime(list);
    // The column's head sorts: the least used first, then the most used, then by name.
    const nextSort: SkillSort = filter.sort === "name"
        ? "least"
        : filter.sort === "least" ? "most" : "name";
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
                <div className="sk-cols">
                    <span>Skill</span>
                    <span>What it does</span>
                    <span>State</span>
                    <button
                        type="button"
                        className="sk-col-sort"
                        data-sort={filter.sort}
                        title="Sort by use: least used first, then most used, then by name"
                        onClick={() => props.onSort(nextSort)}
                    >
                        Used{filter.sort === "least" ? " ↑" : filter.sort === "most" ? " ↓" : ""}
                    </button>
                    <span>In the prompt</span>
                </div>
            )}
            {groups.map(({ group, skills, totals, title }) => (
                <section
                    key={group.id}
                    className="sk-group"
                    data-group={title === undefined ? group.kind : "sorted"}
                >
                    <h3 className="sk-group-head">
                        <span className="sk-group-name">{title ?? groupName(group)}</span>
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
                                        now={now}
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

function SkillRow(props: {
    skill: InstalledSkill; now: Date; selected: boolean; onSelect: () => void;
}) {
    const { skill } = props;
    const used = usedCell(skill, props.now);
    return (
        <button
            type="button"
            className="ui-row sk-row"
            data-selected={props.selected ? "" : undefined}
            data-skill={skill.name}
            data-state={skill.state}
            data-update={skill.update === null ? undefined : ""}
            title={skill.update === null
                ? undefined
                : `${skill.update.label} has a newer version of this skill`}
            onClick={props.onSelect}
        >
            <span className="sk-row-name">{skill.name}</span>
            <span className="sk-row-text">{firstLine(skill.description)}</span>
            <span className="sk-row-state">
                <SkillStateMark state={skill.state} />
                {rowStateWords(skill)}
            </span>
            <span
                className="sk-row-used"
                data-tone={used.tone}
                title="Loads in Spinner's sessions in the last 30 days, and the last one"
            >
                {used.text}
            </span>
            <span className="sk-row-cost" title="Characters pi adds to its system prompt">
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
    /** Opens the review of the skill in its source, to update it. */
    onUpdate: (update: SkillUpdate) => void;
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
    const agentCost = agentCostWords(skill, list.agent_config);
    const { update } = skill;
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
                <div data-cost-detail="">
                    <dt>In the prompt</dt>
                    <dd>
                        {promptWords(skill)}
                        {agentCost !== null && <span className="sk-agent-cost">{agentCost}</span>}
                    </dd>
                </div>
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
                {update !== null && (
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={busy}
                        onClick={() => props.onUpdate(update)}
                        data-skill-update=""
                    >
                        Update from {update.label}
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
            <UsageDetail
                dir={skill.path}
                usage={skill.usage}
                now={listTime(list)}
                commandOnly={skill.disable_model_invocation}
            />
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
                        <p className="muted sk-small">
                            {filesLine(content.files, content.bytes)}. Click a file to read it.
                        </p>
                        <SkillFiles
                            files={content.files}
                            truncated={content.files_truncated}
                            read={(path) => fetchSkillFile(skill.id, path)}
                        />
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
