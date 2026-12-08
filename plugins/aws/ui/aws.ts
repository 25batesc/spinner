// What the AWS section and the plugin's settings show, as pure functions of what the
// daemon half answered. The components draw what these say; `aws.test.ts` checks each
// state without a browser. Every screen that acts shows the profile and its account.
import type { ProjectView } from "@spinner/protocol";

import {
    AWS_ID, SIGN_IN_AGAIN, SIGN_IN_HELP, agents_profile, ended_sentence, is_root, project_aws,
    root_sentence, type AwsBinding, type AwsIdentity, type AwsSignIn, type AwsSignInKind,
    type AwsStatus,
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

/**
 * Who an ARN is, in the words a person says: the role and the user, without the account
 * and without the id AWS adds to a role's name. The full ARN stays the title of where
 * these words stand. An ARN of a form not known here is answered as it is.
 */
export function identityWords(arn: string): string {
    if (is_root(arn)) {
        return "root user";
    }
    const assumed = /^arn:aws[a-z-]*:sts::\d{12}:assumed-role\/([^/]+)\/(.+)$/.exec(arn);
    const [, role, user] = assumed ?? [];
    if (role !== undefined && user !== undefined) {
        // IAM Identity Center names the role of a permission set this way.
        const set = /^AWSReservedSSO_(.+)_[0-9a-f]+$/.exec(role)?.[1];
        return set === undefined ? `role ${role}` : `${set} as ${user}`;
    }
    const name = /^arn:aws[a-z-]*:iam::\d{12}:user\/(.+)$/.exec(arn)?.[1];
    return name === undefined ? arn : `IAM user ${name}`;
}

/** The button that adds the agents' profile: it names the role he agrees to. */
export function agentsConfirmLabel(profile: string, arn: string): string {
    return `Agents read with ${profile} (${identityWords(arn)})`;
}

/** Whose profile is being chosen: the one Spinner uses, or the one the agents read with. */
export type Purpose = "project" | "agents";

/** The first line of the choose step and of the confirm step. */
export function stepTitle(purpose: Purpose, project: string): string {
    return purpose === "project"
        ? `Choose the profile Spinner uses for ${project}`
        : `Choose the read-only profile for agents of ${project}`;
}

/** What each of the two rows of a bound project does with its profile. */
export const SPINNER_DOES = "plans and applies";
export const AGENTS_DO = "read only";
/** The agents' row while they have no profile of their own, and what that means. */
export const SAME_PROFILE = "the same profile as Spinner";
export const SAME_CONSEQUENCE = "an agent can change what this profile can change";

/** What each side may do, in one sentence that is true with and without an agents' profile. */
export function accessSentence(binding: AwsBinding): string {
    return "Spinner changes AWS only through a plan you approve. " +
        (binding.agents === undefined
            ? "Agents use the same profile: only Spinner's guard keeps them to reading."
            : `Agents read with ${binding.agents.profile}, which you added as read-only: what ` +
                "it may do is set in AWS.");
}

/** The sentence that says the binding is all the project has of this Mac's profiles. */
export function onlySentence(project: string): string {
    return `No other profile of this Mac is used for ${project}.`;
}

/** What a screen reader says for each button of a bound project: what the button acts on. */
export interface ButtonNames {
    changeRegion: string;
    changeProfile: string;
    unbind: string;
    addAgents: string;
    changeAgents: string;
    removeAgents: string;
    signIn: string;
    agentsSignIn: string;
}

export function buttonNames(project: string, binding: AwsBinding): ButtonNames {
    const agents = agents_profile(binding);
    return {
        changeRegion: `Change region of ${project}, now ${binding.region}`,
        changeProfile: `Change profile Spinner uses for ${project}, now ${binding.profile}`,
        unbind: `Unbind ${project} from ${binding.profile} (${binding.account})`,
        addAgents: `Add a read-only profile for agents of ${project}`,
        changeAgents: `Change the read-only profile for agents of ${project}, now ${agents}`,
        removeAgents: `Remove the read-only profile ${agents} from agents of ${project}`,
        signIn: `${SIGN_IN_AGAIN}: ${binding.profile}`,
        agentsSignIn: `${SIGN_IN_AGAIN}: ${agents}`,
    };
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

/**
 * The line for the agents that run and started before the binding's last change, with
 * what follows for them; null when `count` is none, which is nearly always.
 */
export function agentsBeforeSentence(count: number): string | null {
    if (count === 0) {
        return null;
    }
    return count === 1
        ? "1 agent of this project started before this change. It keeps the old profile " +
            "until the daemon restarts."
        : `${count} agents of this project started before this change. They keep the old ` +
            "profile until the daemon restarts.";
}

/** One bound project, for the list in Settings. */
export interface BoundProject {
    name: string;
    profile: string;
    account: string;
    /** Who the project's profile is, in plain words. */
    identity: string;
    /** The agents' profile and who it is; null when agents use the project's. */
    agents: { profile: string; identity: string } | null;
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
                identity: identityWords(slice.arn),
                agents: slice.agents_profile === undefined || slice.agents_arn === undefined
                    ? null
                    : {
                        profile: slice.agents_profile,
                        identity: identityWords(slice.agents_arn),
                    },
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
