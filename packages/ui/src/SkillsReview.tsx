// The review of one skill of a source, before it is added: what it is, every file with its
// text a click away, the SKILL.md as the agent reads it, and the add. A skill from a source
// is instructions and scripts for an agent, so nothing is copied before he pressed a button
// that says he read it. When the add collides with an installed skill the screen says
// "It conflicts" with pi's own reason, and offers what the operator asked for: replace the
// installed one (it moves to `removed-skills`, nothing is deleted) or add under a new name.
// An update of an installed skill is the same replace, started from that skill's page.
import { useCallback, useEffect, useState } from "react";

import type {
    SkillAddResponse, SkillConflict, SkillCopy, SkillReviewResponse, SkillSource,
} from "@spinner/protocol";

import { daemonSentence } from "./session-cards.ts";
import { SkillFiles } from "./SkillFiles.tsx";
import { addSkill, fetchReview, fetchSourceFile, switchSkill } from "./skills-client.ts";
import {
    characters, conflictChoices, diffLines, filesLine, replaceWords, scriptsLine,
    type RemoveWords,
} from "./skills.ts";

export interface SkillsReviewProps {
    source: SkillSource;
    /** The skill's directory in the source. */
    path: string;
    /** The installed skill this review updates; undefined for an add. */
    update: string | undefined;
    /** Where a removed skill goes, for the confirm. */
    removedDir: string;
    onBack: () => void;
    onAdded: (answer: SkillAddResponse, name: string) => void;
}

/** What a confirmed replace sends: the skills that move away, and the copy's name if new. */
interface Replace {
    words: RemoveWords;
    ids: string[];
    name: string | undefined;
    shown: string;
}

export function SkillsReview(props: SkillsReviewProps) {
    const { source, path } = props;
    const [review, setReview] = useState<SkillReviewResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
    const [confirming, setConfirming] = useState<Replace | null>(null);

    const load = useCallback((signal?: AbortSignal) => {
        fetchReview(source.id, path, signal).then(setReview, (failure: unknown) => {
            if (signal?.aborted !== true) {
                setError(daemonSentence(failure));
            }
        });
    }, [source.id, path]);
    useEffect(() => {
        const abort = new AbortController();
        load(abort.signal);
        return () => abort.abort();
    }, [load]);

    const add = (name: string, how: { replace?: string[]; name?: string }) => {
        if (review === null) {
            return Promise.resolve(null);
        }
        setBusy(true);
        setError(null);
        return addSkill(source.id, path, review.commit, how).then(
            (answer) => {
                props.onAdded(answer, name);
                return null;
            },
            (failure: unknown) => {
                setBusy(false);
                return daemonSentence(failure);
            },
        );
    };
    const plainAdd = (name: string, how: { replace?: string[]; name?: string }) => {
        void add(name, how).then((problem) => setError(problem));
    };
    const copy = review?.copies.find((entry) => entry.id === props.update);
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
                            pi's system prompt. It goes to {review.target}.
                        </p>
                    </section>
                    <section className="ps-step" aria-labelledby="sk-r-b">
                        <h3 id="sk-r-b" className="ui-label">Its files</h3>
                        <p className="muted">
                            {filesLine(review.content.files, review.content.bytes)}. Click a file
                            to read it here. An agent that loads this skill can run its scripts
                            with your rights.
                        </p>
                        <SkillFiles
                            files={review.content.files}
                            truncated={review.content.files_truncated}
                            read={(file) => fetchSourceFile(source.id, path, file)}
                            onOpened={(file) => setOpened((old) => new Set(old).add(file))}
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
                        <h3 id="sk-r-d" className="ui-label">
                            {copy === undefined ? "Add" : "Update"}
                        </h3>
                        {review.blockers.map((blocker) => (
                            <p key={blocker} className="ps-fail" role="alert">{blocker}</p>
                        ))}
                        {review.blockers.length === 0 && (
                            <>
                                <p className="muted">
                                    Read the scripts before the add. The add copies these files
                                    and runs none of them.
                                </p>
                                <p className="sk-opened" data-scripts-opened="">
                                    {scriptsLine(review.content.files, opened)}
                                </p>
                                {copy !== undefined && (
                                    <UpdateChoice
                                        review={review}
                                        copy={copy}
                                        busy={busy}
                                        removedDir={props.removedDir}
                                        onAsk={setConfirming}
                                    />
                                )}
                                {copy === undefined && review.conflicts.length === 0 && (
                                    <div className="ps-actions">
                                        <button
                                            type="button"
                                            className="ui-btn ui-btn-primary"
                                            disabled={busy}
                                            onClick={() => plainAdd(review.skill.name, {})}
                                        >
                                            I read it. Add {review.skill.name}
                                        </button>
                                    </div>
                                )}
                                {copy === undefined && review.conflicts.length > 0 && (
                                    <ConflictChoice
                                        review={review}
                                        busy={busy}
                                        removedDir={props.removedDir}
                                        onAsk={setConfirming}
                                        onRename={(name) => add(name, { name })}
                                        onSwitchOff={(conflict) => {
                                            if (conflict.skill === null) {
                                                return;
                                            }
                                            switchSkill(conflict.skill, false).then(
                                                () => load(),
                                                (failure: unknown) =>
                                                    setError(daemonSentence(failure)),
                                            );
                                        }}
                                    />
                                )}
                            </>
                        )}
                    </section>
                </>
            )}
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
            {confirming !== null && (
                <div className="sc-dialog" role="presentation">
                    <form
                        className="ui-dialog"
                        role="dialog"
                        aria-label={confirming.words.title}
                        onSubmit={(event) => {
                            event.preventDefault();
                            const { ids, name, shown } = confirming;
                            setConfirming(null);
                            plainAdd(
                                shown, { replace: ids, ...(name === undefined ? {} : { name }) },
                            );
                        }}
                    >
                        <h3>{confirming.words.title}</h3>
                        {confirming.words.body.map((line) => <p key={line}>{line}</p>)}
                        <div className="ui-dialog-actions">
                            <button
                                type="button"
                                className="ui-btn"
                                onClick={() => setConfirming(null)}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="ui-btn ui-btn-fill">
                                {confirming.words.button}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}

/** What differs between the source and an installed copy of this skill, with both commits. */
function CopyDiff({ review, copy }: { review: SkillReviewResponse; copy: SkillCopy }) {
    return (
        <div className="sk-diff" data-diff={copy.name}>
            <p className="muted">
                {copy.name} was added from commit {copy.commit.slice(0, 7)}; the source is at{" "}
                {review.commit.slice(0, 7)}.
            </p>
            <ul className="sk-notes">
                {diffLines(copy.diff).map((line) => <li key={line}>{line}</li>)}
            </ul>
        </div>
    );
}

function UpdateChoice(props: {
    review: SkillReviewResponse;
    copy: SkillCopy;
    busy: boolean;
    removedDir: string;
    onAsk: (replace: Replace) => void;
}) {
    const { review, copy } = props;
    const renamed = copy.name !== review.skill.name;
    return (
        <>
            <CopyDiff review={review} copy={copy} />
            <div className="ps-actions">
                <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    disabled={props.busy}
                    onClick={() => props.onAsk({
                        words: replaceWords(
                            copy.name, [copy.path], copy.path, props.removedDir, true,
                        ),
                        ids: [copy.id],
                        name: renamed ? copy.name : undefined,
                        shown: copy.name,
                    })}
                >
                    I read it. Update {copy.name}
                </button>
            </div>
        </>
    );
}

function ConflictChoice(props: {
    review: SkillReviewResponse;
    busy: boolean;
    removedDir: string;
    onAsk: (replace: Replace) => void;
    /** Adds under the new name; answers the daemon's sentence when the name is refused. */
    onRename: (name: string) => Promise<string | null>;
    onSwitchOff: (conflict: SkillConflict) => void;
}) {
    const { review } = props;
    const [name, setName] = useState("");
    const [refused, setRefused] = useState<string | null>(null);
    const choices = conflictChoices(review.conflicts);
    const copies = review.copies.filter(
        (copy) => review.conflicts.some((conflict) => conflict.skill === copy.id),
    );
    const skill = review.skill.name;
    return (
        <div className="sk-conflict" data-conflict="">
            <p className="ui-notice ui-notice-warn sk-conflict-head" role="alert">
                It conflicts.
            </p>
            <ul className="sk-notes">
                {review.conflicts.map((conflict) => (
                    <li key={conflict.path} data-conflict-effect={conflict.effect}>
                        {conflict.reason}
                    </li>
                ))}
            </ul>
            {copies.map((copy) => <CopyDiff key={copy.id} review={review} copy={copy} />)}
            <div className="sk-choice">
                <h4>Override</h4>
                {choices.noOverride !== null && <p className="muted">{choices.noOverride}</p>}
                {choices.replace.length > 0 && (
                    <>
                        <p className="muted">
                            The installed skill moves to {props.removedDir} and this one takes
                            its place. Nothing is deleted.
                        </p>
                        <div className="ps-actions">
                            <button
                                type="button"
                                className="ui-btn ui-btn-danger"
                                disabled={props.busy}
                                onClick={() => props.onAsk({
                                    words: replaceWords(
                                        skill, choices.replace.map((entry) => entry.path),
                                        review.target, props.removedDir, false,
                                    ),
                                    ids: choices.replace.flatMap(
                                        (entry) => (entry.skill === null ? [] : [entry.skill]),
                                    ),
                                    name: undefined,
                                    shown: skill,
                                })}
                            >
                                I read it. Replace {skill}…
                            </button>
                        </div>
                    </>
                )}
                {choices.switchOff.length > 0 && (
                    <div className="ps-actions">
                        {choices.switchOff.map((conflict) => (
                            <button
                                key={conflict.path}
                                type="button"
                                className="ui-btn"
                                disabled={props.busy}
                                onClick={() => props.onSwitchOff(conflict)}
                            >
                                Switch the other {conflict.name} off
                            </button>
                        ))}
                    </div>
                )}
            </div>
            <form
                className="sk-choice"
                onSubmit={(event) => {
                    event.preventDefault();
                    setRefused(null);
                    void props.onRename(name.trim()).then(setRefused);
                }}
            >
                <h4>Rename to add</h4>
                <p className="muted">
                    The copy goes to your skills under a new name: lowercase letters, digits and
                    hyphens, at most 64 characters. Only the name in its SKILL.md changes.
                </p>
                <div className="sk-add">
                    <input
                        className="ui-input"
                        aria-label="The new name of the copy"
                        placeholder={`${skill}-2`}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                    />
                    <button
                        type="submit"
                        className="ui-btn ui-btn-primary"
                        disabled={props.busy || name.trim() === ""}
                    >
                        I read it. Add as {name.trim() === "" ? "…" : name.trim()}
                    </button>
                </div>
                {refused !== null && (
                    <p className="ps-fail" role="alert" data-rename-refused="">{refused}</p>
                )}
            </form>
        </div>
    );
}
