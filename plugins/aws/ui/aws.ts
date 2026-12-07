// What the AWS section and the plugin's settings show, as pure functions of what the
// daemon half answered. The components draw what these say; `aws.test.ts` checks each
// state without a browser. Every sentence that names a profile names its account too.
import type { ProjectView } from "@spinner/protocol";

import {
    AWS_ID, SIGN_IN_AGAIN, SIGN_IN_HELP, ended_sentence, is_root, project_aws, root_sentence,
    type AwsBinding, type AwsIdentity, type AwsSignIn, type AwsSignInKind, type AwsStatus,
} from "../protocol/aws.ts";
import {
    counts_sentence, type AwsAsker, type AwsPlan, type AwsStackRead,
} from "../protocol/plans.ts";

/** Which of its three faces the section shows. */
export function sectionKind(status: AwsStatus): "no-cli" | "unbound" | "bound" {
    if (status.binding !== null) {
        return "bound";
    }
    return status.cli === null ? "no-cli" : "unbound";
}

/** The button that binds: it names the account, because the account is what he agrees to. */
export function confirmLabel(account: string, project: string): string {
    return `Use account ${account} for ${project}`;
}

/** The button that adds the agents' profile. */
export function agentsConfirmLabel(profile: string, account: string): string {
    return `Agents use ${profile} in account ${account}`;
}

/** The sentence under a bound profile. */
export const ONLY_SENTENCE =
    "This project uses only this profile. Other projects and other profiles are not used here.";

/** Which of the two cases holds for the project's agents, said plainly. */
export function agentsSentence(binding: AwsBinding): string {
    return binding.agents === undefined
        ? "Agents use the same profile as Spinner: what they may change is what this " +
            "profile may change."
        : `Agents use ${binding.agents.profile} (read-only).`;
}

/** How an ended sign-in is repaired: the one button, or a sentence for a kind without one. */
export type Repair =
    | { kind: "button"; label: string }
    | { kind: "help"; text: string };

/** What the section says of a sign-in that ended: one sentence, and one button or the help. */
export interface EndedLine {
    words: string;
    /** The CLI's own line, where the plugin has no button and so knows no better. */
    detail: string;
    repair: Repair;
}

/**
 * The same for a profile he is choosing and for a bound one. `detail` is the CLI's last
 * line: beside the button it is left out, because it says what the sentence says and
 * names a command he does not run.
 */
export function endedLine(profile: string, kind: AwsSignInKind, detail: string): EndedLine {
    const words = ended_sentence(profile);
    return kind === "other"
        ? { words, detail, repair: { kind: "help", text: SIGN_IN_HELP } }
        : { words, detail: "", repair: { kind: "button", label: SIGN_IN_AGAIN } };
}

/** The plugin's check line whose fix signs a bound profile in again. */
export function fixLine(agents: boolean): string {
    return `${AWS_ID}.${agents ? "agents-" : ""}sign-in`;
}

/** A sign-in as one small mark and plain words. `mark` is null where no mark is due. */
export interface SignInLine {
    mark: "seen" | "failed" | null;
    words: string;
    /** More, for the line under the words; empty when the words say it all. */
    detail: string;
    /** The repair of an ended sign-in; null in every other state. */
    repair: Repair | null;
}

export function signInLine(
    signIn: AwsSignIn | undefined,
    identity: Pick<AwsIdentity, "profile" | "kind">,
): SignInLine {
    if (signIn === undefined) {
        return { mark: null, words: "Not checked yet", detail: "", repair: null };
    }
    switch (signIn.state) {
        case "live":
            return { mark: null, words: "Signed in", detail: signIn.arn, repair: null };
        case "expired":
            return {
                mark: "seen", ...endedLine(identity.profile, identity.kind, signIn.detail),
            };
        case "mismatch":
            return {
                mark: "failed", words: "Another account", detail: signIn.detail, repair: null,
            };
        case "unknown":
            return { mark: "seen", words: "Could not check", detail: signIn.detail, repair: null };
    }
}

/**
 * The sentence for an identity that is the account's root user; null for any other.
 * `readOnlyAgents`: the project's agents have their own profile.
 */
export function rootSentence(arn: string, readOnlyAgents: boolean): string | null {
    return is_root(arn) ? root_sentence(readOnlyAgents) : null;
}

/** The line under a bound profile while an agent runs that started before the binding. */
export const AGENTS_BEFORE_SENTENCE =
    "Agents that already run keep what they started with. Restart the daemon after a bind " +
    "or a change.";

/** One bound project, for the list in Settings. */
export interface BoundProject {
    name: string;
    profile: string;
    account: string;
    /** The agents' profile; null when agents use the project's. */
    agentsProfile: string | null;
    /** True when the project's profile is the account's root user. */
    root: boolean;
}

/** The bound projects among the ones the daemon lists, by name. */
export function boundProjects(projects: readonly ProjectView[]): BoundProject[] {
    const bound: BoundProject[] = [];
    for (const project of projects) {
        const slice = project_aws(project.plugins?.[AWS_ID]);
        if (slice !== null) {
            bound.push({
                name: project.name,
                profile: slice.profile,
                account: slice.account,
                agentsProfile: slice.agents_profile ?? null,
                root: slice.root === true,
            });
        }
    }
    return bound.sort((a, b) => a.name.localeCompare(b.name));
}

/** The sentence of the settings section: what Spinner keeps, and what it does not. */
export const NO_CREDENTIAL_SENTENCE =
    "Spinner stores no AWS credential. A binding is a profile's name and the account you " +
    "confirmed; the sign-in stays with the AWS CLI on this Mac.";

/** A cloud stack's state as one small mark and plain words. */
export interface StackLine {
    mark: "working" | "failed" | "seen" | null;
    words: string;
    /** CloudFormation's own status, or why the read could not say; empty when neither. */
    detail: string;
}

/**
 * `none yet`, `in progress`, `ok` or `failed`, from the last read of the cloud stack.
 * `applying`: an apply runs now, so the stack is in progress whatever was read before it;
 * the line of the apply has the mark that turns, so this one has none.
 */
export function stackLine(read: AwsStackRead | undefined, applying = false): StackLine {
    if (applying) {
        return { mark: null, words: "in progress", detail: "" };
    }
    if (read === undefined) {
        return { mark: null, words: "not read yet", detail: "" };
    }
    switch (read.state) {
        case "none":
            return { mark: null, words: "none yet", detail: "" };
        case "in-progress":
            return { mark: "working", words: "in progress", detail: read.status };
        case "ok":
            return { mark: null, words: "ok", detail: read.status };
        case "failed":
            return { mark: "failed", words: "failed", detail: read.status };
        case "unknown":
            return { mark: "seen", words: "could not read", detail: read.detail };
    }
}

/** `4 Dec 14:05`, in the reader's own time zone; empty for a time that is not one. */
export function shortTime(iso: string): string {
    const time = new Date(iso);
    if (iso === "" || Number.isNaN(time.getTime())) {
        return "";
    }
    const month = time.toLocaleString("en-GB", { month: "short" });
    const clock = `${String(time.getHours()).padStart(2, "0")}:` +
        `${String(time.getMinutes()).padStart(2, "0")}`;
    return `${time.getDate()} ${month} ${clock}`;
}

/** Who asked for a plan, as the page says it. */
export function askerWords(asked: AwsAsker): string {
    return asked.kind === "operator" ? "you" : `${asked.agent} of ${asked.session}`;
}

/**
 * The button that asks for a plan. Like every line of the section that acts, it names the
 * profile and the account.
 */
export function planLabel(
    environment: string,
    binding: Pick<AwsBinding, "profile" | "account">,
): string {
    return `Plan ${environment} with ${binding.profile} (${binding.account})`;
}

/** What the section says of a plan that holds its environment now. */
export interface ActiveLine {
    mark: "working" | "needs";
    words: string;
    /** The base's approval to bring him to; empty unless the plan waits for him. */
    review: string;
    /** The last events of the cloud stack, while an apply runs. */
    events: string[];
}

export function activeLine(plan: AwsPlan): ActiveLine {
    const whose = `with ${plan.profile} (${plan.account})`;
    if (plan.state === "waiting") {
        return {
            mark: "needs", review: plan.approval, events: [],
            words: `Plan ${plan.id} waits for you: ${counts_sentence(plan.items)}` +
                (plan.replaces === "" ? "" : ` It replaced ${plan.replaces}.`),
        };
    }
    if (plan.state === "planning") {
        return {
            mark: "working", review: "", events: [],
            words: `Planning ${plan.id} ${whose}…`,
        };
    }
    return {
        mark: "working", review: "", events: plan.events,
        words: `Applying ${plan.id} ${whose}…`,
    };
}

/** `p-3 · 4 Dec 14:05 · commit abc1234 · asked by you`: the last apply, in one line. */
export function applyLine(plan: AwsPlan): string {
    const when = shortTime(plan.finished === "" ? plan.time : plan.finished);
    const where = plan.source === "worktree" ? "a session's worktree at" : "commit";
    return [
        plan.id, when, `${where} ${plan.commit.slice(0, 7)}`,
        `asked by ${askerWords(plan.asked_by)}`,
    ].filter((part) => part !== "").join(" · ");
}

/** How a plan that ended without an apply is worded: `refused`, `no changes`, … */
export function endedWords(plan: AwsPlan): string {
    switch (plan.state) {
        case "no-changes":
            return "no changes";
        case "refused":
            return "refused by Spinner";
        case "declined":
            return "refused by you";
        case "expired":
            return "not answered in time";
        case "replaced":
            return plan.replaced_by === "" ? "replaced by a newer plan"
                : `replaced by ${plan.replaced_by}`;
        default:
            return plan.state;
    }
}
