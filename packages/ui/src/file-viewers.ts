// URLs and the text-fetch rule for the Files viewers. `viewerOf` stays in `session-files.ts`.
import { rawUrl, type FileViewer } from "./session-files.ts";

/** The site route. `token` is `SessionView.files_site_token`. Relative links stay under it. */
export function siteUrl(dir: string, path: string, token: string): string {
    const encoded = path.split("/").map((part) => encodeURIComponent(part)).join("/");
    return `/sessions/${encodeURIComponent(dir)}/files/site/${token}/${encoded}`;
}

/**
 * An image the raw route shows inline stays there. SVG and AVIF are images too, but the raw
 * route would download them, so they use the site route. The tag is always `<img>`, never
 * the markup inlined into the page.
 */
export function imageUrl(dir: string, path: string, token: string): string {
    return /\.(svg|avif)$/i.test(path) ? siteUrl(dir, path, token) : rawUrl(dir, path);
}

/** True when the reader must load the file as text. A page does that only in source mode. */
export function readsAsText(viewer: FileViewer, source: boolean): boolean {
    return viewer === "text" || viewer === "markdown" || (viewer === "page" && source);
}

/** A Markdown image of one of these opens in the Files view instead of loading as an image. */
export function opensInFiles(viewer: FileViewer): boolean {
    return viewer === "page" || viewer === "audio" || viewer === "video";
}
