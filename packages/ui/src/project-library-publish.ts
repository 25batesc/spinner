// Pure helpers for the `Publish to repo` dialog (`ProjectLibraryPublish.tsx`): persisting
// the operator's last `{ repo, path }` per project in `localStorage`, formatting counts and
// Spinner-mention summaries, and computing whether `Publish` can run.
import {
    library_publish_path_problem,
    normalize_library_publish_path,
    type LibraryPublishPreviewResponse,
} from "@spinner/protocol";

export const LIBRARY_PUBLISH_STORAGE_KEY = "spinner.library-publish.v1";
export const DEFAULT_PUBLISH_PATH = "docs";
export const PUBLISH_MENTIONS_SHOWN_MAX = 5;

export interface SavedPublishChoice {
    repo: string;
    path: string;
}

export interface MentionsSummary {
    heading: string;
    shown: string[];
    more: number;
}

function browserStorage(): Storage | null {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSavedMap(raw: string | null): Record<string, SavedPublishChoice> {
    if (raw === null || raw.trim() === "") {
        return {};
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw) as unknown;
    } catch {
        return {};
    }
    if (!isRecord(parsed)) {
        return {};
    }
    const result: Record<string, SavedPublishChoice> = {};
    for (const [key, entry] of Object.entries(parsed)) {
        if (!isRecord(entry)) {
            continue;
        }
        const repo = entry["repo"];
        const path = entry["path"];
        if (typeof repo === "string" && typeof path === "string") {
            result[key] = { repo, path };
        }
    }
    return result;
}

/** Reads the last chosen repo and folder for `project`, falling back to defaults. */
export function readSavedPublishChoice(
    project: string,
    repos: readonly string[],
    storage: Pick<Storage, "getItem"> | null = browserStorage(),
): SavedPublishChoice {
    const fallbackRepo = repos[0] ?? "";
    let stored: SavedPublishChoice | undefined;
    try {
        stored = parseSavedMap(storage?.getItem(LIBRARY_PUBLISH_STORAGE_KEY) ?? null)[project];
    } catch {
        stored = undefined;
    }
    const repo = stored !== undefined && repos.includes(stored.repo) ? stored.repo : fallbackRepo;
    const rawPath = stored?.path ?? "";
    const path = library_publish_path_problem(rawPath) === null
        ? normalize_library_publish_path(rawPath)
        : DEFAULT_PUBLISH_PATH;
    return { repo, path };
}

/** Persists the chosen repo and normalized folder for `project` in `localStorage`. */
export function writeSavedPublishChoice(
    project: string,
    choice: SavedPublishChoice,
    storage: Pick<Storage, "getItem" | "setItem"> | null = browserStorage(),
): void {
    if (storage === null) {
        return;
    }
    try {
        const current = parseSavedMap(storage.getItem(LIBRARY_PUBLISH_STORAGE_KEY));
        current[project] = {
            repo: choice.repo,
            path: normalize_library_publish_path(choice.path) || DEFAULT_PUBLISH_PATH,
        };
        storage.setItem(LIBRARY_PUBLISH_STORAGE_KEY, JSON.stringify(current));
    } catch {
        // Storage may be unavailable or full; keeping the dialog working matters more.
    }
}

/** Compact counts string, e.g. `2 added, 1 updated, 1 removed`. */
export function publishCountsLabel(added: number, updated: number, removed: number): string {
    const parts: string[] = [];
    if (added > 0) {
        parts.push(`${added} added`);
    }
    if (updated > 0) {
        parts.push(`${updated} updated`);
    }
    if (removed > 0) {
        parts.push(`${removed} removed`);
    }
    return parts.length === 0 ? "No changes" : parts.join(", ");
}

/** Advisory summary for files mentioning Spinner or `.spinner/`, capping names at 5. */
export function publishMentionsSummary(mentions: readonly string[]): MentionsSummary {
    const count = mentions.length;
    const noun = count === 1 ? "file mentions" : "files mention";
    return {
        heading: `${count} ${noun} Spinner or .spinner/ — review before merging the PR`,
        shown: mentions.slice(0, PUBLISH_MENTIONS_SHOWN_MAX),
        more: Math.max(0, count - PUBLISH_MENTIONS_SHOWN_MAX),
    };
}

/** True only when the preview is current, has changes, has no blockers, and is idle. */
export function canSubmitPublish(
    preview: LibraryPublishPreviewResponse | null,
    pathProblem: string | null,
    loadingPreview: boolean,
    publishing: boolean,
): boolean {
    if (loadingPreview || publishing || pathProblem !== null || preview === null) {
        return false;
    }
    return !preview.unchanged && preview.blockers.length === 0;
}
