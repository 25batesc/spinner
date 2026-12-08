// Fixture handler for `POST /sessions/:dir/repos/:repo/update` and the test control
// `POST /fixture/repo-update` (clean update, refusal, conflict, or resetting behind counts).
import type { ServerResponse } from "node:http";

import {
    UPDATE_CONFLICTS_MAX,
    type RepoSync,
    type RepoUpdateConflict,
    type RepoUpdateResponse,
    type SessionView,
} from "@spinner/protocol";

export const REPO_UPDATE_ROUTE = /^\/sessions\/([^/]+)\/repos\/([^/]+)\/update$/;
export const REPO_UPDATE_CONTROL = "/fixture/repo-update";

export type FixtureUpdateMode =
    | { kind: "clean" }
    | { kind: "refuse"; error: string }
    | {
        kind: "conflict";
        conflicts: string[];
        conflictsTotal?: number | undefined;
        strategy?: "merge" | "rebase" | undefined;
    };

export interface RepoUpdateHost {
    sessions: Map<string, SessionView>;
    update(view: SessionView): void;
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
}

function keyOf(dir: string, repo: string): string {
    return `${dir}\0${repo}`;
}

export class RepoUpdateFixture {
    private readonly modes = new Map<string, FixtureUpdateMode>();
    private readonly host: RepoUpdateHost;

    constructor(host: RepoUpdateHost) {
        this.host = host;
    }

    handle(
        method: string,
        path: string,
        body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        if (method === "POST" && path === REPO_UPDATE_CONTROL) {
            return this.control(body, response);
        }
        const match = REPO_UPDATE_ROUTE.exec(path);
        if (method !== "POST" || match === null) {
            return false;
        }
        const dir = decodeURIComponent(match[1] ?? "");
        const repo = decodeURIComponent(match[2] ?? "");
        return this.runUpdate(dir, repo, response);
    }

    private control(body: Record<string, unknown>, response: ServerResponse): boolean {
        const dir = String(body["session"] ?? "");
        const repo = String(body["repo"] ?? "");
        const mode = String(body["mode"] ?? "clean");
        const key = keyOf(dir, repo);
        if (mode === "clean") {
            this.modes.delete(key);
        } else if (mode === "refuse") {
            const error = typeof body["error"] === "string" && body["error"] !== ""
                ? body["error"]
                : `The worktree of ${repo} has uncommitted changes (1 tracked file has `
                    + "changes); commit or discard them before updating.";
            this.modes.set(key, { kind: "refuse", error });
        } else if (mode === "conflict") {
            const raw = Array.isArray(body["conflicts"])
                ? body["conflicts"].map(String)
                : ["docs/architecture.md", "src/cart.ts"];
            const total = typeof body["conflicts_total"] === "number"
                ? body["conflicts_total"]
                : raw.length;
            const strategy = body["kind"] === "rebase" ? "rebase" : "merge";
            this.modes.set(key, {
                kind: "conflict",
                conflicts: raw.slice(0, UPDATE_CONFLICTS_MAX),
                conflictsTotal: total,
                strategy,
            });
        } else if (mode === "behind") {
            this.modes.delete(key);
            const current = this.host.sessions.get(dir);
            const entry = current?.summary.session.repos[repo];
            if (current === undefined || entry === undefined) {
                sendJson(response, { error: `unknown session ${dir} or repo ${repo}` }, 404);
                return true;
            }
            const baseBehind = Number(body["base_behind"] ?? 3);
            const libraryBehind = Number(body["library_behind"] ?? 0);
            const base = typeof body["base"] === "string"
                ? body["base"]
                : (entry.sync?.base ?? current.summary.session.base);
            const nextSync: RepoSync = {
                dirty: entry.sync?.dirty ?? 0,
                ahead: entry.sync?.ahead ?? 0,
                behind: entry.sync?.behind ?? 0,
                upstream: entry.sync?.upstream ?? true,
                commits: entry.sync?.commits ?? 0,
                error: null,
                base,
                base_behind: baseBehind,
                library_behind: libraryBehind,
                base_fetched: new Date().toISOString(),
            };
            this.writeSync(current, repo, nextSync);
        } else {
            sendJson(response, { error: `unknown mode ${mode}` }, 400);
            return true;
        }
        sendJson(response, { ok: true });
        return true;
    }

    private runUpdate(dir: string, repo: string, response: ServerResponse): boolean {
        const current = this.host.sessions.get(dir);
        if (current === undefined) {
            sendJson(response, { error: `no session ${dir}` }, 404);
            return true;
        }
        const entry = current.summary.session.repos[repo];
        if (entry?.worktree === undefined) {
            sendJson(response, { error: `${dir} has no worktree for repo ${repo}` }, 404);
            return true;
        }
        const base = entry.sync?.base ?? current.summary.session.base;
        const override = this.modes.get(keyOf(dir, repo));
        if (override?.kind === "refuse") {
            sendJson(response, { error: override.error }, 409);
            return true;
        }
        if (override?.kind === "conflict") {
            const strategy = override.strategy ?? (entry.sync?.upstream ? "merge" : "rebase");
            const named = override.conflicts;
            const total = override.conflictsTotal ?? named.length;
            const verb = strategy === "merge" ? "Merging" : "Rebasing";
            const subject = strategy === "merge"
                ? `${base} into ${repo}`
                : `${repo} onto ${base}`;
            const rest = total > named.length
                ? ` and ${total - named.length} more (${total} files)`
                : "";
            const error = `${verb} ${subject} conflicted in ${named.join(", ")}${rest}. `
                + "Nothing was changed.";
            const conflict: RepoUpdateConflict = {
                error,
                conflicts: named,
                conflicts_total: total,
                base,
                kind: strategy,
            };
            sendJson(response, conflict, 409);
            return true;
        }
        const prev = entry.sync;
        const commits = prev?.base_behind ?? 0;
        const libraryChanged = prev?.library_behind ?? 0;
        const kind = commits === 0
            ? "up_to_date"
            : prev?.upstream === false
                ? "rebase"
                : "merge";
        const nextSync: RepoSync = {
            dirty: prev?.dirty ?? 0,
            ahead: prev?.ahead ?? 0,
            behind: prev?.behind ?? 0,
            upstream: prev?.upstream ?? true,
            commits: prev?.commits ?? 0,
            error: null,
            base,
            base_behind: 0,
            library_behind: 0,
            base_fetched: new Date().toISOString(),
        };
        const updated = this.writeSync(current, repo, nextSync);
        const result: RepoUpdateResponse = {
            session: updated,
            repo,
            base,
            kind,
            commits,
            library_changed: libraryChanged,
        };
        sendJson(response, result);
        return true;
    }

    private writeSync(current: SessionView, repo: string, sync: RepoSync): SessionView {
        const existing = current.summary.session.repos[repo];
        if (existing === undefined) {
            return current;
        }
        const repos = {
            ...current.summary.session.repos,
            [repo]: { ...existing, sync },
        };
        const next: SessionView = {
            ...current,
            summary: {
                ...current.summary,
                session: { ...current.summary.session, repos },
            },
        };
        this.host.update(next);
        return this.host.sessions.get(current.summary.dir) ?? next;
    }
}
