// What the AWS section and the plugin's settings show, as pure functions of what the
// daemon half answered. The components draw what these say; `aws.test.ts` checks each
// state without a browser. Every sentence that names a profile names its account too.
import type { ProjectView } from "@spinner/protocol";

import {
    AWS_ID, SIGN_IN_HELP, project_aws, sso_login_command, type AwsBinding, type AwsIdentity,
    type AwsSignIn, type AwsStatus,
} from "../protocol/aws.ts";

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

/** A sign-in as one small mark and plain words. `mark` is null where no mark is due. */
export interface SignInLine {
    mark: "seen" | "failed" | null;
    words: string;
    /** More, for the line under the words; empty when the words say it all. */
    detail: string;
}

export function signInLine(signIn: AwsSignIn | undefined): SignInLine {
    if (signIn === undefined) {
        return { mark: null, words: "Not checked yet", detail: "" };
    }
    switch (signIn.state) {
        case "live":
            return { mark: null, words: "Signed in", detail: signIn.arn };
        case "expired":
            return { mark: "seen", words: "The sign-in has ended", detail: signIn.detail };
        case "mismatch":
            return { mark: "failed", words: "Another account", detail: signIn.detail };
        case "unknown":
            return { mark: "seen", words: "Could not check", detail: signIn.detail };
    }
}

/** How an ended sign-in is repaired: a fix the base runs as a job, or a sentence. */
export type Repair =
    | { kind: "fix"; command: string; line: string }
    | { kind: "help"; text: string };

/**
 * The repair of a profile's ended sign-in; null while the sign-in is not ended. `agents`
 * says which of the plugin's check lines has the fix.
 */
export function repairOf(
    identity: AwsIdentity,
    signIn: AwsSignIn | undefined,
    agents: boolean,
): Repair | null {
    if (signIn?.state !== "expired") {
        return null;
    }
    if (!identity.sso) {
        return { kind: "help", text: SIGN_IN_HELP };
    }
    const line = `${AWS_ID}.${agents ? "agents-" : ""}sign-in`;
    return { kind: "fix", command: sso_login_command(identity.profile), line };
}

/** One bound project, for the list in Settings. */
export interface BoundProject {
    name: string;
    profile: string;
    account: string;
    /** The agents' profile; null when agents use the project's. */
    agentsProfile: string | null;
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
            });
        }
    }
    return bound.sort((a, b) => a.name.localeCompare(b.name));
}

/** The sentence of the settings section: what Spinner keeps, and what it does not. */
export const NO_CREDENTIAL_SENTENCE =
    "Spinner stores no AWS credential. A binding is a profile's name and the account you " +
    "confirmed; the sign-in stays with the AWS CLI on this Mac.";
