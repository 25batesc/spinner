// The plugin's one tool for agents, `aws_plan`. It starts the same plan job the project's
// page starts, waits for the plan, and answers its summary or the refusal. It changes
// nothing in AWS, and it cannot apply: the apply is started by the operator's approval and
// by nothing else. A second, reading tool is not needed: the answer carries the plan, and
// an agent reads the cloud with its shell's `aws` (`describe-*`, `list-*`, `get-*`).
import { join } from "node:path";
import type { PluginSession, PluginTool } from "@spinner/protocol";
import { PLAN_TOOL } from "../protocol/aws.js";
import { counts_sentence, type AwsPlan } from "../protocol/plans.js";
import type { Plans } from "./plans.js";

/** Changes of a plan the tool's answer lists; the rest are counted. */
const LISTED_MAX = 40;

/** The session's worktrees by repo key, as absolute paths. */
function worktrees_of(session: PluginSession): Record<string, string> {
    const found: Record<string, string> = {};
    for (const [key, repo] of Object.entries(session.summary.session.repos ?? {})) {
        if (repo.worktree !== undefined) {
            found[key] = join(session.summary.path, repo.worktree);
        }
    }
    return found;
}

/** What became of the plan that waited when this one was asked; empty when none did. */
function replaced_words(plans: Plans, plan: AwsPlan): string {
    const old = plan.replaces === "" ? null : plans.get(plan.replaces);
    if (old?.state === "replaced") {
        return `It replaced plan ${old.id}, which waited: that approval was withdrawn and ` +
            "its change set deleted.";
    }
    return old?.state === "waiting" ? `Plan ${old.id} still waits for the operator.` : "";
}

function answer(plan: AwsPlan, replaced: string): string {
    const head = `Plan ${plan.id} for ${plan.project} ${plan.environment}`;
    if (plan.state === "no-changes") {
        return `${head}: AWS found nothing to change. Nothing waits, and nothing was applied.`;
    }
    if (plan.state === "planning") {
        return `${head} is still being made. When it is done it waits for the operator, ` +
            "who approves or refuses it. Do not ask for it again.";
    }
    const listed = plan.items.slice(0, LISTED_MAX).map((item) => {
        const replaced = item.action === "change" && item.replaced !== "false"
            ? ` (replaced: ${item.replaced})` : "";
        return `  ${item.action} ${item.id} ${item.type}${replaced}`;
    });
    const more = plan.items.length > LISTED_MAX
        ? [`  … and ${plan.items.length - LISTED_MAX} more`] : [];
    return [
        `${head}: ${counts_sentence(plan.items)}`,
        ...listed, ...more,
        ...(replaced === "" ? [] : [replaced]),
        "Nothing is applied yet. The operator must approve it: it waits on the project's " +
            "page and in this session. Tell him it waits. Plan again only after you " +
            "changed the file: a new plan replaces this one.",
    ].join("\n");
}

export function plan_tool(plans: Plans): PluginTool {
    return {
        name: PLAN_TOOL,
        description: "Ask AWS what the project's infrastructure file would change in one " +
            "environment. It changes nothing: it answers the plan, which the operator " +
            "approves or refuses. An unprotected environment is planned from your " +
            "worktree, a protected one from the base branch on the remote.",
        parameters: {
            environment: { type: "string", description: "The environment's name, as staging." },
            reason: { type: "string", description: "Why, in one sentence. The operator reads it." },
        },
        required: ["environment", "reason"],
        roles: ["lead", "worker"],
        run: async ({ session, agent, args }) => {
            const { project } = session.summary.session;
            if (project === undefined) {
                throw new Error("This session has no project, so it has no AWS environment.");
            }
            const { environment, reason } = args;
            if (typeof environment !== "string" || environment === "") {
                throw new Error("`environment` is required: the environment's name.");
            }
            const { plan } = plans.request({
                project, environment,
                asked_by: { kind: "agent", session: session.summary.dir, agent },
                reason: typeof reason === "string" ? reason : "",
                worktrees: worktrees_of(session),
            });
            const made = await plans.planned(plan.id);
            if (made === null) {
                throw new Error(`The plan ${plan.id} is gone from the store.`);
            }
            const replaced = replaced_words(plans, made);
            if (made.state === "refused" || made.state === "failed") {
                throw new Error(`Plan ${made.id} was ${made.state}: ${made.detail}` +
                    (replaced === "" ? "" : ` ${replaced}`));
            }
            return answer(made, replaced);
        },
    };
}
