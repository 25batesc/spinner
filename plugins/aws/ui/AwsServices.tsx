// The group `AWS` of a session's Services panel, under the session's own services: what
// matters for the session's project in the account it is bound to. By default that is
// what needs a look, one row per environment and the things he pinned; the whole account
// is behind one closed line at the foot, and is read only while that line is open. The
// group only shows: there is no start, no stop and no delete here, because a change goes
// through a plan. Every line of AWS data stands under the head, which names the profile,
// the account and the region. A session without a project, and one whose project is not
// bound, show nothing: the bind is on the project's page. The group reads when it comes
// into sight and on `Refresh`, and again every minute at most while it is in sight; the
// dock keeps a covered panel mounted, so the group looks whether it is in sight and asks
// nothing while it is not.
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PluginJson } from "@spinner/protocol";
import {
    StateMark, fetchProjects, pluginProjectDelete, pluginProjectGet, pluginProjectPost,
    startCheckFix, type UiServicesSectionProps,
} from "@spinner/ui/plugin-kit";

import { AWS_ID, project_aws, type ProjectAws } from "../protocol/aws.ts";
import {
    live_of, type AwsLive, type AwsLiveAll, type AwsLiveKind, type AwsPin,
} from "../protocol/live.ts";
import "./aws.css";
import { fixLine } from "./aws.ts";
import { RepairOf } from "./AwsProject.tsx";
import {
    POLL_MS, ROWS_FOLDED, ageWords, checkLine, emptyHead, everythingHead, folded, groupParts,
    isPinned, itemRow, kindHead, kindParts, pinLabel, problemLine, whereLine,
    type EnvironmentRow, type LiveRow, type PinnedRow, type StateLine,
} from "./live.ts";

/** How often the head's age is drawn again, and the time for a read is looked at. */
const TICK_MS = 10_000;

type PinKey = Pick<AwsPin, "kind" | "id">;

function sentence(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

export function AwsServices({ view, jobs }: UiServicesSectionProps) {
    const { project } = view.summary.session;
    // A group per project: what was read of one account never stands under another's head.
    return project === undefined ? null : <Group key={project} project={project} jobs={jobs} />;
}

function Group({ project, jobs }: { project: string } & Pick<UiServicesSectionProps, "jobs">) {
    const anchor = useRef<HTMLDivElement>(null);
    const [inSight, setInSight] = useState(false);
    /** The binding as the project's row has it; null while not bound or not known. */
    const [bound, setBound] = useState<ProjectAws | null>(null);
    const [live, setLive] = useState<AwsLive | null>(null);
    /** The whole account as last read, while its line is open. */
    const [all, setAll] = useState<AwsLiveAll | null>(null);
    const [allOpen, setAllOpen] = useState(false);
    const [reading, setReading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [open, setOpen] = useState<readonly string[]>([]);
    const [fix, setFix] = useState<string | null>(null);
    // `all` is what the timer's read asks for: the timer keeps the `look` of its start.
    // `again` is an ask that came while another ran, and runs when that one ends.
    const asked = useRef({ at: 0, running: false, again: false, all: false });
    // What a read that is under way is stopped with when the group leaves the page. Each
    // mount has its own, so that a second mount of the same group can still ask.
    const gone = useRef(new AbortController());
    useEffect(() => {
        const abort = new AbortController();
        gone.current = abort;
        return () => abort.abort();
    }, []);
    useEffect(() => {
        const node = anchor.current;
        if (node === null) {
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            setInSight(entries.some((entry) => entry.isIntersecting));
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    const show = (body: PluginJson) => {
        const read = live_of(body);
        setLive(read);
        if (read === null) {
            setBound(null);
        } else if (read.all !== null) {
            setAll(read.all);
        }
    };
    /**
     * One ask at a time, for what is on screen: the default view, and the whole account
     * while its line is open. `fresh` is his `Refresh`; else the binding is looked up first.
     */
    const look = (fresh: boolean) => {
        if (asked.current.running) {
            asked.current.again = true;
            return;
        }
        const whole = asked.current.all;
        asked.current = { at: Date.now(), running: true, again: false, all: whole };
        const { signal } = gone.current;
        const read = fresh
            ? pluginProjectPost(AWS_ID, project, "live/refresh", { all: whole }).then(show)
            : fetchProjects(signal).then((projects) => {
                const slice = projects.find((entry) => entry.name === project)?.plugins?.[AWS_ID];
                const binding = project_aws(slice);
                setBound(binding);
                if (binding === null) {
                    setLive(null);
                    return undefined;
                }
                setReading(true);
                return pluginProjectGet(AWS_ID, project, whole ? "live/all" : "live", signal)
                    .then(show);
            });
        setReading(fresh);
        setError(null);
        read.catch((failure: unknown) => {
            if (!signal.aborted) {
                setError(sentence(failure));
            }
        }).finally(() => {
            asked.current.running = false;
            setReading(false);
            setNow(Date.now());
            if (asked.current.again && !signal.aborted) {
                look(false);
            }
        });
    };
    useEffect(() => {
        if (!inSight) {
            // A visit ends when the group leaves the sight: the whole account is closed
            // at the next one, and nothing of it is asked for until he opens it again.
            asked.current.all = false;
            setAllOpen(false);
            setAll(null);
            return;
        }
        look(false);
        const timer = setInterval(() => {
            setNow(Date.now());
            if (Date.now() - asked.current.at >= POLL_MS) {
                look(false);
            }
        }, TICK_MS);
        return () => clearInterval(timer);
    }, [inSight]);
    // The repair he started here: its log shows while it runs, and AWS is read when it ends.
    const fixJob = fix === null ? undefined : jobs[fix];
    const fixState = fixJob?.state;
    useEffect(() => {
        if (fixState === "ok") {
            look(false);
        } else if (fixState === "failed") {
            setError(fixJob?.error ?? "The sign-in failed.");
        }
    }, [fix, fixState]);
    const head = live ?? bound;
    const check = live === null ? null : checkLine(live);
    const toggle = (key: string) => {
        setOpen(open.includes(key) ? open.filter((entry) => entry !== key) : [...open, key]);
    };
    /** Opens or closes the whole account. Closed, nothing of it is kept or asked for. */
    const toggleAll = () => {
        asked.current.all = !allOpen;
        setAllOpen(!allOpen);
        setAll(null);
        if (!allOpen) {
            look(false);
        }
    };
    /** A pin or an unpin: the daemon answers the default view with the change. */
    const pinned = (change: Promise<PluginJson>) => {
        setError(null);
        change.then(show, (failure: unknown) => setError(sentence(failure)));
    };
    const pins: Pins = {
        pinned: live?.pinned ?? [],
        onPin: ({ kind, id }) => pinned(pluginProjectPost(AWS_ID, project, "pins", { kind, id })),
        onUnpin: ({ kind, id }) => pinned(pluginProjectDelete(
            AWS_ID, project, `pins/${kind}/${encodeURIComponent(id)}`,
        )),
    };
    // The wrapper is there before anything is known, so that it can be seen coming into
    // sight; for a project that is not bound it stays empty and has no height.
    return (
        <div ref={anchor} className="aws-live-anchor">
            {head !== null && (
                <section className="aws-live" aria-label="AWS" aria-busy={reading}>
                    <header className="aws-live-head">
                        <h3 className="ui-label">AWS</h3>
                        <span className="aws-mono" title={`The profile ${head.profile}`}>
                            {head.profile}
                        </span>
                        <strong className="aws-mono" title={`The account ${head.account}`}>
                            {head.account}
                        </strong>
                        <span className="aws-mono" title={`The region ${head.region}`}>
                            {head.region}
                        </span>
                        <span className="aws-live-age">
                            {reading && <StateMark state="working" title="Reading AWS" />}
                            {live === null ? "" : ageWords(live.time, now)}
                        </span>
                        <button
                            type="button" className="ui-btn" disabled={reading}
                            onClick={() => look(true)}
                        >
                            Refresh
                        </button>
                    </header>
                    {live === null && error === null && (
                        <p className="aws-live-quiet">Reading AWS…</p>
                    )}
                    {live !== null && check !== null && (
                        <div className="aws-live-check" data-sign-in={live.sign_in.state}>
                            <p
                                className="aws-state"
                                role={live.sign_in.state === "mismatch" ? "alert" : undefined}
                            >
                                <StateMark state={check.mark} />
                                <span>{check.words}</span>
                            </p>
                            {check.detail !== "" && <p className="aws-note">{check.detail}</p>}
                            {check.repair !== null && (
                                <RepairOf
                                    repair={check.repair}
                                    busy={reading}
                                    log={fixState === "running" ? fixJob?.log ?? [] : null}
                                    onRepair={() => {
                                        startCheckFix(project, fixLine(false)).then(
                                            (job) => setFix(job.id),
                                            (failure: unknown) => setError(sentence(failure)),
                                        );
                                    }}
                                />
                            )}
                        </div>
                    )}
                    {live !== null && check === null && (
                        <>
                            <Relevant live={live} open={open} onToggle={toggle} pins={pins} />
                            <Fold open={allOpen} onToggle={toggleAll} controls="aws-live-all">
                                {everythingHead(allOpen ? all : null)}
                            </Fold>
                            {allOpen && (
                                <div id="aws-live-all" className="aws-live-all">
                                    {all === null && error === null && (
                                        <p className="aws-live-quiet">Reading the account…</p>
                                    )}
                                    {all !== null && (
                                        <Everything
                                            all={all} region={live.region} open={open}
                                            onToggle={toggle} pins={pins}
                                        />
                                    )}
                                </div>
                            )}
                        </>
                    )}
                    {error !== null && <p className="aws-fail" role="alert">{error}</p>}
                </section>
            )}
        </div>
    );
}

/** The project's pins, and what the control of a row does. */
interface Pins {
    pinned: readonly PinKey[];
    onPin: (thing: PinKey) => void;
    onUnpin: (thing: PinKey) => void;
}

/** A line that opens what stands under it: a chevron and its words, one button. */
function Fold({ open, onToggle, controls, children }: {
    open: boolean;
    onToggle: () => void;
    controls?: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button" className="aws-live-fold" aria-expanded={open} aria-controls={controls}
            onClick={onToggle}
        >
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" />
            </svg>
            {children}
        </button>
    );
}

/**
 * The control of a row: an icon button whose name says what it does to which thing. The
 * pin is filled while the thing is pinned.
 */
function PinControl({ thing, name, pins }: { thing: PinKey; name: string; pins: Pins }) {
    const pinned = isPinned(pins.pinned, thing.kind, thing.id);
    const label = pinLabel(name, pinned);
    return (
        <button
            type="button" className="ui-btn ui-btn-icon" aria-label={label} title={label}
            onClick={() => (pinned ? pins.onUnpin(thing) : pins.onPin(thing))}
        >
            <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
                <path
                    d="M5 1.5h4l-.6 4 2.1 2.5h-7L5.6 5.5 5 1.5ZM7 8v4.5"
                    fill={pinned ? "currentColor" : "none"} stroke="currentColor"
                    strokeLinejoin="round" strokeLinecap="round"
                />
            </svg>
        </button>
    );
}

/** A state: its mark when it is not the good one, plain words, and AWS's own word beside. */
function State({ state }: { state: StateLine }) {
    if (state.words === "") {
        return null;
    }
    return (
        <span className="aws-live-state" title={state.raw === "" ? state.words : state.raw}>
            {state.mark !== null && <StateMark state={state.mark} title={state.words} />}
            <span>{state.words}</span>
            {state.raw !== "" && <span className="aws-live-raw">{state.raw}</span>}
        </span>
    );
}

/** One row of a list: a name, a state, one detail, and the row's control when it has one. */
function Row({ name, title, state, detail, act, sub }: {
    name: ReactNode;
    title: string;
    state: StateLine;
    detail: string;
    act?: ReactNode;
    /** True for a resource under its environment's row. */
    sub?: boolean;
}) {
    return (
        <tr className={sub === true ? "aws-live-sub" : undefined}>
            <td className="aws-live-name" title={title}>{name}</td>
            <td className="aws-live-status"><State state={state} /></td>
            <td className="aws-live-detail" title={detail}>{detail}</td>
            <td className="aws-live-act">{act}</td>
        </tr>
    );
}

/** One list under its head: the base's table, so a row is a service row's height and type. */
function Table({ label, head, children }: {
    label: string;
    head: ReactNode;
    children: ReactNode;
}) {
    return (
        <table className="ui-table aws-live-rows" aria-label={label}>
            <colgroup>
                <col className="aws-live-col-name" />
                <col className="aws-live-col-state" />
                <col />
                <col className="aws-live-col-act" />
            </colgroup>
            <thead>
                <tr><th colSpan={4}>{head}</th></tr>
            </thead>
            <tbody>{children}</tbody>
        </table>
    );
}

/** The line that opens a list longer than `ROWS_FOLDED`, and closes it again. */
function More({ count, more, onToggle }: { count: number; more: number; onToggle: () => void }) {
    if (count <= ROWS_FOLDED) {
        return null;
    }
    return (
        <tr>
            <td colSpan={4}>
                <button type="button" className="ui-link aws-live-more" onClick={onToggle}>
                    {more > 0 ? `${more} more` : "show fewer"}
                </button>
            </td>
        </tr>
    );
}

/**
 * One environment: its row, and under it the resources of its cloud stack while it is
 * open. An environment without a cloud stack has nothing to open.
 */
function Environment({ row, open, onToggle }: {
    row: EnvironmentRow;
    open: readonly string[];
    onToggle: (key: string) => void;
}) {
    const key = `env ${row.name}`;
    const isOpen = open.includes(key);
    const { shown, more } = folded(row.resources, open.includes(`${key} all`));
    const guard = row.protected && <span className="aws-live-word">protected</span>;
    // A row with nothing to open has no chevron; its name stands where the others' do.
    const name = row.resources.length === 0
        ? <span className="aws-live-env aws-live-flat" data-env={row.name}>{row.name}{guard}</span>
        : (
            <span className="aws-live-env" data-env={row.name}>
                <Fold open={isOpen} onToggle={() => onToggle(key)}>{row.name}</Fold>
                {guard}
            </span>
        );
    return (
        <>
            <Row name={name} title={row.stack} state={row.state} detail={row.detail} />
            {isOpen && shown.map((resource) => (
                <Row
                    key={resource.key} sub name={resource.name} title={resource.nameTitle}
                    state={resource.state} detail={resource.detail}
                />
            ))}
            {isOpen && (
                <More
                    count={row.resources.length} more={more}
                    onToggle={() => onToggle(`${key} all`)}
                />
            )}
        </>
    );
}

function Pinned({ row, pins }: { row: PinnedRow; pins: Pins }) {
    const name = <>{row.name} <span className="aws-live-word">{row.word}</span></>;
    return (
        <Row
            name={name} title={row.nameTitle} state={row.state} detail={row.detail}
            act={<PinControl thing={row.pin} name={row.name} pins={pins} />}
        />
    );
}

/** The default view: what needs a look, the environments, the pinned things. */
function Relevant({ live, open, onToggle, pins }: {
    live: AwsLive;
    open: readonly string[];
    onToggle: (key: string) => void;
    pins: Pins;
}) {
    const { needs, environments, pinned } = groupParts(live);
    const environment = (row: EnvironmentRow) => (
        <Environment key={row.name} row={row} open={open} onToggle={onToggle} />
    );
    const pin = (row: PinnedRow) => <Pinned key={row.key} row={row} pins={pins} />;
    return (
        <>
            {needs.environments.length + needs.pinned.length > 0 && (
                <Table label="Needs a look" head="Needs a look">
                    {needs.environments.map(environment)}
                    {needs.pinned.map(pin)}
                </Table>
            )}
            {environments.length > 0 && (
                <Table label="Environments" head="Environments">
                    {environments.map(environment)}
                </Table>
            )}
            {pinned.length > 0 && (
                <Table label="Pinned" head="Pinned">{pinned.map(pin)}</Table>
            )}
        </>
    );
}

/** The whole account, folded by kind; each row has the control that pins it. */
function Everything({ all, region, open, onToggle, pins }: {
    all: AwsLiveAll;
    region: string;
    open: readonly string[];
    onToggle: (key: string) => void;
    pins: Pins;
}) {
    const { shown, empty } = kindParts(all.kinds);
    return (
        <>
            <p className="aws-live-quiet">{whereLine(region)}</p>
            {shown.map((kind) => (
                <Kind
                    key={kind.id} kind={kind} open={open.includes(kind.id)}
                    onToggle={() => onToggle(kind.id)} pins={pins}
                />
            ))}
            {empty.length > 0 && (
                <details className="aws-live-none">
                    <summary>{emptyHead(empty)}</summary>
                    <p>{empty.join(", ")}</p>
                </details>
            )}
        </>
    );
}

function Kind({ kind, open, onToggle, pins }: {
    kind: AwsLiveKind;
    open: boolean;
    onToggle: () => void;
    pins: Pins;
}) {
    const rows: LiveRow[] = kind.items.map(itemRow);
    const { shown, more } = folded(rows, open);
    return (
        <Table label={kind.label} head={kindHead(kind)}>
            {shown.map((row) => (
                <Row
                    key={row.key} name={row.name} title={row.nameTitle} state={row.state}
                    detail={row.detail}
                    act={<PinControl thing={{ kind: kind.id, id: row.key }} name={row.name}
                        pins={pins} />}
                />
            ))}
            <More count={rows.length} more={more} onToggle={onToggle} />
            {kind.problem !== "" && (
                <tr>
                    <td colSpan={4} className="aws-live-quiet">{problemLine(kind.problem)}</td>
                </tr>
            )}
        </Table>
    );
}
