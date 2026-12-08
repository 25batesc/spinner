// Pure helpers for the Library's behind-base notices and conflict prompts (`RepoBehindBar.tsx`).
// Nothing here touches the DOM or the network.
import type { RepoUpdateConflict, SessionView } from "@spinner/protocol";

/** Behind-base facts for one repo of a session, or null when current or never fetched. */
export interface RepoBehindInfo {
    repo: string;
    base: string;
    commits: number;
    libraryDocs: number;
}

/**
 * Extracts behind-base counts for `repo` from `view`. Returns null when the repo's base has
 * never been fetched (`base_fetched` absent) or when neither commits nor library documents
 * are behind, so the UI shows nothing in both cases.
 */
export function repoBehindInfo(view: SessionView, repo: string): RepoBehindInfo | null {
    const sync = view.summary.session.repos?.[repo]?.sync;
    if (sync === undefined || sync.base_fetched === undefined) {
        return null;
    }
    const commits = sync.base_behind ?? 0;
    const libraryDocs = sync.library_behind ?? 0;
    if (commits <= 0 && libraryDocs <= 0) {
        return null;
    }
    const base = sync.base ?? view.summary.session.base ?? "main";
    return { repo, base, commits, libraryDocs };
}

/** Quiet line at the head of the Library's `Project` root. */
export function libraryBehindLine(base: string, docs: number): string {
    return docs === 1
        ? `${base} has a newer version of 1 document`
        : `${base} has newer versions of ${docs} documents`;
}

/** Quiet line at the head of the Library's `Code` root. */
export function codeBehindLine(base: string, commits: number): string {
    return commits === 1
        ? `1 commit behind ${base}`
        : `${commits} commits behind ${base}`;
}

/** Operator message sent to the lead when the operator clicks `ask <lead> to update`. */
export function conflictPrompt(
    repo: string,
    base: string,
    kind: "merge" | "rebase",
    conflicts: readonly string[],
    total: number,
): string {
    const extra = total > conflicts.length ? ` and ${total - conflicts.length} more` : "";
    const files = conflicts.length > 0
        ? `${conflicts.join(", ")}${extra}`
        : "the conflicting files";
    const op = kind === "merge" ? "merge" : "rebase";
    return `Update ${repo} onto ${base} (${op} origin/${base}) `
        + `and resolve the conflicts in ${files}.`;
}

/** Parses a 409 response body into a `RepoUpdateConflict` when it carries conflict details. */
export function isRepoUpdateConflict(value: unknown): value is RepoUpdateConflict {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return (
        typeof record["error"] === "string"
        && Array.isArray(record["conflicts"])
        && record["conflicts"].every((item) => typeof item === "string")
        && typeof record["conflicts_total"] === "number"
        && typeof record["base"] === "string"
        && (record["kind"] === "merge" || record["kind"] === "rebase")
    );
}
