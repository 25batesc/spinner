// A terminal's directory is one place of one session. A symlink that leaves the session
// is refused, so a worktree cannot be pointed at somewhere else and used as a shell.
import { realpathSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { SessionSummary, TerminalPlace } from "@spinner/protocol";

export interface ResolvedPlace {
    where: string;
    label: string;
    cwd: string;
}

export type PlaceResult =
    | { ok: true; place: ResolvedPlace }
    | { ok: false; error: string };

export function terminal_places(summary: SessionSummary): TerminalPlace[] {
    const places: TerminalPlace[] = [{ where: "session", label: "session" }];
    for (const name of Object.keys(summary.session.repos)) {
        const repo = summary.session.repos[name];
        if (repo?.worktree !== undefined) {
            places.push({ where: name, label: name });
        }
    }
    return places;
}

export function default_where(summary: SessionSummary): string {
    for (const place of terminal_places(summary)) {
        if (place.where !== "session") {
            return place.where;
        }
    }
    return "session";
}

export function resolve_place(summary: SessionSummary, where: string | undefined): PlaceResult {
    const name = where === undefined || where === "" ? default_where(summary) : where;
    const known = terminal_places(summary).find((place) => place.where === name);
    if (known === undefined) {
        return { ok: false, error: `No place "${name}" in this session.` };
    }
    const candidate = name === "session" ? summary.path : worktree_path(summary, name);
    if (candidate === null) {
        return { ok: false, error: `No place "${name}" in this session.` };
    }
    if (!existsSync(candidate)) {
        return { ok: false, error: "That worktree is not on disk." };
    }
    if (!inside_session(summary.path, candidate)) {
        return { ok: false, error: "That directory is outside the session." };
    }
    let cwd: string;
    try {
        cwd = realpathSync(candidate);
    } catch {
        return { ok: false, error: "That directory is outside the session." };
    }
    return { ok: true, place: { where: name, label: known.label, cwd } };
}

function worktree_path(summary: SessionSummary, name: string): string | null {
    const repo = summary.session.repos[name];
    const relative = repo?.worktree;
    if (relative === undefined || relative.startsWith("/") || relative.includes("..")) {
        return null;
    }
    return join(summary.path, relative);
}

/** Real paths, so a symlink that leaves the session does not count as inside it. */
export function inside_session(session_path: string, candidate: string): boolean {
    let root: string;
    let target: string;
    try {
        root = realpathSync(session_path);
        target = realpathSync(candidate);
    } catch {
        return false;
    }
    const prefix = root.endsWith("/") ? root : `${root}/`;
    return target === root || target.startsWith(prefix);
}
