// How often a skill is used in Spinner's sessions, as the Skills page shows it beside one
// skill: the counts of 7, 30 and 90 days and of all, the last uses with a link to each
// session, and the sessions that use it most. And the used skills that are not installed
// now, in folded groups under the list, so a removed skill keeps its history.
import { useEffect, useState } from "react";

import type { SkillUsage, SkillUsageDetailResponse, UsedSkill } from "@spinner/protocol";

import { IconButton } from "./PaneHead.tsx";
import { daemonSentence } from "./session-cards.ts";
import { fetchSkillUsage } from "./skills-client.ts";
import {
    agoWords, usageLine, usedSkillPlace, useSessionHash, useWords, wasInstalled,
} from "./skills.ts";

export function UsageDetail(props: {
    /** The directory the ledger knows the skill by. */
    dir: string;
    usage: SkillUsage;
    now: Date;
    /** True for a skill the model cannot load: only its command uses are counted. */
    commandOnly: boolean;
}) {
    const { dir, usage, now } = props;
    const [detail, setDetail] = useState<SkillUsageDetailResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        fetchSkillUsage(dir, abort.signal).then(setDetail, (failure: unknown) => {
            if (!abort.signal.aborted) {
                setError(daemonSentence(failure));
            }
        });
        return () => abort.abort();
        // `usage.all` moves when a use arrives: the lines are read again.
    }, [dir, usage.all]);
    return (
        <section className="sk-section" data-usage-detail="">
            <h3 className="ui-label">Used in Spinner's sessions</h3>
            <p className="sk-usage-counts" data-usage-counts="">{usageLine(usage)}</p>
            {props.commandOnly && (
                <p className="muted sk-small">
                    The model cannot load this skill, so only your /skill: commands are counted.
                </p>
            )}
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
            {usage.all === 0 && <p className="muted sk-small">No use recorded.</p>}
            {detail !== null && detail.recent.length > 0 && (
                <>
                    <ul className="sk-uses">
                        {detail.recent.map((line) => {
                            const hash = useSessionHash(line);
                            const title = line.title ?? line.session;
                            return (
                                <li key={`${line.ts}:${line.session}:${line.agent}`}>
                                    <span className="sk-use-when" title={line.ts}>
                                        {agoWords(line.ts, now)}
                                    </span>
                                    {hash === null
                                        ? <span>{title}</span>
                                        : (
                                            <a href={hash} data-use-session={line.session}>
                                                {title}
                                            </a>
                                        )}
                                    <span className="muted">{useWords(line)}</span>
                                </li>
                            );
                        })}
                    </ul>
                    <p className="muted sk-small" data-usage-sessions="">
                        Most in:{" "}
                        {detail.sessions
                            .map((entry) => `${entry.title ?? entry.session} (${entry.uses})`)
                            .join(", ")}
                    </p>
                </>
            )}
        </section>
    );
}

/** The used skills that are not in the installed list, as two folded groups. */
export function OtherUsedSkills(props: {
    others: readonly UsedSkill[];
    now: Date;
    selected: string | null;
    onSelect: (dir: string) => void;
}) {
    const gone = props.others.filter(wasInstalled);
    const own = props.others.filter((skill) => !wasInstalled(skill));
    const group = (title: string, skills: readonly UsedSkill[], key: string) => (
        skills.length === 0 ? null : (
            <details className="sk-others" data-others={key}>
                <summary>
                    <span className="sk-group-name">{title}</span>
                    <span className="muted">{skills.length}</span>
                </summary>
                <ul className="ui-group sk-rows">
                    {skills.map((skill) => (
                        <li key={skill.dir}>
                            <button
                                type="button"
                                className="ui-row sk-row"
                                data-selected={props.selected === skill.dir ? "" : undefined}
                                data-other-skill={skill.name}
                                onClick={() => props.onSelect(skill.dir)}
                            >
                                <span className="sk-row-name">{skill.name}</span>
                                <span className="sk-row-text">{usedSkillPlace(skill)}</span>
                                <span className="sk-row-state" />
                                <span className="sk-row-used">
                                    {skill.usage.all}
                                    {skill.usage.last === null
                                        ? ""
                                        : ` · ${agoWords(skill.usage.last, props.now)}`}
                                </span>
                                <span className="sk-row-cost" />
                            </button>
                        </li>
                    ))}
                </ul>
            </details>
        )
    );
    return (
        <>
            {group("No longer installed", gone, "gone")}
            {group("Skills of sessions and projects", own, "own")}
        </>
    );
}

/** The detail of a used skill that is not installed: where it was, and its uses. */
export function OtherSkillDetail(props: { skill: UsedSkill; now: Date; onClose: () => void }) {
    const { skill } = props;
    return (
        <aside className="sk-detail" aria-label={`Skill ${skill.name}`}>
            <header className="sk-detail-head">
                <button type="button" className="ui-btn sk-back" onClick={props.onClose}>
                    All skills
                </button>
                <h2>{skill.name}</h2>
                <span className="muted">{usedSkillPlace(skill)}</span>
                <IconButton
                    icon="close"
                    label="Close the skill"
                    className="sk-close"
                    onClick={props.onClose}
                />
            </header>
            <p className="sk-path">{skill.dir}</p>
            <UsageDetail dir={skill.dir} usage={skill.usage} now={props.now} commandOnly={false} />
        </aside>
    );
}
