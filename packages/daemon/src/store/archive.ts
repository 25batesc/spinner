// Archived sessions live under `<home>/archive`. `close` moves a directory there. These
// calls only read that tree, move one directory back, or delete one directory that stays
// inside the archive. Nothing here starts an agent or a stack.
import assert from "node:assert/strict";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import type { SessionSummary } from "@spinner/protocol";
import { remove_worktree } from "../git/worktree.js";
import type { SpinnerHome } from "../home.js";
import { read_session_at, type ReadResult } from "./session-store.js";

/** `s017-refund-flow`, and `s017-refund-flow-2` when that name was archived twice. */
export const SESSION_DIR_NAME = /^s\d+-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Upper bound on names listed in one archive. */
const ARCHIVE_NAMES_MAX = 10_000;
/** Upper bound on entries walked for a size. A larger tree is refused, not half-counted. */
const WALK_ENTRIES_MAX = 100_000;

export class ArchiveRefusal extends Error {
    readonly status: 400 | 404 | 409;

    constructor(message: string, status: 400 | 404 | 409) {
        super(message);
        this.status = status;
    }
}

function refusal(error: unknown): ArchiveRefusal {
    if (error instanceof ArchiveRefusal) {
        return error;
    }
    const message = error instanceof Error ? error.message : String(error);
    return new ArchiveRefusal(message, 400);
}

/**
 * The real path of `<archive>/<dir>` when `dir` is a session directory name, the entry is a
 * real directory directly under the archive, and it holds `session.yaml`. A symlink, `..`,
 * or a path that resolves outside the archive is refused and not followed.
 */
export function resolve_archived(home: SpinnerHome, dir: string): string {
    assert.ok(dir.length > 0, "archive dir name must not be empty");
    if (!SESSION_DIR_NAME.test(dir) || dir.includes("..") || dir.includes(sep)) {
        throw new ArchiveRefusal(`not a session directory name: ${dir}`, 400);
    }
    if (!existsSync(home.archive)) {
        throw new ArchiveRefusal(`no archived session ${dir}`, 404);
    }
    const root = realpathSync(home.archive);
    const listed = join(home.archive, dir);
    if (!existsSync(listed)) {
        throw new ArchiveRefusal(`no archived session ${dir}`, 404);
    }
    const stat = lstatSync(listed);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new ArchiveRefusal(`${dir} is not a directory under the archive`, 400);
    }
    const real = realpathSync(listed);
    if (dirname(real) !== root) {
        throw new ArchiveRefusal(`${dir} leaves the archive`, 400);
    }
    const yaml = join(real, "session.yaml");
    if (!existsSync(yaml)) {
        throw new ArchiveRefusal(`${dir} has no session.yaml`, 400);
    }
    const yaml_stat = lstatSync(yaml);
    if (yaml_stat.isSymbolicLink()) {
        const target = realpathSync(yaml);
        const inside = target === yaml || target.startsWith(`${real}${sep}`);
        if (!inside) {
            throw new ArchiveRefusal(`${dir}/session.yaml leaves the archive`, 400);
        }
    }
    return real;
}

/** Bytes and file count of a directory. Symlinks are counted, not followed. */
export function directory_measure(root: string): { bytes: number; files: number } {
    let bytes = 0;
    let files = 0;
    let walked = 0;
    const pending = [root];
    while (pending.length > 0) {
        const current = pending.pop();
        assert.ok(current !== undefined, "the walk has a directory");
        const entries = readdirSync(current, { withFileTypes: true });
        for (const entry of entries) {
            walked += 1;
            assert.ok(walked <= WALK_ENTRIES_MAX, `more than ${WALK_ENTRIES_MAX} entries`);
            const path = join(current, entry.name);
            if (entry.isSymbolicLink()) {
                bytes += lstatSync(path).size;
                continue;
            }
            if (entry.isDirectory()) {
                pending.push(path);
                continue;
            }
            if (entry.isFile()) {
                files += 1;
                bytes += lstatSync(path).size;
            }
        }
    }
    return { bytes, files };
}

/** Archived sessions whose `session.yaml` reads, sorted by directory name. */
export function list_archived(home: SpinnerHome): SessionSummary[] {
    if (!existsSync(home.archive)) {
        return [];
    }
    const names = readdirSync(home.archive, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => entry.name)
        .filter((name) => SESSION_DIR_NAME.test(name))
        .sort();
    assert.ok(names.length <= ARCHIVE_NAMES_MAX, `more than ${ARCHIVE_NAMES_MAX} archived`);
    const sessions: SessionSummary[] = [];
    for (const dir of names) {
        let path: string;
        try {
            path = resolve_archived(home, dir);
        } catch (error) {
            if (error instanceof ArchiveRefusal) {
                continue;
            }
            throw error;
        }
        const read = read_session_at(dir, path);
        if (read.ok) {
            sessions.push(read.summary);
        }
    }
    return sessions;
}

/**
 * Moves the archived directory back under `<home>/sessions`. Refuses when a live session
 * already has that name. Does not start agents.
 */
export function restore_archived(home: SpinnerHome, dir: string): string {
    const from = resolve_archived(home, dir);
    mkdirSync(home.sessions, { recursive: true });
    const dest = join(home.sessions, dir);
    if (existsSync(dest)) {
        throw new ArchiveRefusal(`a live session already uses ${dir}`, 409);
    }
    renameSync(from, dest);
    return dest;
}

async function remove_registered_worktrees(summary: SessionSummary): Promise<void> {
    const repos = summary.session.repos ?? {};
    for (const repo of Object.values(repos)) {
        if (repo.worktree === undefined || !existsSync(repo.path)) {
            continue;
        }
        await remove_worktree(repo.path, join(summary.path, repo.worktree));
    }
}

/**
 * Deletes one archived session. The path is checked again immediately before the removal.
 * Registered worktrees go first, the way `close` removes them.
 */
export async function delete_archived(home: SpinnerHome, dir: string): Promise<void> {
    const path = resolve_archived(home, dir);
    const read: ReadResult = read_session_at(dir, path);
    if (!read.ok) {
        throw new ArchiveRefusal(read.error, 400);
    }
    await remove_registered_worktrees(read.summary);
    const again = resolve_archived(home, dir);
    assert.ok(again === path, "the archived path changed before delete");
    rmSync(again, { recursive: true, force: false });
}

export function archive_status(error: unknown): ArchiveRefusal {
    return refusal(error);
}
