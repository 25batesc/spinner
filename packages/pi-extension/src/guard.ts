// The out-of-area edit guard (docs/SESSION_PROTOCOL.md, "Hooks"): an `edit` or `write` whose
// path is outside the globs under `## Owns` in the agent's brief is blocked until a Log line
// in MISSION.md names the file, which is the protocol's "log it first". Paths inside the
// session directory are exempt (the mission, notes, artifacts). A brief without globs
// disables the guard, because there is nothing to check against. The `bash` tool is not
// covered.
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { OPERATOR_REFUSED_ACTIONS } from "@spinner/protocol";
import { section_body } from "./prompt.js";

/**
 * The shell commands the operator role refuses (MISSION.md s013, Contracts): `spinner` with
 * one of `OPERATOR_REFUSED_ACTIONS`, `git push`, the `gh pr` verbs that open, merge or
 * review, `gh pr comment`, and a `gh api` call that writes (a method other than GET, or
 * `--input`, `-f`, `-F`, `--field`, `--raw-field`), which is how a review would be posted
 * (s016: the lead drafts, the operator posts). The message says the operator must do it.
 * Null when the command is allowed.
 */
export function refuse_operator_bash(
    command: string,
    github: "guarded" | "full" = "guarded",
): string | null {
    const method = /(?:-X|--method)[\s=]+(?!GET\b)\w+/.source;
    const fields = /--input\b|\s-[fF]\s|--(?:raw-)?field\b/.source;
    const GH_API_WRITE = new RegExp(`(^|[\\s;&|])gh\\s+api\\b[^;&|]*(?:${method}|${fields})`);
    const actions = OPERATOR_REFUSED_ACTIONS.join("|");
    const checks: Array<[RegExp, string]> = [
        [new RegExp(`(^|[\\s;&|])spinner\\s+(${actions})\\b`), "spinner $2"],
    ];
    // `settings.agents.github: full` lets the lead act on GitHub as the operator; the
    // `spinner` actions (Slack post, land, close) stay the operator's.
    if (github !== "full") {
        checks.push(
            [/(^|[\s;&|])git\s+(?:[^\s;&|]+\s+)*push\b/, "git push"],
            [/(^|[\s;&|])gh\s+pr\s+(create|merge|review|close|comment)\b/, "gh pr $2"],
            [GH_API_WRITE, "gh api (a write)"],
        );
    }
    for (const [pattern, what] of checks) {
        const match = pattern.exec(command);
        if (match !== null) {
            const named = what.replace("$2", match[2] ?? "");
            return (
                `\`${named}\` is not yours to run: the operator must do it, in the UI or ` +
                "with the spinner command. Tell the operator what is ready and why."
            );
        }
    }
    return null;
}

/**
 * The shell commands every role refuses: `pkill` and `killall` match by name or by command
 * line, and one loose pattern ends every process of the operator that matches it. The
 * worker of s046 ran `pkill -f "fixture/server.ts" -n` (2026-11-05): BSD pkill read `-n`
 * as a second pattern, and every process whose command line held `-n` died, Docker and
 * the browser among them. A process is stopped by pid: `lsof -ti :PORT`, a pid file, or
 * `pgrep` with a review of its output. Null when the command is allowed.
 */
export function refuse_process_sweep(command: string): string | null {
    const match = /(^|[\s;&|(])(?:sudo\s+)?(pkill|killall)\b/.exec(command);
    if (match === null) {
        return null;
    }
    return (
        `\`${match[2]}\` is refused for every agent: a name pattern can match the operator's ` +
        "own applications. Find the pid first (`lsof -ti :PORT`, a pid file, `pgrep -fl` " +
        "and read the list), then `kill <pid>`."
    );
}

/**
 * The shell commands every role refuses because the answer is the operator's: a call of a
 * route that answers an approval (`POST /approvals/:id/approve` or `/refuse`), with `curl`
 * or any other program whose command line holds the route. It stops an agent that tries
 * the obvious thing. It is not a boundary: an agent runs as the same user as the operator,
 * and a route put together at run time, or called from a script file, passes it. Null when
 * the command is allowed.
 */
export function refuse_approval_answer(command: string): string | null {
    const match = /\/approvals\/[^\s'"`;&|]*\/(approve|refuse)\b/.exec(command);
    if (match === null) {
        return null;
    }
    return (
        `A call that would ${match[1]} an approval is refused for every agent: an approval ` +
        "is the operator's answer. Say what waits for the operator and stop."
    );
}

/**
 * True when a plugin's trigger matches the command: the daemon is then asked before the
 * command runs (`ask_bash_guard` in `index.ts`). The triggers come with the session's view.
 * One that is not a regular expression matches: a command it might have caught is asked
 * about, not let through.
 */
export function triggers_bash_guard(triggers: readonly string[], command: string): boolean {
    return triggers.some((trigger) => {
        try {
            return new RegExp(trigger).test(command);
        } catch {
            return true;
        }
    });
}

/**
 * Refuses a bash command that makes a branch or moves the worktree to one (dogfood #54: a
 * lead that improvised a branch left the session's facts on the wrong one). A session's
 * branches are its changes; the lead's `change` tool starts and switches them, so the
 * daemon knows which branch each pull request belongs to. Null when the command is allowed.
 * `git checkout <path>` stays allowed (it restores a file), and so does any `git -C <dir>`
 * command: that is how an agent works in a scratch repository outside the session.
 */
export function refuse_branch_change(command: string): string | null {
    const start = "(^|[\\s;&|(])git\\s+";
    const patterns = [
        new RegExp(`${start}checkout\\s+(-b|-B|--orphan)\\b`),
        new RegExp(`${start}switch\\b`),
        new RegExp(`${start}branch\\s+(-m|-M|-c|-C)\\b`),
        new RegExp(`${start}branch\\s+(?!-)[\\w./-]+`),
    ];
    if (!patterns.some((pattern) => pattern.test(command))) {
        return null;
    }
    return (
        "Making or switching a branch with git is refused: a session's branches are its " +
        "changes. The lead uses the `change` tool (`start` for a new change, `switch` for " +
        "another one); any other agent asks the lead. In a scratch repository outside the " +
        "session, name it with `git -C <dir>`."
    );
}

/** Upper bound on globs read from a brief. */
const GLOBS_MAX = 100;

export interface GuardInput {
    /** The path the tool was given. */
    path: string;
    /** The agent's working directory, for a relative path. */
    cwd: string;
    session_dir: string;
    /** Private project library folder, when the project has one: always writable by agents. */
    library_dir?: string | null;
    brief: string;
    mission: string;
}

export type GuardVerdict = { allow: true } | { allow: false; reason: string };

export function guard_edit(input: GuardInput): GuardVerdict {
    const absolute = isAbsolute(input.path) ? input.path : resolve(input.cwd, input.path);
    if (is_inside(input.session_dir, absolute)) {
        return { allow: true };
    }
    if (
        input.library_dir !== undefined
        && input.library_dir !== null
        && is_inside(input.library_dir, absolute)
    ) {
        return { allow: true };
    }
    const globs = owned_globs(input.brief);
    if (globs.length === 0) {
        return { allow: true };
    }
    const candidates = [relative(input.cwd, absolute), relative(input.session_dir, absolute)]
        .map((path) => path.split(sep).join("/"))
        .filter((path) => path.length > 0 && !path.startsWith(".."));
    for (const candidate of candidates) {
        for (const glob of globs) {
            if (glob_to_regex(glob).test(candidate)) {
                return { allow: true };
            }
        }
    }
    const log = section_body(input.mission, "Log");
    const shown = candidates[0] ?? input.path;
    if (log.includes(shown) || log.includes(basename(absolute))) {
        return { allow: true };
    }
    return {
        allow: false,
        reason:
            `${shown} is outside your owned paths (${globs.join(", ")}). ` +
            "Log it first with mission_log (name the file and why) as its own step, then retry.",
    };
}

/** The backticked paths under `## Owns`. A trailing `/` means the directory and below. */
export function owned_globs(brief: string): string[] {
    const body = section_body(brief, "Owns");
    const globs: string[] = [];
    for (const match of body.matchAll(/`([^`\s]+)`/g)) {
        const token = match[1] ?? "";
        if (!/[/*.]/.test(token) || token.startsWith("http")) {
            continue;
        }
        globs.push(token.endsWith("/") ? `${token}**` : token);
        if (globs.length >= GLOBS_MAX) {
            break;
        }
    }
    return globs;
}

/** `**`, `*`, `?` and `{a,b}`; everything else literal. Anchored to the whole path. */
export function glob_to_regex(glob: string): RegExp {
    let pattern = "";
    for (let index = 0; index < glob.length; index += 1) {
        const char = glob[index] ?? "";
        if (char === "*") {
            if (glob[index + 1] === "*") {
                index += 1;
                if (glob[index + 1] === "/") {
                    index += 1;
                    pattern += "(?:.*/)?";
                } else {
                    pattern += ".*";
                }
            } else {
                pattern += "[^/]*";
            }
        } else if (char === "?") {
            pattern += "[^/]";
        } else if (char === "{") {
            const close = glob.indexOf("}", index);
            if (close === -1) {
                pattern += "\\{";
            } else {
                const options = glob
                    .slice(index + 1, close)
                    .split(",")
                    .map(escape);
                pattern += `(?:${options.join("|")})`;
                index = close;
            }
        } else {
            pattern += escape(char);
        }
    }
    return new RegExp(`^${pattern}$`);
}

function escape(text: string): string {
    return text.replace(/[.+^$()|[\]\\]/g, "\\$&");
}

function is_inside(parent: string, child: string): boolean {
    const rel = relative(resolve(parent), resolve(child));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
