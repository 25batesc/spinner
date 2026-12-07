// The group `AWS` of a session's Services panel, under the session's own services: what is
// live in the account its project is bound to. It only shows: there is no start, no stop
// and no delete here, because a change goes through a plan. Every line of AWS data stands
// under the head, which names the profile, the account and the region. A session without
// a project, and one whose project is not bound, show nothing: the bind is on the
// project's page. The group reads when it comes into sight and on `Refresh`, and again
// every minute at most while it is in sight; the dock keeps a covered panel mounted, so
// the group looks whether it is in sight and asks nothing while it is not.
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PluginJson } from "@spinner/protocol";
import {
    StateMark, fetchProjects, pluginProjectGet, pluginProjectPost, startCheckFix,
    type UiServicesSectionProps,
} from "@spinner/ui/plugin-kit";

import { AWS_ID, project_aws, type ProjectAws } from "../protocol/aws.ts";
import {
    live_of, type AwsLive, type AwsLiveEnvironment, type AwsLiveKind,
} from "../protocol/live.ts";
import "./aws.css";
import { fixLine } from "./aws.ts";
import { RepairOf } from "./AwsProject.tsx";
import {
    POLL_MS, ROWS_FOLDED, ageWords, checkLine, emptyHead, environmentLine, folded, itemRow,
    kindHead, kindParts, problemLine, resourceRow, whereLine, type LiveRow, type StateLine,
} from "./live.ts";

/** How often the head's age is drawn again, and the time for a read is looked at. */
const TICK_MS = 10_000;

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
    const [reading, setReading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [open, setOpen] = useState<readonly string[]>([]);
    const [fix, setFix] = useState<string | null>(null);
    const asked = useRef({ at: 0, running: false });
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
        }
    };
    /** One ask at a time. `fresh` is his `Refresh`; else the binding is looked up first. */
    const look = (fresh: boolean) => {
        if (asked.current.running) {
            return;
        }
        asked.current = { at: Date.now(), running: true };
        const { signal } = gone.current;
        const read = fresh
            ? pluginProjectPost(AWS_ID, project, "live/refresh", {}).then(show)
            : fetchProjects(signal).then((projects) => {
                const slice = projects.find((entry) => entry.name === project)?.plugins?.[AWS_ID];
                const binding = project_aws(slice);
                setBound(binding);
                if (binding === null) {
                    setLive(null);
                    return undefined;
                }
                setReading(true);
                return pluginProjectGet(AWS_ID, project, "live", signal).then(show);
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
        });
    };
    useEffect(() => {
        if (!inSight) {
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
                        <Lists live={live} open={open} onToggle={toggle} />
                    )}
                    {error !== null && <p className="aws-fail" role="alert">{error}</p>}
                </section>
            )}
        </div>
    );
}

/** The two parts under the head: what Spinner made, and what else is in the account. */
function Lists({ live, open, onToggle }: {
    live: AwsLive;
    open: readonly string[];
    onToggle: (key: string) => void;
}) {
    return (
        <>
            <p className="aws-live-quiet">{whereLine(live.region)}</p>
            {live.environments.length > 0 && <h4 className="ui-label">Made by Spinner</h4>}
            {live.environments.map((environment) => (
                <Environment
                    key={environment.name}
                    environment={environment}
                    open={open.includes(`env ${environment.name}`)}
                    onToggle={() => onToggle(`env ${environment.name}`)}
                />
            ))}
            <h4 className="ui-label">Also in this account</h4>
            <Kinds kinds={live.kinds} open={open} onToggle={onToggle} />
        </>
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

/** One list under its head: the base's table, so a row is a service row's height and type. */
function Rows({ label, head, rows, note, open, onToggle }: {
    label: string;
    head: ReactNode;
    rows: readonly LiveRow[];
    /** A line under the rows: why the list could not be read; empty when it was. */
    note: string;
    open: boolean;
    onToggle: () => void;
}) {
    const { shown, more } = folded(rows, open);
    return (
        <table className="ui-table aws-live-rows" aria-label={label}>
            <colgroup>
                <col className="aws-live-col-name" />
                <col className="aws-live-col-state" />
                <col />
            </colgroup>
            <thead>
                <tr><th colSpan={3}>{head}</th></tr>
            </thead>
            <tbody>
                {shown.map((row) => (
                    <tr key={row.key}>
                        <td className="aws-live-name" title={row.nameTitle}>{row.name}</td>
                        <td className="aws-live-status"><State state={row.state} /></td>
                        <td className="aws-live-detail" title={row.detail}>{row.detail}</td>
                    </tr>
                ))}
                {rows.length > ROWS_FOLDED && (
                    <tr>
                        <td colSpan={3}>
                            <button
                                type="button" className="ui-link aws-live-more"
                                onClick={onToggle}
                            >
                                {more > 0 ? `${more} more` : "show fewer"}
                            </button>
                        </td>
                    </tr>
                )}
                {note !== "" && (
                    <tr><td colSpan={3} className="aws-live-quiet">{note}</td></tr>
                )}
            </tbody>
        </table>
    );
}

function Environment({ environment, open, onToggle }: {
    environment: AwsLiveEnvironment;
    open: boolean;
    onToggle: () => void;
}) {
    const line = environmentLine(environment);
    if (line.none) {
        return (
            <p className="aws-live-quiet" data-env={environment.name}>
                {environment.name}: no cloud stack yet ({environment.stack})
            </p>
        );
    }
    const head = (
        <span className="aws-live-env" data-env={environment.name}>
            <span>{environment.name}</span>
            <span className="aws-live-raw">{environment.stack}</span>
            <State state={line.state} />
        </span>
    );
    return (
        <Rows
            label={`Environment ${environment.name}`}
            head={head}
            rows={environment.resources.map(resourceRow)}
            note={line.problem === "" ? "" : problemLine(line.problem)}
            open={open}
            onToggle={onToggle}
        />
    );
}

function Kinds({ kinds, open, onToggle }: {
    kinds: readonly AwsLiveKind[];
    open: readonly string[];
    onToggle: (key: string) => void;
}) {
    const { shown, empty } = kindParts(kinds);
    return (
        <>
            {shown.map((kind) => (
                <Rows
                    key={kind.id}
                    label={kind.label}
                    head={kindHead(kind)}
                    rows={kind.items.map(itemRow)}
                    note={kind.problem === "" ? "" : problemLine(kind.problem)}
                    open={open.includes(kind.id)}
                    onToggle={() => onToggle(kind.id)}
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
