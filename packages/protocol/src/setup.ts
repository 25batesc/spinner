// The one line an agent sees while installs still run, and how its words are counted.
// The lead pays for every prompt token, so the line stays under 30 words plus the repo names.
import type { SessionSetup, SetupStep } from "./session.js";

/** Install steps one session may record. A project has a handful of repos. */
export const SETUP_STEPS_MAX = 64;

/** The marker an agent waits on with `wake` `file`. Relative to the session directory. */
export const SETUP_DONE_FILE = "log/setup.done";

/** Written when setup ends badly. Removed when a setup starts, with `SETUP_DONE_FILE`. */
export const SETUP_FAILED_FILE = "log/setup.failed";

/** What `interrupt_setups` writes on a step a dead daemon left `running`. */
export const SETUP_INTERRUPTED = "interrupted by a daemon restart";

export interface SetupInstall {
    repo: string;
    command: string;
}

/**
 * One line while setup runs. Repo names are not counted toward the 30-word bound.
 * Names `log/setup.done` so `wake` `file` can wait on it.
 */
export function setup_prompt_line(installs: readonly SetupInstall[]): string {
    const bits = installs.map((item) => `${item.repo} (${command_brief(item.command)})`);
    const head = bits.length === 0 ? "Setup still runs." : `Setup still runs: ${bits.join(", ")}.`;
    return `${head} Do not run those commands until ${SETUP_DONE_FILE}. Use wake on that file.`;
}

/** Words in `line` after the repo names are removed. The bound is 30. */
export function setup_line_word_count(line: string, repos: readonly string[]): number {
    let text = line;
    for (const repo of repos) {
        text = text.split(repo).join(" ");
    }
    return text.split(/\s+/).filter((word) => word.length > 0).length;
}

/** Installs the prompt should name: still waiting or running. Seeds are not named. */
export function setup_prompt_installs(setup: SessionSetup | undefined): SetupInstall[] {
    if (setup === undefined || setup.state !== "running") {
        return [];
    }
    const listed: SetupInstall[] = [];
    for (const step of setup.steps) {
        if (step.what !== "install" || step.command === undefined) {
            continue;
        }
        if (step.state === "waiting" || step.state === "running") {
            listed.push({ repo: step.repo, command: step.command });
        }
    }
    return listed;
}

/** Absent means done: a file from before the field existed. */
export function setup_or_done(setup: SessionSetup | undefined, started: string): SessionSetup {
    return setup ?? { state: "done", started, steps: [] };
}

/** Program and its first argument, after a leading `running` and `VAR=value` assignments. */
function command_brief(command: string): string {
    let rest = command.trim();
    if (rest.startsWith("running ")) {
        rest = rest.slice("running ".length);
    }
    const tokens = rest.split(/\s+/).filter((token) => token.length > 0);
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? "")) {
        index += 1;
    }
    return tokens.slice(index, index + 2).join(" ");
}

/** True when `step` still has work a retry should run. */
export function setup_step_open(step: SetupStep): boolean {
    return step.state === "waiting" || step.state === "failed" || step.state === "skipped";
}
