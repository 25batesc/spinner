// `GET /sessions/:dir/files/site/<path>`: the bytes of a listed file, so an HTML page an agent
// wrote can load the JS, CSS and media beside it. The page is never a document of the daemon's
// origin. `Content-Security-Policy: sandbox` without `allow-same-origin` gives it an opaque
// origin, and the rest of the policy names this route's prefix: `'self'` is that opaque origin
// (CSP §6.6.1.6), so it matches nothing the daemon serves. The raw route is unchanged.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { SESSION_FILE_PATH_CHARS_MAX } from "@spinner/protocol";
import { FileRefusal, resolve_session_file } from "./session-files.js";

/** A non-range read larger than this is refused. A range is streamed, never buffered whole. */
export const SITE_FILE_BYTES_MAX = 64 * 1024 * 1024;
/** One read from the file, for a range and for a non-range body. */
const SITE_READ_CHUNK_BYTES = 64 * 1024;
/** A `Range` header longer than this is refused. One range, not a list. */
const RANGE_HEADER_CHARS_MAX = 128;

/** Extensions the site route serves, and the type a browser needs to run or show them. */
const SITE_TYPES: Readonly<Record<string, string>> = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".pdf": "application/pdf",
    ".wasm": "application/wasm",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".obj": "model/obj",
    // No registered type. Distinct from the unknown fallback so a model is not sniffed as HTML.
    ".fbx": "model/fbx",
};

const AUDIO_OR_VIDEO = new Set([
    ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".mp4", ".webm", ".mov",
]);

export function site_type(path: string): string {
    return SITE_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

export function site_is_media(path: string): boolean {
    return AUDIO_OR_VIDEO.has(extname(path).toLowerCase());
}

/**
 * The path under `files/site/`, decoded once. The caller still runs `resolve_session_file`:
 * this only splits the URL.
 */
export function path_under_site(dir: string, request_url: string): string {
    const pathname = new URL(request_url).pathname;
    const prefix = `/sessions/${encodeURIComponent(dir)}/files/site/`;
    if (!pathname.startsWith(prefix)) {
        throw new FileRefusal("the site path is not a file of the session", 400);
    }
    const rest = pathname.slice(prefix.length);
    if (rest === "" || rest.length > SESSION_FILE_PATH_CHARS_MAX) {
        throw new FileRefusal("the site path is not a file of the session", 400);
    }
    try {
        return decodeURIComponent(rest);
    } catch {
        throw new FileRefusal("the site path is not a file of the session", 400);
    }
}

/**
 * Origin and path prefix the browser used. A sandboxed document's `'self'` does not match
 * this origin, so the policy names it. Characters that could break out of the header are a
 * refusal: the value is copied into `Content-Security-Policy`.
 */
export function site_prefix(request_url: string, dir: string): string {
    const url = new URL(request_url);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || /[\s;,]/.test(url.host)) {
        throw new FileRefusal("the site host is not one the page can use", 400);
    }
    return `${url.origin}/sessions/${encodeURIComponent(dir)}/files/site/`;
}

/**
 * Policy for every site response except PDF. `sandbox` has no `allow-same-origin` and no
 * `allow-top-navigation`. Script and style may be inline (a single file needs them). Network
 * loads may only be this session's site prefix. `'wasm-unsafe-eval'` lets a sibling `.wasm`
 * instantiate; it does not widen the network.
 */
export function site_csp(prefix: string): string {
    const from_here = prefix;
    return [
        "sandbox allow-scripts allow-pointer-lock allow-downloads",
        "default-src 'none'",
        `script-src 'unsafe-inline' 'wasm-unsafe-eval' ${from_here}`,
        `style-src 'unsafe-inline' ${from_here}`,
        `img-src ${from_here}`,
        `media-src ${from_here}`,
        `font-src ${from_here}`,
        `connect-src ${from_here}`,
        `worker-src ${from_here}`,
        `frame-src ${from_here}`,
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self'",
    ].join("; ");
}

/**
 * A PDF is not a page. Chrome's viewer stays blank under `sandbox`, so a PDF has no sandbox
 * and no script. `nosniff` plus `application/pdf` stops the bytes running as HTML of this
 * origin. `frame-ancestors` still limits who may embed it.
 */
export function pdf_csp(): string {
    return [
        "default-src 'none'",
        "script-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self'",
    ].join("; ");
}

export function site_policy(path: string, prefix: string): string {
    return extname(path).toLowerCase() === ".pdf" ? pdf_csp() : site_csp(prefix);
}

/** Inclusive byte range, or a refusal the route answers as 416. */
export interface ByteRange {
    start: number;
    end: number;
}

/**
 * One `bytes=` range against a file of `size`. A suffix range and an open end are clamped to
 * the file. A list of ranges is refused: a media seek sends one.
 */
export function parse_byte_range(header: string, size: number): ByteRange {
    if (header.length > RANGE_HEADER_CHARS_MAX || !header.startsWith("bytes=")) {
        throw new FileRefusal("the range is not a single byte range", 416);
    }
    const spec = header.slice("bytes=".length);
    const match = /^(\d*)-(\d*)$/.exec(spec);
    if (match === null || size <= 0) {
        throw new FileRefusal("the range is not a single byte range", 416);
    }
    const start_text = match[1] ?? "";
    const end_text = match[2] ?? "";
    if (start_text === "" && end_text === "") {
        throw new FileRefusal("the range is not a single byte range", 416);
    }
    if (start_text === "") {
        const suffix = Number(end_text);
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
            throw new FileRefusal("the range is outside the file", 416);
        }
        const length = Math.min(suffix, size);
        return { start: size - length, end: size - 1 };
    }
    const start = Number(start_text);
    if (!Number.isSafeInteger(start) || start < 0 || start >= size) {
        throw new FileRefusal("the range is outside the file", 416);
    }
    const end = end_text === "" ? size - 1 : Number(end_text);
    if (!Number.isSafeInteger(end) || end < start) {
        throw new FileRefusal("the range is outside the file", 416);
    }
    return { start, end: Math.min(end, size - 1) };
}

export interface SiteFile {
    absolute: string;
    size: number;
}

/** The file's path and size. Nothing is read yet. */
export function stat_site_file(root: string, path: string): SiteFile {
    const absolute = resolve_session_file(root, path);
    const stat = statSync(absolute);
    if (!stat.isFile()) {
        throw new FileRefusal(`${path} is not a file`, 400);
    }
    return { absolute, size: stat.size };
}

/**
 * A stream of `[start, end]` inclusive. Each pull reads at most `SITE_READ_CHUNK_BYTES`.
 * The caller has already bounded `end` by the file size.
 */
export function stream_file(
    absolute: string,
    start: number,
    end: number,
): ReadableStream<Uint8Array> {
    let fd: number | null = null;
    let offset = start;
    const last = end;
    return new ReadableStream<Uint8Array>({
        start() {
            fd = openSync(absolute, "r");
        },
        pull(controller) {
            if (fd === null || offset > last) {
                controller.close();
                return;
            }
            const chunk = Math.min(SITE_READ_CHUNK_BYTES, last - offset + 1);
            const buffer = Buffer.alloc(chunk);
            const read = readSync(fd, buffer, 0, chunk, offset);
            if (read <= 0) {
                closeSync(fd);
                fd = null;
                controller.close();
                return;
            }
            offset += read;
            controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, read));
            if (offset > last) {
                closeSync(fd);
                fd = null;
                controller.close();
            }
        },
        cancel() {
            if (fd !== null) {
                closeSync(fd);
                fd = null;
            }
        },
    });
}

export function site_headers(
    path: string,
    absolute: string,
    prefix: string,
    length: number,
    extra: Record<string, string>,
): Record<string, string> {
    const name = encodeURIComponent(basename(absolute));
    return {
        "content-type": site_type(path),
        "content-disposition": `inline; filename*=UTF-8''${name}`,
        "content-length": String(length),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "accept-ranges": "bytes",
        "content-security-policy": site_policy(path, prefix),
        ...extra,
    };
}

/**
 * True when this request comes from a sandboxed artifact and is not a read of the site route.
 * `Origin: null` is the opaque origin. A `Referer` that names the site route is the same page
 * when a browser still sends one. The desktop app, the Vite proxy and the CLI do not send
 * either: the app and the dev server are same-origin to the page, and the CLI sends no Origin.
 */
export function artifact_blocked(
    method: string,
    path: string,
    headers: { origin?: string | undefined; referer?: string | undefined },
): boolean {
    const from_artifact = headers.origin === "null"
        || (headers.referer ?? "").includes("/files/site/");
    if (!from_artifact) {
        return false;
    }
    const read = method === "GET" || method === "HEAD";
    return !(read && /^\/sessions\/[^/]+\/files\/site\//.test(path));
}
