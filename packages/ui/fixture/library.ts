// The project library routes of the fixture daemon: `/sessions/:dir/library...` and
// `/projects/:name/library...`. `webshop` holds an in-repo library (`docs/` of `web`) with
// headings, a table, an image, a nested guide, and a self-contained HTML runbook; `atlas`
// holds a private library in Spinner's home.
import type { ServerResponse } from "node:http";
import { deflateSync } from "node:zlib";

import {
    code_path_hidden,
    type SessionFileEntry,
    type SessionLibrary,
    type SessionView,
} from "@spinner/protocol";

import { FIXTURE_SITE_TOKEN } from "./files.ts";

export const LIBRARY_ROUTE = /^\/(sessions|projects)\/([^/]+)\/library(\/.*)?$/;

interface FixtureDoc {
    text: string;
    mtime: string;
    raw?: Buffer | undefined;
    type?: string | undefined;
}

function crc32(buf: Buffer): number {
    let crc = ~0;
    for (const byte of buf) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
    }
    return ~crc >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
}

/** A crisp diagram PNG (640x280) so the fixture's library image renders visibly. */
function diagramPng(width: number, height: number): Buffer {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const row = y * (width * 3 + 1);
        raw[row] = 0;
        for (let x = 0; x < width; x += 1) {
            const at = row + 1 + x * 3;
            const box = (x >= 40 && x <= 200 && y >= 70 && y <= 210)
                || (x >= 250 && x <= 410 && y >= 70 && y <= 210)
                || (x >= 460 && x <= 600 && y >= 70 && y <= 210);
            const arrow = y >= 137 && y <= 143 && ((x > 200 && x < 250) || (x > 410 && x < 460));
            if (box) {
                raw[at] = 44;
                raw[at + 1] = 88;
                raw[at + 2] = 148;
            } else if (arrow) {
                raw[at] = 196;
                raw[at + 1] = 208;
                raw[at + 2] = 224;
            } else {
                raw[at] = 24;
                raw[at + 1] = 28;
                raw[at + 2] = 34;
            }
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", deflateSync(raw)),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

const SYSTEM_LAYOUT_PNG = diagramPng(640, 280);

export const WEBSHOP_ARCHITECTURE_MD = [
    "# Webshop Architecture",
    "",
    "The storefront and refund API share one domain model with strict boundaries between",
    "HTTP presentation, application use-cases and storage adapters.",
    "",
    "## Services",
    "",
    "| Service | Runtime | Owner | Responsibility |",
    "| --- | --- | --- | --- |",
    "| web | host | storefront | Checkout, order history and refund form |",
    "| api | host | payments | Refund ledger, reason validation and webhooks |",
    "| db | container | platform | Primary PostgreSQL cluster |",
    "",
    "## Further reading",
    "",
    "- See [System diagrams](diagrams.md) for the service layout.",
    "- See [Onboarding guide](guides/onboarding.md) for local setup.",
    "- Core tile cost rule lives in `src/domain/world/tile.ts`.",
    "",
].join("\n");

export const WEBSHOP_DIAGRAMS_MD = [
    "# System Diagrams",
    "",
    "Traffic flows from the web storefront to the payments API and into PostgreSQL.",
    "",
    "![System layout](system-layout.png)",
    "",
    "Back to [Webshop Architecture](architecture.md).",
    "",
].join("\n");

export const WEBSHOP_ONBOARDING_MD = [
    "# Local Onboarding",
    "",
    "Run `pnpm install` in `web` and `uv sync` in `api` before starting the services.",
    "",
    "Return to [Webshop Architecture](../architecture.md).",
    "",
].join("\n");

export const WEBSHOP_RUNBOOK_HTML = [
    "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Refund Runbook</title>",
    "<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:24px;color:#1c1c1c}",
    "h1{font-size:20px;margin:0 0 8px}table{border-collapse:collapse;width:100%}",
    "th,td{border:1px solid #d4d4d4;padding:6px 10px;text-align:left}</style></head>",
    "<body><h1>Refund Runbook</h1>",
    "<p>Steps to replay a failed refund webhook without double-crediting an order.</p>",
    "<table><thead><tr><th>Step</th><th>Command</th></tr></thead>",
    "<tbody><tr><td>1. Inspect queue</td><td><code>refunds-cli queue --failed</code></td></tr>",
    "<tr><td>2. Replay safely</td><td><code>refunds-cli replay --idempotent</code></td></tr>",
    "</tbody></table></body></html>",
].join("");

const ATLAS_NOTES_MD = [
    "# Atlas Private Notes",
    "",
    "Working notes that stay on this machine and are never committed to the company repos.",
    "",
    "## On-call quirks",
    "",
    "- The worker drains its dead-letter queue at 03:00 UTC.",
    "- Staging credentials rotate on the first Monday of each month.",
    "",
    "See [Decisions](decisions.md).",
    "",
].join("\n");

const ATLAS_DECISIONS_MD = [
    "# Atlas Decisions",
    "",
    "| Date | Topic | Decision |",
    "| --- | --- | --- |",
    "| 2026-11-12 | Queue retries | Cap exponential backoff at 15 minutes |",
    "| 2026-11-28 | API pagination | Cursor tokens only, no offset scans |",
    "",
    "Back to [Atlas Private Notes](notes.md).",
    "",
].join("\n");

const WEBSHOP_DOCS: Readonly<Record<string, FixtureDoc>> = {
    "architecture.md": { text: WEBSHOP_ARCHITECTURE_MD, mtime: "2026-12-08T10:00:00.000Z" },
    "diagrams.md": { text: WEBSHOP_DIAGRAMS_MD, mtime: "2026-12-08T09:30:00.000Z" },
    "system-layout.png": {
        text: "",
        mtime: "2026-12-08T09:30:00.000Z",
        raw: SYSTEM_LAYOUT_PNG,
        type: "image/png",
    },
    "runbook.html": {
        text: WEBSHOP_RUNBOOK_HTML,
        mtime: "2026-12-07T18:00:00.000Z",
        type: "text/html; charset=utf-8",
    },
    "guides/onboarding.md": { text: WEBSHOP_ONBOARDING_MD, mtime: "2026-12-06T12:00:00.000Z" },
};

const ATLAS_DOCS: Readonly<Record<string, FixtureDoc>> = {
    "notes.md": { text: ATLAS_NOTES_MD, mtime: "2026-12-08T08:00:00.000Z" },
    "decisions.md": { text: ATLAS_DECISIONS_MD, mtime: "2026-12-07T14:00:00.000Z" },
};

const DOCS_BY_PROJECT: Readonly<Record<string, Readonly<Record<string, FixtureDoc>>>> = {
    webshop: WEBSHOP_DOCS,
    atlas: ATLAS_DOCS,
};

function sendJson(response: ServerResponse, body: unknown, status = 200): true {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
    return true;
}

function contentType(path: string, doc: FixtureDoc): string {
    if (doc.type !== undefined) {
        return doc.type;
    }
    if (path.endsWith(".html") || path.endsWith(".htm")) {
        return "text/html; charset=utf-8";
    }
    if (path.endsWith(".png")) {
        return "image/png";
    }
    return "text/plain; charset=utf-8";
}

function entriesOf(docs: Readonly<Record<string, FixtureDoc>>): SessionFileEntry[] {
    const map = new Map<string, SessionFileEntry>();
    for (const [path, doc] of Object.entries(docs)) {
        const parts = path.split("/");
        for (let depth = 1; depth < parts.length; depth += 1) {
            const dir = parts.slice(0, depth).join("/");
            if (!map.has(dir)) {
                map.set(dir, { path: dir, kind: "dir", bytes: 0, mtime: doc.mtime });
            }
        }
        const bytes = doc.raw?.length ?? Buffer.byteLength(doc.text);
        map.set(path, { path, kind: "file", bytes, mtime: doc.mtime });
    }
    return [...map.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export class LibraryFixture {
    private readonly sessionOf: (dir: string) => SessionView | undefined;
    private readonly hasProjectLibrary: (name: string) => boolean;

    constructor(
        sessionOf: (dir: string) => SessionView | undefined,
        hasProjectLibrary: (name: string) => boolean,
    ) {
        this.sessionOf = sessionOf;
        this.hasProjectLibrary = hasProjectLibrary;
    }

    handle(
        method: string,
        path: string,
        search: string,
        body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const match = LIBRARY_ROUTE.exec(path);
        if (match === null) {
            return false;
        }
        const [, scope, key = "", rest = ""] = match;
        const decoded = decodeURIComponent(key);
        let project: string | undefined;
        let root: string;
        if (scope === "sessions") {
            const session = this.sessionOf(decoded);
            const lib: SessionLibrary | undefined = session?.library;
            if (session === undefined || lib === undefined) {
                return sendJson(response, { error: `${decoded} has no project library` }, 404);
            }
            project = session.summary.session.project;
            root = lib.source === "private"
                ? (lib.agent_path ?? `/home/fixture/.spinner/library/${project ?? ""}`)
                : `/home/fixture/.spinner/sessions/${decoded}/worktrees/`
                    + `${lib.repo ?? "web"}/${lib.path}`;
        } else {
            if (!this.hasProjectLibrary(decoded)) {
                return sendJson(response, { error: `the project ${decoded} has no library` }, 404);
            }
            project = decoded;
            root = decoded === "atlas"
                ? "/home/fixture/.spinner/library/atlas"
                : `/home/fixture/code/web/docs`;
        }
        const docs = project === undefined ? undefined : DOCS_BY_PROJECT[project];
        if (docs === undefined) {
            return sendJson(response, { error: "no project library" }, 404);
        }
        return this.serve(method, rest, search, body, root, docs, response);
    }

    private serve(
        method: string,
        rest: string,
        search: string,
        body: Record<string, unknown>,
        root: string,
        docs: Readonly<Record<string, FixtureDoc>>,
        response: ServerResponse,
    ): boolean {
        if (method === "GET" && rest === "") {
            return sendJson(response, {
                root,
                entries: entriesOf(docs),
                truncated: false,
                site_token: FIXTURE_SITE_TOKEN,
            });
        }
        if (method === "POST" && rest === "/reveal") {
            return sendJson(response, { ok: true });
        }
        const asked = new URLSearchParams(search).get("path") ?? String(body["path"] ?? "");
        if (method === "POST" && rest === "/download") {
            return sendJson(response, { saved: `/home/fixture/Downloads/${asked}` }, 201);
        }
        const sitePrefix = `/site/${FIXTURE_SITE_TOKEN}/`;
        if ((method === "GET" || method === "HEAD") && rest.startsWith(sitePrefix)) {
            const inside = decodeURIComponent(rest.slice(sitePrefix.length));
            return this.sendBytes(method, inside, docs, response, true);
        }
        if ((method === "GET" || method === "HEAD") && rest.startsWith("/site/")) {
            return sendJson(response, { error: "no file" }, 404);
        }
        if (method === "GET" && rest === "/raw") {
            return this.sendBytes("GET", asked, docs, response, false);
        }
        if (method === "GET" && rest === "/text") {
            if (asked.split("/").includes("..")) {
                return sendJson(response, { error: `${asked} leaves the project library` }, 400);
            }
            const hidden = code_path_hidden(asked, []);
            if (hidden !== null) {
                return sendJson(response, { error: `${asked} is not shown: ${hidden}` }, 403);
            }
            const doc = docs[asked];
            if (doc === undefined) {
                return sendJson(response, { error: `no file ${asked}` }, 404);
            }
            return sendJson(response, {
                path: asked,
                absolute: `${root}/${asked}`,
                text: doc.text,
                bytes: Buffer.byteLength(doc.text),
                mtime: doc.mtime,
                editable: false,
            });
        }
        return false;
    }

    private sendBytes(
        method: string,
        inside: string,
        docs: Readonly<Record<string, FixtureDoc>>,
        response: ServerResponse,
        site: boolean,
    ): boolean {
        const doc = docs[inside];
        if (doc === undefined) {
            return sendJson(response, { error: `no file ${inside}` }, 404);
        }
        const data = doc.raw ?? Buffer.from(doc.text);
        const headers: Record<string, string> = {
            "content-type": contentType(inside, doc),
            "content-length": String(data.length),
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
        };
        if (site) {
            headers["accept-ranges"] = "bytes";
            headers["content-security-policy"] =
                "sandbox allow-scripts allow-pointer-lock allow-downloads; " +
                "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; " +
                "frame-ancestors 'self'";
        }
        response.writeHead(200, headers);
        response.end(method === "HEAD" ? undefined : data);
        return true;
    }
}
