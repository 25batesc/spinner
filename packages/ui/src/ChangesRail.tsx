// The PR view (the operator's ask of 2026-11-30): a two-line row per pull request, the status
// first and CI on the quiet second line, which wraps instead of dropping columns. A click
// opens the detail under the row. `merge`, `post` and `approve` act on that change, checked
// out or not (`?change=<id>`); `create PR` and `test locally` on the current one. Finished
// changes fold under a count.
import { useEffect, useRef, useState, type MouseEvent } from "react";

import type { ChangeView, SessionView } from "@spinner/protocol";

import "./pr-view.css";
import "./pr-table.css";
import {
    answeringAction,
    finishedCut,
    finishedLine,
    hasStack,
    isFinished,
    prActions,
    prSummary,
    prTableGroups,
    prTableRows,
    statusMark,
    type ChangeStatus,
    type PrAction,
    type PrActionName,
    type PrLineItem,
    type PrTableGroup,
    type PrTableRow,
    type StatusCount,
} from "./changes.ts";
import { postAgent, sendJson } from "./events-client.ts";
import { MachineMark } from "./MachineMark.tsx";
import {
    departedGroups, mergedGroups, mergeSnapshot, type MergeSnapshot,
} from "./merge-moment.ts";
import { agoText } from "./state.ts";
import { StateMark } from "./StateMark.tsx";
import { ApproveDialog, PIPELINE_TIPS, PostDialog } from "./PipelineActions.tsx";
import { Chips, PrsSections, usePluginsOn } from "./PluginSlots.tsx";
import type { UiChip, UiPlugin } from "./plugins.ts";
import type { RunAction } from "./SessionsPane.tsx";

/** The window event the PR chip sends to open the PR view on a change. */
const OPEN_CHANGE_EVENT = "spinner:open-change";

function statusBadge(tone: string): string {
    if (tone === "ok") {
        return "ui-badge ui-badge-ok";
    }
    if (tone === "warn") {
        return "ui-badge ui-badge-warn";
    }
    if (tone === "fail") {
        return "ui-badge ui-badge-fail";
    }
    return "ui-badge";
}

/** A status label's mark. The label's words say the state; the tooltip is the label's. */
function StatusMark({ status }: { status: ChangeStatus }) {
    return <StateMark state={statusMark(status)} size={10} title={status.title ?? status.text} />;
}

export interface OpenChange {
    dir: string;
    change: string;
}

declare global {
    interface WindowEventMap {
        [OPEN_CHANGE_EVENT]: CustomEvent<OpenChange>;
    }
}

/** Opens the PR view of session `dir` on change `change` (the PR chip's rows). */
export function openChange(detail: OpenChange): void {
    window.dispatchEvent(new CustomEvent<OpenChange>(OPEN_CHANGE_EVENT, { detail }));
}

/** Calls `onOpen` for every `openChange` while mounted. */
export function useOpenChange(onOpen: (detail: OpenChange) => void): void {
    const latest = useRef(onOpen);
    latest.current = onOpen;
    useEffect(() => {
        const listener = (event: CustomEvent<OpenChange>) => latest.current(event.detail);
        window.addEventListener(OPEN_CHANGE_EVENT, listener);
        return () => window.removeEventListener(OPEN_CHANGE_EVENT, listener);
    }, []);
}

export interface ChangesRailProps {
    view: SessionView;
    /** True while a job runs on the session; the actions wait. */
    busy: boolean;
    run: RunAction;
    /** Moves on pipeline events; the post and approve dialogs read the daemon's preview again. */
    revision: number;
    /** The change the PR chip asked for; its row opens and scrolls into view. `seq` moves. */
    focus?: { change: string; seq: number } | undefined;
}

const ACTION_LABELS: Record<PrActionName, string> = {
    test: "test locally",
    create: "create PR",
    post: "post",
    approve: "approve",
    merge: "merge",
};

function actionTip(name: PrActionName, change: ChangeView): string {
    switch (name) {
        case "test":
            return change.current
                ? "Start the stack on this change."
                : "Check out this change in the worktrees and restart the stack on it.";
        case "create":
            return PIPELINE_TIPS.pr;
        case "merge":
            return "Merge (or enqueue) this change's pull requests.";
        default:
            return PIPELINE_TIPS[name];
    }
}

interface Dialog {
    kind: "post" | "approve";
    change: string;
}

interface ActionsProps {
    dir: string;
    /** True when the session has a stack: `test locally` is offered. */
    stack: boolean;
    change: ChangeView;
    busy: boolean;
    run: RunAction;
    onDialog: (dialog: Dialog) => void;
    /** Set while `merge` is armed, so the row's button and the detail share the confirm. */
    armed: boolean;
    setArmed: (armed: boolean) => void;
    /** When set, only that action is drawn (the one that answers a needs-you line). */
    only?: PrActionName;
}

function ChangeActions({
    dir, stack, change, busy, run, onDialog, armed, setArmed, only,
}: ActionsProps) {
    const query = `?change=${encodeURIComponent(change.id)}`;
    const merge = () => {
        setArmed(false);
        void run(`/sessions/${dir}/land${query}`);
    };
    const act: Record<Exclude<PrActionName, "merge">, () => void> = {
        test: () => void run(`/sessions/${dir}/up`, { change: change.id }),
        create: () => void run(`/sessions/${dir}/pr`),
        post: () => onDialog({ kind: "post", change: change.id }),
        approve: () => onDialog({ kind: "approve", change: change.id }),
    };
    const button = ({ name, reason }: PrAction) => {
        if (name !== "merge") {
            return (
                <button
                    key={name}
                    type="button"
                    disabled={reason !== null}
                    title={reason ?? actionTip(name, change)}
                    onClick={act[name]}
                >
                    {ACTION_LABELS[name]}
                </button>
            );
        }
        // `merge` cannot be undone, so the first click arms it and the second sends it.
        if (armed) {
            return (
                <span key={name} className="pr-merge-confirm">
                    <button type="button" onClick={() => setArmed(false)}>cancel</button>
                    <button type="button" className="ui-btn ui-btn-fill" onClick={merge}>
                        confirm merge
                    </button>
                </span>
            );
        }
        return (
            <button
                key={name}
                type="button"
                className="ui-btn"
                disabled={reason !== null}
                title={reason ?? actionTip(name, change)}
                onClick={() => setArmed(true)}
            >
                merge
            </button>
        );
    };
    const actions = prActions(change, stack, busy)
        .filter((action) => only === undefined || action.name === only);
    return actions.length > 0 && <div className="change-actions">{actions.map(button)}</div>;
}

/** A link opens GitHub or Slack; a button runs an action. Neither folds the row. */
function ignoresToggle(event: MouseEvent): boolean {
    return event.target instanceof Element && event.target.closest("a, button") !== null;
}

function LineItem({ item }: { item: PrLineItem }) {
    if (item.kind === "current") {
        return (
            <span className="ui-badge" title="Checked out in the session's worktrees">
                current
            </span>
        );
    }
    if (item.kind === "posted" && item.href !== undefined) {
        return (
            <a
                className="ui-badge change-posted"
                href={item.href}
                target="_blank"
                rel="noreferrer"
                title="The review request on Slack"
            >
                Slack
            </a>
        );
    }
    if (item.href === undefined) {
        return <span data-kind={item.kind} data-tone={item.tone}>{item.text}</span>;
    }
    const mark = item.kind === "repo" ? `${item.text} ↗` : item.text;
    return (
        <a
            href={item.href}
            target="_blank"
            rel="noreferrer"
            title={item.title}
            data-kind={item.kind}
            data-tone={item.tone}
        >
            {mark}
        </a>
    );
}

function Detail({ row, actions }: { row: PrTableRow; actions: ActionsProps }) {
    return (
        <div className="pr-detail">
            <dl className="pr-facts">
                {row.detail.map((fact) => (
                    <div key={fact.label} className="pr-fact" data-tone={fact.tone}>
                        <dt>{fact.label}</dt>
                        <dd title={fact.title}>
                            {fact.href === undefined ? (
                                fact.text
                            ) : (
                                <a href={fact.href} target="_blank" rel="noreferrer">
                                    {fact.text}
                                </a>
                            )}
                        </dd>
                    </div>
                ))}
            </dl>
            <ChangeActions {...actions} />
        </div>
    );
}

/** What the plugins that are on add to a row: among its quiet facts, and after them. */
interface RowChips {
    line: UiChip[];
    after: UiChip[];
}

function rowChips(plugins: readonly UiPlugin[], view: SessionView, row: PrTableRow): RowChips {
    const chips: RowChips = { line: [], after: [] };
    for (const plugin of plugins) {
        const added = plugin.prChips?.(view, row.change, row.pr);
        chips.line.push(...(added?.line ?? []));
        chips.after.push(...(added?.after ?? []));
    }
    return chips;
}

/** The marks that close a row's second line; a plugin's badges come before them. */
function isMark(item: PrLineItem): boolean {
    return item.kind === "current" || item.kind === "posted";
}

interface RowProps extends Omit<ActionsProps, "change" | "armed" | "setArmed"> {
    row: PrTableRow;
    chips: RowChips;
    open: boolean;
    onToggle: () => void;
}

function OpenRow({ row, chips, open, onToggle, ...actions }: RowProps) {
    const [armed, setArmed] = useState(false);
    const answer = answeringAction(row.change, actions.stack, actions.busy);
    const shared = { ...actions, change: row.change, armed, setArmed };
    return (
        <div className="pr-block" data-open={open}>
            <div
                className="pr-item"
                data-change={row.change.id}
                data-tone={row.status.tone}
                data-open={open}
                onClick={(event) => {
                    if (!ignoresToggle(event)) {
                        onToggle();
                    }
                }}
            >
                <div className="pr-line1">
                    <span
                        className={`${statusBadge(row.status.tone)} pr-status`}
                        title={row.status.title}
                    >
                        <StatusMark status={row.status} />
                        {row.status.text}
                    </span>
                    <span className="pr-title">
                        <span className="pr-title-text" title={row.title}>{row.title}</span>
                    </span>
                    <span className="pr-line1-end">
                        {row.age !== null && <span className="pr-age">{row.age}</span>}
                        <button
                            type="button"
                            className="pr-chevron"
                            aria-expanded={open}
                            aria-label={open ? "Close the detail" : "Open the detail"}
                            onClick={onToggle}
                        >
                            {open ? "▾" : "▸"}
                        </button>
                    </span>
                </div>
                <div className="pr-line2">
                    {row.line.filter((item) => !isMark(item)).map((item) => (
                        <LineItem key={item.kind} item={item} />
                    ))}
                    <Chips chips={chips.line} />
                    {row.line.filter(isMark).map((item) => (
                        <LineItem key={item.kind} item={item} />
                    ))}
                    <Chips chips={chips.after} />
                </div>
                {row.needsYou !== null && (
                    <div className="pr-needs">
                        <span>{row.needsYou}</span>
                        {answer !== null && (
                            <ChangeActions {...shared} only={answer.name} />
                        )}
                    </div>
                )}
            </div>
            {open && <Detail row={row} actions={shared} />}
        </div>
    );
}

function FinishedRow({ row, chips, open, onToggle, ...actions }: RowProps) {
    const [armed, setArmed] = useState(false);
    const shared = { ...actions, change: row.change, armed, setArmed };
    const repo = row.line.find((item) => item.kind === "repo");
    return (
        <div className="pr-block pr-finished-block" data-open={open}>
            <div
                className="pr-finished"
                data-change={row.change.id}
                onClick={(event) => {
                    if (!ignoresToggle(event)) {
                        onToggle();
                    }
                }}
            >
                <span className="pr-done-mark" data-state={row.ended ?? "merged"} title={
                    row.ended ?? "merged"
                }>
                    {row.ended === "closed" ? "×" : "✓"}
                </span>
                {repo?.href === undefined ? (
                    <span className="pr-repo">{repo?.text ?? row.name}</span>
                ) : (
                    <a className="pr-repo" href={repo.href} target="_blank" rel="noreferrer">
                        {repo.text} ↗
                    </a>
                )}
                <span className="pr-finished-title" title={row.title}>{row.title}</span>
                <Chips chips={chips.after} />
                {row.age !== null && <span className="pr-age">{row.age}</span>}
            </div>
            {open && <Detail row={row} actions={shared} />}
        </div>
    );
}

/** The text of a headline's field while the operator edits it; null while he does not. */
type GroupEdit = { field: "name" | "purpose" | "hold"; text: string } | null;

/**
 * The headline of a group: its name and what it is for, its one status, and the hold. A
 * click on the name or the purpose edits it (Enter saves, Escape leaves it); `hold` asks for
 * the reason. The lead names the groups; the operator may rename them and hold them.
 */
function GroupHead({ dir, bucket, chips, shipping }: {
    dir: string;
    bucket: PrTableGroup;
    chips: UiChip[];
    /** A pull request of the group became merged just now: the conveyor plays once. */
    shipping: boolean;
}) {
    const [edit, setEdit] = useState<GroupEdit>(null);
    const [error, setError] = useState<string | null>(null);
    const { group, status } = bucket;
    if (group === null) {
        return (
            <div className="pr-group-head pr-group-none">
                <span className="pr-group-name">Not in a group</span>
            </div>
        );
    }
    const at = `/sessions/${dir}/groups/${encodeURIComponent(group.id)}`;
    const send = (work: Promise<void>) => {
        setEdit(null);
        work.then(
            () => setError(null),
            (failure: unknown) =>
                setError(failure instanceof Error ? failure.message : String(failure)),
        );
    };
    const save = () => {
        if (edit === null) {
            return;
        }
        const text = edit.text.trim();
        if (edit.field === "hold") {
            if (text !== "") {
                send(sendJson("PUT", `${at}/hold`, { reason: text, by: "operator" }));
            }
            return;
        }
        if (text === group[edit.field] || (edit.field === "name" && text === "")) {
            setEdit(null);
            return;
        }
        send(sendJson("PUT", at, { [edit.field]: text }));
    };
    const field = (name: "name" | "purpose", shown: string, label: string) =>
        edit?.field === name ? (
            <input
                className={`pr-group-input pr-group-${name}`}
                autoFocus
                aria-label={label}
                value={edit.text}
                onChange={(event) => setEdit({ field: name, text: event.target.value })}
                onBlur={save}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        save();
                    } else if (event.key === "Escape") {
                        setEdit(null);
                    }
                }}
            />
        ) : (
            <button
                type="button"
                className={`pr-group-${name}`}
                title={`${label}: click to change it`}
                onClick={() => setEdit({ field: name, text: group[name] })}
            >
                {shown}
            </button>
        );
    const hold = group.hold;
    return (
        <div className="pr-group-head" data-hold={hold !== undefined}>
            <MachineMark kind="conveyor" size={14} motion={shipping ? "run" : undefined} />
            {field("name", group.name, "The group's name")}
            {field(
                "purpose",
                group.purpose === "" ? "what is this for?" : group.purpose,
                "What the group's pull requests are for",
            )}
            <Chips chips={chips} />
            {status !== null && (
                <span
                    className={`${statusBadge(status.tone)} pr-group-status`}
                    title={status.title}
                >
                    <StatusMark status={status} />
                    {status.text}
                </span>
            )}
            {hold !== undefined && (
                <span className="pr-group-hold" title={`Set ${agoText(hold.at, new Date()) ?? ""}`}>
                    {hold.reason} · {hold.by === "operator" ? "you" : hold.by}
                </span>
            )}
            {edit?.field === "hold" ? (
                <input
                    className="pr-group-input pr-group-reason"
                    autoFocus
                    aria-label="Why the group is on hold"
                    placeholder="why? (Enter to hold)"
                    value={edit.text}
                    onChange={(event) => setEdit({ field: "hold", text: event.target.value })}
                    onBlur={() => setEdit(null)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            save();
                        } else if (event.key === "Escape") {
                            setEdit(null);
                        }
                    }}
                />
            ) : (
                <button
                    type="button"
                    className="ui-btn pr-group-action"
                    title={
                        hold === undefined
                            ? "Pause this group: nobody works on it, Spinner does not ping about it"
                            : "End the hold"
                    }
                    onClick={() =>
                        hold === undefined
                            ? setEdit({ field: "hold", text: "" })
                            : send(sendJson("DELETE", `${at}/hold`))
                    }
                >
                    {hold === undefined ? "hold" : "resume"}
                </button>
            )}
            {error !== null && <span className="needs-human pr-group-error">{error}</span>}
        </div>
    );
}

/** The conveyor's one pass (`machines.css`), and a frame's room before the mark is still. */
const SHIP_MS = 1300;

/** The conveyors that play now: at the heads of `groups`, and at the fold line for `left`. */
interface Shipping {
    groups: readonly string[];
    /** A change group left the panel with this merge: its pass plays where the ended count. */
    left: boolean;
}

const NOT_SHIPPING: Shipping = { groups: [], left: false };

/**
 * The groups whose conveyor plays now: those with a pull request that became merged since
 * the panel last drew this session (`merge-moment.ts`). `open` holds the groups that have a
 * head; one that merged and has none plays its pass at the fold line. The pass ends by the
 * clock and not by the animation's end, which never comes with motion off.
 */
function useShipping(view: SessionView, open: readonly string[]): Shipping {
    const [shipping, setShipping] = useState(NOT_SHIPPING);
    const before = useRef<MergeSnapshot | null>(null);
    const timer = useRef<number | undefined>(undefined);
    const heads = useRef(open);
    heads.current = open;
    useEffect(() => {
        const groups = mergedGroups(before.current, view);
        const left = departedGroups(before.current, view, heads.current).length > 0;
        before.current = mergeSnapshot(view);
        if (groups.length === 0) {
            return;
        }
        window.clearTimeout(timer.current);
        setShipping({ groups, left });
        timer.current = window.setTimeout(() => setShipping(NOT_SHIPPING), SHIP_MS);
    }, [view]);
    useEffect(() => () => window.clearTimeout(timer.current), []);
    return shipping;
}

/** What the refresh line says: nothing yet, a round in flight, its end, or why it failed. */
type Refresh =
    | { state: "idle" }
    | { state: "checking" }
    | { state: "checked"; at: Date }
    | { state: "failed"; reason: string };

/**
 * The line above the rows: how many changes sit in each status, how often Spinner reads
 * GitHub, and a button that reads it now. The daemon answers when the round over every
 * session ended; the rows then follow from the events.
 */
function RefreshLine({ summary }: { summary: StatusCount[] }) {
    const [refresh, setRefresh] = useState<Refresh>({ state: "idle" });
    const check = () => {
        setRefresh({ state: "checking" });
        postAgent("/poll", {}).then(
            () => setRefresh({ state: "checked", at: new Date() }),
            (failure: unknown) => setRefresh({
                state: "failed",
                reason: failure instanceof Error ? failure.message : String(failure),
            }),
        );
    };
    let note = "GitHub is read every minute";
    if (refresh.state === "checked") {
        note = `read from GitHub at ${refresh.at.toLocaleTimeString()}`;
    }
    return (
        <div className="pr-refresh ui-toolbar">
            {summary.length > 0 && (
                <p className="pr-summary">
                    {summary.map((item, index) => (
                        // The dot follows its item: a wrapped line then never starts with one.
                        <span key={item.text}>
                            <span data-tone={item.tone}>{item.count} {item.text}</span>
                            {index < summary.length - 1 && (
                                <span className="pr-summary-sep"> · </span>
                            )}
                        </span>
                    ))}
                </p>
            )}
            {refresh.state === "failed" ? (
                <span className="needs-human pr-refresh-note" title={refresh.reason}>
                    {refresh.reason}
                </span>
            ) : (
                <span className="muted pr-refresh-note" title={note}>{note}</span>
            )}
            <button
                type="button"
                className="ui-btn"
                disabled={refresh.state === "checking"}
                title="Read every pull request from GitHub now"
                onClick={check}
            >
                {refresh.state === "checking" ? "reading…" : "refresh"}
            </button>
        </div>
    );
}

export function ChangesRail({
    view, busy, run, revision, focus,
}: ChangesRailProps) {
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [showFinished, setShowFinished] = useState(false);
    const [showAllFinished, setShowAllFinished] = useState(false);
    const list = useRef<HTMLDivElement | null>(null);
    const plugins = usePluginsOn();
    const dir = view.summary.dir;
    const now = new Date();
    const rows = prTableRows(view, now);
    const groups = prTableGroups(view, now);
    const shipping = useShipping(view, groups.map((bucket) => bucket.key));
    const summary = prSummary(rows.open);
    const cut = finishedCut(rows.finished);
    // A headline is drawn once the session has a group; before that the list is flat.
    const headed = (view.groups ?? []).length > 0;
    // No row starts open: the row itself says why it needs the operator.
    const [openRow, setOpenRow] = useState<string | null>(null);
    const focused = focus === undefined
        ? undefined
        : (view.changes ?? []).find((change) => change.id === focus.change);
    useEffect(() => {
        if (focused === undefined) {
            return;
        }
        if (isFinished(focused)) {
            setShowFinished(true);
            const inPreview = cut.preview.some((row) => row.change.id === focused.id);
            if (!inPreview) {
                setShowAllFinished(true);
            }
        }
        const first = [...rows.open, ...rows.finished].find((row) => row.change.id === focused.id);
        setOpenRow(first?.key ?? null);
        // After the fold opens: the rows of a finished change mount with it.
        requestAnimationFrame(() => {
            const row = list.current?.querySelector(`[data-change="${focused.id}"]`);
            row?.scrollIntoView({ block: "start", behavior: "smooth" });
        });
    }, [focus?.seq]);
    const shared = {
        dir,
        stack: hasStack(view),
        busy,
        run,
        onDialog: setDialog,
    };
    const openRowView = (row: PrTableRow) => (
        <OpenRow
            key={row.key}
            row={row}
            chips={rowChips(plugins, view, row)}
            open={openRow === row.key}
            onToggle={() => setOpenRow(openRow === row.key ? null : row.key)}
            {...shared}
        />
    );
    const finishedRows = showAllFinished ? cut.all : cut.preview;
    const close = () => setDialog(null);
    return (
        <div className="changes-rail" aria-label="Pull requests" ref={list}>
            <PrsSections view={view} />
            {rows.open.length === 0 && rows.finished.length === 0 && (
                <p className="ui-empty">No change yet. Tell the agent what to build.</p>
            )}
            {rows.open.length + rows.finished.length > 0 && <RefreshLine summary={summary} />}
            {groups.map((bucket) => (
                <div key={bucket.key} className="pr-group ui-group">
                    {headed && (
                        <GroupHead
                            dir={dir}
                            bucket={bucket}
                            shipping={shipping.groups.includes(bucket.key)}
                            chips={plugins.flatMap((plugin) =>
                                plugin.groupChips?.(view, bucket.key) ?? [],
                            )}
                        />
                    )}
                    {bucket.rows.map(openRowView)}
                </div>
            ))}
            {rows.finished.length > 0 && (
                <button
                    type="button"
                    className="changes-finished-toggle"
                    aria-expanded={showFinished}
                    onClick={() => setShowFinished(!showFinished)}
                >
                    {showFinished ? "▾" : "▸"} {finishedLine(rows.finished)}
                    {shipping.left && <MachineMark kind="conveyor" size={12} motion="run" />}
                </button>
            )}
            {showFinished && finishedRows.map((row) => (
                <FinishedRow
                    key={row.key}
                    row={row}
                    chips={rowChips(plugins, view, row)}
                    open={openRow === row.key}
                    onToggle={() => setOpenRow(openRow === row.key ? null : row.key)}
                    {...shared}
                />
            ))}
            {showFinished && !showAllFinished && cut.rest > 0 && (
                <button
                    type="button"
                    className="pr-show-all"
                    onClick={() => setShowAllFinished(true)}
                >
                    show all {rows.finished.length}
                </button>
            )}
            {dialog?.kind === "post" && (
                <PostDialog
                    dir={dir}
                    change={dialog.change}
                    revision={revision}
                    run={run}
                    close={close}
                />
            )}
            {dialog?.kind === "approve" && (
                <ApproveDialog
                    dir={dir}
                    change={dialog.change}
                    revision={revision}
                    run={run}
                    close={close}
                />
            )}
        </div>
    );
}
