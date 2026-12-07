// `Environments`, under the binding in the AWS section of a project's page. Each
// environment of the project's `aws:` block is one row: its cloud stack's state, the last
// apply, its outputs, a plan that waits with `Review`, and `Plan`. What it shows first is
// the plugin's last record, with its time; the live read from AWS runs when he opens the
// page or presses `Refresh`, never on a timer. `Review` brings him to the base's approval
// on this page: the plugin draws no approval of its own. Every button that acts names the
// profile and the account.
import { useEffect, useState } from "react";

import type { ApprovalView, Job, PluginJson } from "@spinner/protocol";
import {
    StateMark, pluginProjectGet, pluginProjectPost, reviewApproval,
} from "@spinner/ui/plugin-kit";

import { AWS_ID, type AwsBinding } from "../protocol/aws.ts";
import {
    environments_of, type AwsEnvironmentView, type AwsEnvironments as Listed, type AwsOutput,
    type AwsPlan,
} from "../protocol/plans.ts";
import {
    activeLine, applyLine, endedWords, planLabel, shortTime, stackLine,
} from "./aws.ts";

/** How often the section reads the plugin's record while a plan or an apply moves. */
const FOLLOW_MS = 1_500;
/** How long it goes on reading after an approval was answered. */
const SETTLE_MS = 10_000;

function sentence(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

export function AwsEnvironments({ name, binding, signInEnded, jobs, approvals }: {
    name: string;
    binding: AwsBinding;
    /**
     * True while the sign-in of the project's profile has ended. The row above says so and
     * has the button, so AWS is not asked here and its refusal is not said a second time.
     */
    signInEnded: boolean;
    jobs: Readonly<Record<string, Job>>;
    approvals: readonly ApprovalView[];
}) {
    const [listed, setListed] = useState<Listed | null>(null);
    const [reading, setReading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const show = (body: PluginJson) => {
        const read = environments_of(body);
        if (read !== null) {
            setListed(read);
        }
    };
    const failed = (failure: unknown) => setError(sentence(failure));
    const refresh = () => {
        setReading(true);
        pluginProjectPost(AWS_ID, name, "environments/refresh", {}).then(show, failed)
            .finally(() => setReading(false));
    };
    // The record first, then the live read: once per visit of the page and per binding,
    // and again when an ended sign-in is live again.
    useEffect(() => {
        const abort = new AbortController();
        pluginProjectGet(AWS_ID, name, "environments", abort.signal).then(show, (failure) => {
            if (!abort.signal.aborted) {
                failed(failure);
            }
        });
        if (!signInEnded) {
            refresh();
        }
        return () => abort.abort();
    }, [name, binding.profile, binding.account, signInEnded]);
    // A job of the plugin that ended, or an approval that came or went, changed a record.
    const own = Object.values(jobs).filter((job) =>
        job.plugin?.id === AWS_ID && job.plugin.project === name);
    const ended = own.filter((job) => job.state !== "running").length;
    const running = own.some((job) => job.state === "running");
    const waiting = approvals.map((approval) => approval.id).join(" ");
    // An answer reaches the plugin a moment after the approval left the list: the record
    // is read again for a while after the list changed.
    const [answered, setAnswered] = useState(false);
    useEffect(() => {
        pluginProjectGet(AWS_ID, name, "environments").then(show, failed);
        setAnswered(true);
        const timer = setTimeout(() => setAnswered(false), SETTLE_MS);
        return () => clearTimeout(timer);
    }, [ended, waiting]);
    // While a plan is made or applied, the record moves with the job and the cloud stack's
    // events. This reads the plugin's store, never AWS, and stops when nothing moves.
    const moving = running || answered || (listed?.environments ?? []).some((environment) =>
        environment.active !== undefined && environment.active.state !== "waiting");
    useEffect(() => {
        if (!moving) {
            return;
        }
        const timer = setInterval(() => {
            pluginProjectGet(AWS_ID, name, "environments").then(show, failed);
        }, FOLLOW_MS);
        return () => clearInterval(timer);
    }, [moving]);
    const plan = (environment: string) => {
        setError(null);
        pluginProjectPost(AWS_ID, name, "plan", { environment }).then(
            () => pluginProjectGet(AWS_ID, name, "environments").then(show, failed),
            failed,
        );
    };
    if (listed === null) {
        return error === null ? null : (
            <div className="aws-row"><p className="aws-fail" role="alert">{error}</p></div>
        );
    }
    return (
        <div className="aws-row" aria-label="Environments">
            <div className="aws-envs-head">
                <h4 className="ui-label">Environments</h4>
                <button type="button" className="ui-btn" disabled={reading} onClick={refresh}>
                    {reading ? "Reading AWS…" : "Refresh"}
                </button>
            </div>
            {listed.problems.length > 0 && (
                <ul className="aws-problems" role="alert">
                    {listed.problems.map((problem) => <li key={problem}>{problem}</li>)}
                </ul>
            )}
            {!signInEnded && listed.live_problem !== "" && (
                <p className="aws-state" role="alert">
                    <StateMark state="seen" />
                    <span>{listed.live_problem}</span>
                </p>
            )}
            {listed.problems.length === 0 && listed.template === null && (
                <p className="aws-note">
                    The project file names no infrastructure file yet. Add{" "}
                    <code>aws.template</code> with the repo and the path of the CloudFormation
                    template; then a plan can be asked for.
                </p>
            )}
            {listed.environments.map((environment) => (
                <Environment
                    key={environment.name}
                    environment={environment}
                    binding={binding}
                    canPlan={listed.template !== null}
                    onPlan={() => plan(environment.name)}
                />
            ))}
            {error !== null && <p className="aws-fail" role="alert">{error}</p>}
        </div>
    );
}

function Environment({ environment, binding, canPlan, onPlan }: {
    environment: AwsEnvironmentView;
    binding: AwsBinding;
    canPlan: boolean;
    onPlan: () => void;
}) {
    const { name, read, active, last_apply: lastApply, last_plan: lastPlan } = environment;
    const stack = stackLine(read, active?.state === "applying");
    const outputs = read?.outputs ?? [];
    return (
        <section className="aws-env ui-card" aria-label={name} data-env={name}>
            <header className="aws-env-head">
                <strong>{name}</strong>
                {environment.protected && <span className="ui-badge">protected</span>}
                <span className="aws-mono">{environment.stack}</span>
                <span className="aws-state" data-stack={read?.state ?? "unread"}>
                    {stack.mark !== null && <StateMark state={stack.mark} />}
                    <span>{stack.words}</span>
                </span>
                {stack.detail !== "" && <span className="aws-note aws-mono">{stack.detail}</span>}
                {read !== undefined && (
                    <span className="aws-note aws-env-time">read {shortTime(read.time)}</span>
                )}
            </header>
            {active !== undefined && <Active plan={active} />}
            {lastApply !== undefined && <LastApply plan={lastApply} />}
            {lastPlan !== undefined && (
                <p className="aws-state aws-last-plan" data-last-plan={lastPlan.state}>
                    {(lastPlan.state === "refused" || lastPlan.state === "failed") && (
                        <StateMark state="seen" title="This plan did not go on" />
                    )}
                    <span>
                        Last plan {lastPlan.id}: {endedWords(lastPlan)}
                        {lastPlan.detail === "" ? "." : `. ${lastPlan.detail}`}
                    </span>
                </p>
            )}
            {outputs.length > 0 && <Outputs outputs={outputs} />}
            <div className="aws-actions">
                <button
                    type="button"
                    className="ui-btn"
                    // A plan that waits does not hold the button: a new plan replaces it.
                    disabled={!canPlan || (active !== undefined && active.state !== "waiting")}
                    onClick={onPlan}
                >
                    {planLabel(name, binding)}
                </button>
            </div>
        </section>
    );
}

function Active({ plan }: { plan: AwsPlan }) {
    const line = activeLine(plan);
    return (
        <>
            <p className="aws-state" data-plan={plan.state}>
                <StateMark state={line.mark} />
                <span>{line.words}</span>
                {line.review !== "" && (
                    <button
                        type="button"
                        className="ui-btn"
                        onClick={() => reviewApproval(line.review)}
                    >
                        Review
                    </button>
                )}
            </p>
            {line.events.length > 0 && (
                <ol className="aws-events" aria-label="The cloud stack's events">
                    {line.events.map((event, index) => <li key={`${index}-${event}`}>{event}</li>)}
                </ol>
            )}
        </>
    );
}

function LastApply({ plan }: { plan: AwsPlan }) {
    const failed = plan.state === "failed";
    return (
        <>
            <p className="aws-state" data-last-apply={plan.state}>
                Last apply {failed ? "failed" : "ok"}: {applyLine(plan)}
            </p>
            {failed && plan.reasons.length === 0 && plan.detail !== "" && (
                <p className="aws-fail">{plan.detail}</p>
            )}
            {failed && plan.reasons.length > 0 && (
                <ul className="aws-problems" aria-label="Why it failed">
                    {plan.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                </ul>
            )}
        </>
    );
}

function Outputs({ outputs }: { outputs: readonly AwsOutput[] }) {
    return (
        <dl className="aws-facts aws-outputs" aria-label="Outputs">
            {outputs.map((output) => (
                <div key={output.key}>
                    <dt>{output.key}</dt>
                    <dd className="aws-mono">
                        {output.hidden
                            ? <span className="aws-note">hidden: it looks like a secret</span>
                            : output.value}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
