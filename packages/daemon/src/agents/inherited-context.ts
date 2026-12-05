// The context files that a worktree of a session loses (docs/SESSION_PROTOCOL.md, "Context
// chain"). pi reads `AGENTS.md` from the working directory and from every parent. A repo at
// `~/acme/backend` gets `~/acme/AGENTS.md` that way. Its worktree is under the session
// directory, and `~/acme` is not a parent of that directory, so an agent in the worktree does
// not get the file. The daemon copies each such file into the session's `AGENTS.md`, which
// every worktree of the session is under.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { expand_home } from "../stack/spec.js";
import type { InheritedContext } from "../store/mission-template.js";

/** Upper bound on one copied file. The session file names a larger file and does not copy it. */
export const INHERITED_CONTEXT_BYTES_MAX = 64 * 1024;

/** Upper bound on the walk from a directory to the root of the file system. */
const ANCESTORS_MAX = 64;

/** The names pi reads in a directory, in pi's order of preference. */
const CONTEXT_FILE_NAMES: readonly string[] = ["AGENTS.md", "CLAUDE.md"];

/**
 * The context files above the session's repos that pi does not load for an agent of the
 * session, most general first. `repo_paths` are the `repos.*.path` values of `session.yaml`:
 * absolute, with a leading `~`, or relative to the session directory.
 */
export function inherited_context(
    session_path: string,
    repo_paths: readonly string[],
): InheritedContext[] {
    assert.ok(isAbsolute(session_path), "the session path is absolute");
    const session_dir = real_dir(session_path);
    // pi loads the files of these directories itself, for every agent of the session.
    const loaded_by_pi = new Set([session_dir, ...ancestors_of(session_dir)]);
    const found = new Map<string, InheritedContext>();
    for (const repo_path of repo_paths) {
        const repo_dir = real_dir(resolve(session_path, expand_home(repo_path)));
        // A repo inside the session directory keeps its own parents as the agent's parents.
        if (repo_dir.startsWith(session_dir + sep)) {
            continue;
        }
        for (const dir of ancestors_of(repo_dir)) {
            // Every directory above a shared parent is shared too.
            if (loaded_by_pi.has(dir)) {
                break;
            }
            const file = context_file_in(dir);
            if (file !== null && !found.has(file)) {
                found.set(file, { path: file, text: text_of(file) });
            }
        }
    }
    return [...found.values()].sort(by_depth_then_path);
}

/** The directories above `dir`, nearest first. `dir` itself is not in the list. */
function ancestors_of(dir: string): string[] {
    const ancestors: string[] = [];
    let current = dir;
    for (let step = 0; step < ANCESTORS_MAX; step += 1) {
        const parent = dirname(current);
        if (parent === current) {
            return ancestors;
        }
        ancestors.push(parent);
        current = parent;
    }
    assert.fail(`${dir} is more than ${ANCESTORS_MAX} directories deep`);
}

/** The context file pi reads in `dir`, or null when the directory has none. */
function context_file_in(dir: string): string | null {
    for (const name of CONTEXT_FILE_NAMES) {
        const file = join(dir, name);
        if (existsSync(file)) {
            return file;
        }
    }
    return null;
}

/** The text of `file`, or null when the file is over the bound. */
function text_of(file: string): string | null {
    if (statSync(file).size > INHERITED_CONTEXT_BYTES_MAX) {
        return null;
    }
    return readFileSync(file, "utf8");
}

/**
 * `path` with its symbolic links resolved, so two spellings of one directory compare equal.
 * A path that does not exist is returned resolved and unchanged: it has no parents to read.
 */
function real_dir(path: string): string {
    const absolute = resolve(path);
    return existsSync(absolute) ? realpathSync(absolute) : absolute;
}

function by_depth_then_path(left: InheritedContext, right: InheritedContext): number {
    const depth = left.path.split(sep).length - right.path.split(sep).length;
    if (depth !== 0) {
        return depth;
    }
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}
