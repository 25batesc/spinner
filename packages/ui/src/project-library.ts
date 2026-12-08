// The pure half of the project library view (`ProjectLibrary.tsx`): URLs for raw images and
// the sandboxed site route, comment filtering and counts, and labels. Nothing here touches
// the DOM or the network.
import {
    library_inside,
    library_repo_path,
    type Comment,
    type LibraryPlace,
    type SessionLibrary,
} from "@spinner/protocol";

import { formatRoute } from "./route.ts";

/** The root of the library routes for a session (`GET /sessions/:dir/library`, etc.). */
export function sessionLibraryBase(dir: string): string {
    return `/sessions/${encodeURIComponent(dir)}/library`;
}

/** The root of the library routes for a project's page (`GET /projects/:name/library`, etc.). */
export function projectLibraryBase(name: string): string {
    return `/projects/${encodeURIComponent(name)}/library`;
}

/** Raw bytes URL under a library base: raster images inline, everything else download. */
export function libraryRawUrl(base: string, path: string): string {
    return `${base}/raw?path=${encodeURIComponent(path)}`;
}

/** Sandboxed site URL under a library base, for HTML artifacts, PDF, audio, video and SVG. */
export function librarySiteUrl(base: string, path: string, token: string): string {
    const encoded = path.split("/").map((part) => encodeURIComponent(part)).join("/");
    return `${base}/site/${token}/${encoded}`;
}

/** Image URL: SVG and AVIF use the site route; raster images use raw. */
export function libraryImageUrl(base: string, path: string, token: string): string {
    return /\.(svg|avif)$/i.test(path)
        ? librarySiteUrl(base, path, token)
        : libraryRawUrl(base, path);
}

/** Short label for the `Project` section in the Library's places column. */
export function libraryPlaceLabel(place: LibraryPlace): string {
    return place.repo === null ? "Private library" : `${place.path}/ of ${place.repo}`;
}

/** One-line notice shown when a session reads the main checkout instead of a worktree. */
export function librarySourceNotice(library: Pick<SessionLibrary, "repo" | "source">): string {
    if (library.source !== "main") {
        return "";
    }
    const repo = library.repo ?? "the repo";
    return `Showing the main checkout of ${repo}: this session has no worktree of it.`;
}

/** Comments anchored on one document of the library: open ones by line, then resolved. */
export function libraryCommentsOn(
    comments: readonly Comment[],
    place: LibraryPlace,
    inside: string,
): Comment[] {
    const target = library_repo_path(place, inside);
    const line = (comment: Comment): number =>
        comment.anchor.kind === "library" && comment.anchor.line !== null
            ? comment.anchor.line
            : Number.MAX_SAFE_INTEGER;
    return comments
        .filter((comment) => (
            comment.anchor.kind === "library"
            && comment.anchor.repo === place.repo
            && comment.anchor.path === target
        ))
        .sort((a, b) => {
            const resolved = Number(a.state === "resolved") - Number(b.state === "resolved");
            return resolved !== 0
                ? resolved
                : line(a) - line(b) || a.created.localeCompare(b.created);
        });
}

/** Count of unresolved comments per document path inside the library folder. */
export function openLibraryCommentCounts(
    comments: readonly Comment[],
    place: LibraryPlace,
): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const comment of comments) {
        if (
            comment.state === "resolved"
            || comment.anchor.kind !== "library"
            || comment.anchor.repo !== place.repo
        ) {
            continue;
        }
        const inside = library_inside(place, comment.anchor.path);
        if (inside !== null && inside !== "") {
            counts[inside] = (counts[inside] ?? 0) + 1;
        }
    }
    return counts;
}

/** Hash address of a library document (or `""` for the root) inside a session. */
export function sessionLibraryHref(dir: string, inside: string): string {
    return formatRoute({ show: "session", dir, open: { kind: "library", path: inside } });
}

/** Hash address of a library document (or `""` for the root) on a project's page. */
export function projectLibraryHref(name: string, inside: string): string {
    return formatRoute({
        show: "page",
        page: { tab: "projects", project: name, library: inside },
    });
}
