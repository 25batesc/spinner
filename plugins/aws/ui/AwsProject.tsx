// The section `AWS` of a project's page. It has three faces: the CLI is not installed; the
// project is not bound; the project is bound. Binding is two screens on purpose: the
// operator chooses a profile, sees which account and which identity it is, and only then
// presses a button that names that account. Every screen that acts shows the profile and
// the account id. The section holds no credential and has no field to type one into.
import { useEffect, useState, type ReactNode } from "react";

import type { PluginJson } from "@spinner/protocol";
import {
    StateMark, pluginProjectDelete, pluginProjectGet, pluginProjectPost, startCheckFix,
    type UiProjectSectionProps,
} from "@spinner/ui/plugin-kit";

import {
    AWS_ID, INSTALL_HELP, candidate_of, mismatch_sentence, status_of, type AwsCandidate,
    type AwsIdentity, type AwsSignIn, type AwsStatus,
} from "../protocol/aws.ts";
import { environments_of } from "../protocol/plans.ts";
import "./aws.css";
import { AwsEnvironments } from "./AwsEnvironments.tsx";
import {
    ONLY_SENTENCE, agentsConfirmLabel, agentsSentence, confirmLabel, repairOf, sectionKind,
    signInLine,
} from "./aws.ts";

/** Whose profile is being chosen: the project's own, or the one its agents use. */
type Purpose = "project" | "agents";

/** Where the choosing stands; null while the section only shows. */
type Step =
    | { at: "choose"; purpose: Purpose; profiles: string[] | null }
    | { at: "confirm"; purpose: Purpose; candidate: AwsCandidate; region: string }
    | { at: "unbind" };

function sentence(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

function profilesOf(body: PluginJson): string[] {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return [];
    }
    const { profiles } = body;
    return Array.isArray(profiles)
        ? profiles.filter((name): name is string => typeof name === "string")
        : [];
}

export function AwsProject({ name, jobs, approvals = [] }: UiProjectSectionProps) {
    const [status, setStatus] = useState<AwsStatus | null>(null);
    const [step, setStep] = useState<Step | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The fix job the section started, so that the state is read again when it ends.
    const [fix, setFix] = useState<string | null>(null);
    const read = (signal: AbortSignal) => {
        pluginProjectGet(AWS_ID, name, "binding", signal).then(
            (body) => setStatus(status_of(body)),
            (failure: unknown) => {
                if (!signal.aborted) {
                    setError(sentence(failure));
                }
            },
        );
    };
    const fixState = fix === null ? undefined : jobs[fix]?.state;
    useEffect(() => {
        const abort = new AbortController();
        read(abort.signal);
        return () => abort.abort();
        // Read when the project changes, and again when a fix of the section ended.
    }, [name, fixState]);
    /** One call that answers the section's new status, or a sentence. */
    const act = (work: Promise<PluginJson>, then: (body: PluginJson) => void) => {
        setBusy(true);
        setError(null);
        work.then(then, (failure: unknown) => setError(sentence(failure)))
            .finally(() => setBusy(false));
    };
    const settled = (body: PluginJson) => {
        setStatus(status_of(body));
        setStep(null);
    };
    const choose = (purpose: Purpose) => {
        setStep({ at: "choose", purpose, profiles: null });
        act(pluginProjectGet(AWS_ID, name, "profiles"), (body) => {
            setStep({ at: "choose", purpose, profiles: profilesOf(body) });
        });
    };
    const ask = (purpose: Purpose, profile: string) => {
        act(pluginProjectPost(AWS_ID, name, "identity", { profile }), (body) => {
            const candidate = candidate_of(body);
            if (candidate === null) {
                return;
            }
            setStep({ at: "confirm", purpose, candidate, region: candidate.region });
            if (candidate.region !== "" || purpose !== "project") {
                return;
            }
            // A profile without a region: the form offers the one the project file names.
            pluginProjectGet(AWS_ID, name, "environments").then((listed) => {
                const offered = environments_of(listed)?.region ?? "";
                setStep((old) => old?.at === "confirm" && old.region === ""
                    ? { ...old, region: offered } : old);
            }, () => undefined);
        });
    };
    const confirm = (confirming: Extract<Step, { at: "confirm" }>) => {
        const { profile, account } = confirming.candidate;
        const route = confirming.purpose === "project" ? "binding" : "agents-profile";
        const body = { profile, account, region: confirming.region.trim() };
        act(pluginProjectPost(AWS_ID, name, route, body), settled);
    };
    const cancel = () => {
        setStep(null);
        setError(null);
    };
    if (status === null) {
        return error === null ? null : (
            <Frame><p className="aws-fail" role="alert">{error}</p></Frame>
        );
    }
    const kind = sectionKind(status);
    const { binding } = status;
    return (
        <Frame>
            {kind === "no-cli" && (
                <div className="aws-row">
                    <p>The AWS CLI is not installed on this Mac.</p>
                    <p className="aws-note">{INSTALL_HELP}</p>
                </div>
            )}
            {kind === "unbound" && step === null && (
                <div className="aws-row">
                    <p>
                        Not bound. Agents of this project have no AWS access, and Spinner uses
                        no AWS profile for it.
                    </p>
                    <div className="aws-actions">
                        <button type="button" className="ui-btn" onClick={() => choose("project")}>
                            Bind a profile
                        </button>
                    </div>
                </div>
            )}
            {binding !== null && step?.at !== "confirm" && (
                <Bound
                    name={name}
                    status={status}
                    busy={busy || step !== null}
                    onChange={() => choose("project")}
                    onUnbind={() => setStep({ at: "unbind" })}
                    onAgents={() => choose("agents")}
                    onNoAgents={() => act(
                        pluginProjectDelete(AWS_ID, name, "agents-profile"), settled,
                    )}
                    onFix={(line) => {
                        startCheckFix(name, line).then(
                            (job) => setFix(job.id),
                            (failure: unknown) => setError(sentence(failure)),
                        );
                    }}
                    fixRunning={fixState === "running"}
                />
            )}
            {binding !== null && step === null && status.cli !== null && (
                <AwsEnvironments name={name} binding={binding} jobs={jobs} approvals={approvals} />
            )}
            {step?.at === "choose" && (
                <div className="aws-row" aria-label="Choose a profile">
                    <p>
                        {step.purpose === "project"
                            ? `Choose the AWS profile of this Mac that ${name} uses.`
                            : `Choose a read-only profile for the agents of ${name}. It must ` +
                                `be in account ${binding?.account ?? ""}.`}
                    </p>
                    {step.profiles === null && <p className="aws-note">Reading the profiles…</p>}
                    {step.profiles?.length === 0 && (
                        <p className="aws-note">
                            This Mac has no AWS profile. Make one in a terminal with
                            <code> aws configure sso</code>, then choose again.
                        </p>
                    )}
                    <div className="aws-choices">
                        {(step.profiles ?? []).map((profile) => (
                            <button
                                key={profile}
                                type="button"
                                className="ui-btn aws-mono"
                                disabled={busy}
                                onClick={() => ask(step.purpose, profile)}
                            >
                                {profile}
                            </button>
                        ))}
                    </div>
                    <p className="aws-note">
                        Choosing asks AWS who the profile is. Nothing is bound until you
                        confirm the account.
                    </p>
                    <div className="aws-actions">
                        <button type="button" className="ui-btn" onClick={cancel}>Cancel</button>
                    </div>
                </div>
            )}
            {step?.at === "confirm" && (
                <div className="aws-row" aria-label="Confirm the account">
                    <dl className="aws-facts">
                        <Fact label="Profile"><span className="aws-mono">
                            {step.candidate.profile}
                        </span></Fact>
                        <Fact label="Account"><strong className="aws-mono">
                            {step.candidate.account}
                        </strong></Fact>
                        <Fact label="Signed in as"><span className="aws-mono">
                            {step.candidate.arn}
                        </span></Fact>
                    </dl>
                    {step.purpose === "project" ? (
                        <label className="aws-field">
                            <span>Region</span>
                            <input
                                className="ui-input aws-mono"
                                aria-label="Region"
                                placeholder="us-east-1"
                                spellCheck={false}
                                value={step.region}
                                onChange={(event) => {
                                    setStep({ ...step, region: event.target.value });
                                }}
                            />
                        </label>
                    ) : (
                        <p className="aws-note">
                            Spinner cannot see what a profile may do in AWS. Choose one whose
                            role only reads.
                        </p>
                    )}
                    <div className="aws-actions">
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            disabled={busy}
                            onClick={() => confirm(step)}
                        >
                            {step.purpose === "project"
                                ? confirmLabel(step.candidate.account, name)
                                : agentsConfirmLabel(
                                    step.candidate.profile, step.candidate.account,
                                )}
                        </button>
                        <button type="button" className="ui-btn" onClick={cancel}>Cancel</button>
                    </div>
                </div>
            )}
            {step?.at === "unbind" && binding !== null && (
                <div className="aws-row" aria-label="Unbind">
                    <p>
                        Unbind {name} from the profile <span className="aws-mono">
                            {binding.profile}
                        </span> (account <span className="aws-mono">{binding.account}</span>)?
                        Its agents then have no AWS access. Nothing in AWS changes.
                    </p>
                    <div className="aws-actions">
                        <button
                            type="button"
                            className="ui-btn"
                            disabled={busy}
                            onClick={() => act(
                                pluginProjectDelete(AWS_ID, name, "binding"), settled,
                            )}
                        >
                            Unbind {binding.profile} ({binding.account})
                        </button>
                        <button type="button" className="ui-btn" onClick={cancel}>Cancel</button>
                    </div>
                </div>
            )}
            {error !== null && (
                <div className="aws-row"><p className="aws-fail" role="alert">{error}</p></div>
            )}
        </Frame>
    );
}

function Frame({ children }: { children: ReactNode }) {
    return (
        <section className="hub-section" aria-label="AWS">
            <h3 className="ui-label">AWS</h3>
            <div className="aws-box ui-group">{children}</div>
        </section>
    );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}

/** One profile's sign-in: plain words, a mark only when something is wrong, the repair. */
function SignIn({ identity, bound, signIn, agents, fixRunning, onFix }: {
    identity: AwsIdentity;
    /** The account the project was bound to, for the sentence of a mismatch. */
    bound: string;
    signIn: AwsSignIn | undefined;
    agents: boolean;
    fixRunning: boolean;
    onFix: (line: string) => void;
}) {
    const line = signInLine(signIn);
    const repair = repairOf(identity, signIn, agents);
    return (
        <>
            <p className="aws-state" data-sign-in={signIn?.state ?? "none"}>
                {line.mark !== null && <StateMark state={line.mark} />}
                <span>{line.words}</span>
            </p>
            {signIn?.state === "mismatch" && (
                <p role="alert">
                    {mismatch_sentence(identity.profile, signIn.found, bound)} Agents of this
                    project have no AWS access until you bind it again.
                </p>
            )}
            {signIn !== undefined && signIn.state !== "mismatch" && signIn.state !== "live"
                && line.detail !== "" && <p className="aws-note">{line.detail}</p>}
            {repair?.kind === "help" && <p className="aws-note">{repair.text}</p>}
            {repair?.kind === "fix" && (
                <div className="aws-actions">
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={fixRunning}
                        onClick={() => onFix(repair.line)}
                    >
                        Run: {repair.command}
                    </button>
                    <span className="aws-note">
                        {fixRunning
                            ? "The sign-in page is open in your browser…"
                            : "It opens the sign-in page in your browser."}
                    </span>
                </div>
            )}
        </>
    );
}

function Bound(props: {
    name: string;
    status: AwsStatus;
    busy: boolean;
    fixRunning: boolean;
    onChange: () => void;
    onUnbind: () => void;
    onAgents: () => void;
    onNoAgents: () => void;
    onFix: (line: string) => void;
}) {
    const { binding } = props.status;
    if (binding === null) {
        return null;
    }
    const { agents } = binding;
    return (
        <>
            <div className="aws-row" data-bound={binding.profile}>
                <dl className="aws-facts">
                    <Fact label="Profile">
                        <span className="aws-mono">{binding.profile}</span>
                    </Fact>
                    <Fact label="Account">
                        <strong className="aws-mono">{binding.account}</strong>
                    </Fact>
                    <Fact label="Identity">
                        <span className="aws-mono">{binding.arn}</span>
                    </Fact>
                    <Fact label="Region">
                        <span className="aws-mono">{binding.region}</span>
                    </Fact>
                </dl>
                {props.status.cli === null ? (
                    <p className="aws-note">
                        The AWS CLI is not installed on this Mac, so the sign-in cannot be
                        checked. {INSTALL_HELP}
                    </p>
                ) : (
                    <SignIn
                        identity={binding}
                        bound={binding.account}
                        signIn={props.status.sign_in}
                        agents={false}
                        fixRunning={props.fixRunning}
                        onFix={props.onFix}
                    />
                )}
                <p className="aws-note">{ONLY_SENTENCE}</p>
                <div className="aws-actions">
                    <button
                        type="button" className="ui-btn" disabled={props.busy}
                        onClick={props.onChange}
                    >
                        Change
                    </button>
                    <button
                        type="button" className="ui-btn" disabled={props.busy}
                        onClick={props.onUnbind}
                    >
                        Unbind
                    </button>
                </div>
            </div>
            <div className="aws-row" data-agents={agents?.profile ?? "same"}>
                <p>{agentsSentence(binding)}</p>
                {agents !== undefined && (
                    <>
                        <dl className="aws-facts">
                            <Fact label="Profile">
                                <span className="aws-mono">{agents.profile}</span>
                            </Fact>
                            <Fact label="Account">
                                <strong className="aws-mono">{agents.account}</strong>
                            </Fact>
                            <Fact label="Identity">
                                <span className="aws-mono">{agents.arn}</span>
                            </Fact>
                        </dl>
                        {props.status.cli !== null && (
                            <SignIn
                                identity={agents}
                                bound={binding.account}
                                signIn={props.status.agents_sign_in}
                                agents
                                fixRunning={props.fixRunning}
                                onFix={props.onFix}
                            />
                        )}
                    </>
                )}
                <div className="aws-actions">
                    {agents === undefined ? (
                        <button
                            type="button" className="ui-btn" disabled={props.busy}
                            onClick={props.onAgents}
                        >
                            Add a read-only profile for agents
                        </button>
                    ) : (
                        <button
                            type="button" className="ui-btn" disabled={props.busy}
                            onClick={props.onNoAgents}
                        >
                            Agents use {binding.profile} again
                        </button>
                    )}
                </div>
            </div>
        </>
    );
}
