// The session files and the comments of the fixture daemon, for the Files view
// (`SessionFiles.tsx`). Every session has the same few files in memory: its mission, two
// documents of an EGM skill, a writeup and a log. The routes answer as the daemon's do: the
// tree, a text file, a save that a stale `mtime` refuses, reveal and download (which touch
// nothing here), and the comment threads with a reply and a resolve. No agent answers.
import type { ServerResponse } from "node:http";
import { deflateSync } from "node:zlib";

import type {
    Comment, SessionFileEntry, SessionFileResponse, SpinnerEvent,
} from "@spinner/protocol";

export interface FilesHost {
    mission(dir: string): string;
    emit(event: SpinnerEvent): void;
}

export const FILES_ROUTE = /^\/sessions\/([^/]+)\/(files|comments)(\/.*)?$/;

/** The home the fixture's absolute paths name. */
const HOME = "/home/fixture/.spinner/sessions";
const SEEDED_AT = "2026-10-20T10:00:00.000Z";
/** A session with only the mission, so the library's empty sentence can be seen. */
const EMPTY_DIR = "s001-bootstrap";

const LONG_LINE = "GET /exports/rows?format=csv&sort=updated"
    + "&filter=status:open&cols=id,name,owner,updated,status HTTP/1.1";

/** A document long enough to judge the measure, a table and a code block. */
const CONTRACT = [
    "# Export contract", "",
    "The list page streams a CSV of the rows the operator is looking at, with the same",
    "filters, the same sort and the same column order as the screen, and it does not",
    "load the whole table into the browser before the first byte goes out.", "",
    "## Columns", "",
    "| Column | Source | Type | Empty | Notes |",
    "| --- | --- | --- | --- | --- |",
    "| id | rows.id | text | never | Stable across exports |",
    "| name | rows.name | text | blank | The label on the list |",
    "| owner | agents.name | text | blank | Who last edited the row |",
    "| updated | rows.updated | time | never | UTC, minute precision |",
    "| status | rows.status | enum | never | open, held or done |",
    "",
    "## Request", "",
    "```http",
    LONG_LINE,
    "```", "",
    "## Checks", "",
    "- [x] The header row is the column names.",
    "- [ ] The stream ends when the filter is exhausted.",
    "- [ ] A held row is omitted, not written as an empty line.", "",
    "### Why a stream", "",
    "A file built in the browser stalls once the list passes a few thousand rows, and the",
    "operator is sitting there waiting for a download that has not started.", "",
].join("\n");

function spec(title: string, body: string): string {
    return `# ${title}\n\n${body}\n`;
}

function seededTexts(): Record<string, string> {
    const texts: Record<string, string> = {
        "egm/concepts_brief.md": [
            "# CSV export: concepts", "", "## Overview", "",
            "The list page gets an export of the rows it shows.", "",
            "## Options", "",
            "- A streamed CSV from the API.",
            "- A file built in the browser.", "",
            "See the [review](reviews/critic_report.md).", "",
        ].join("\n"),
        "egm/reviews/critic_report.md": "# Critic report\n\nFinding 1: no row limit.\n",
        "artifacts/team-writeup.md": "# Writeup\n\nWhat changed this week, for the team.\n",
        "artifacts/local-test/run.log": "ok 12 tests\n",
        "artifacts/specs/export-contract.md": CONTRACT,
        "artifacts/specs/row-cap.md": spec("Row cap", "The export stops at 50,000 rows."),
        "artifacts/specs/filters.md": spec("Filters", "The same filter string as the list."),
        "artifacts/specs/streaming.md": spec("Streaming", "The first byte leaves at once."),
        "artifacts/specs/columns.md": spec("Columns", "Five columns, in the screen's order."),
        "artifacts/specs/empty-export.md": spec("Empty export", "A header and no rows."),
        "artifacts/specs/auth.md": spec("Auth", "The export uses the list's session."),
        "artifacts/specs/changelog.md": spec("Changelog", "Note the cap in the notes."),
        "design/export-button.md": spec("Export button", "A quiet button at the end of the bar."),
        "design/empty-list.md": spec("Empty list", "The button stays, and says there is nothing."),
        "design/tokens.md": spec("Tokens", "The button uses the accent, not a new colour."),
        "design/motion.md": spec("Motion", "No spinner until the stream has waited a second."),
        "design/notes.html": "<h1>Notes</h1><p>A page the agents left beside the shots.</p>",
        "AGENTS.md": "# Agents\n\nThe lead owns the plan.\n",
        "session.yaml": "id: s213\nslug: csv-seeded\n",
        "agents/lead/BRIEF.md": "# Brief\n\nKeep the export streaming.\n",
        "inbox/130849-bot-lead.md": "# Note\n\nThe cap is 50,000.\n",
        "threads/review.md": "# Review\n\nOpen: the empty list.\n",
        "skills/egm/SKILL.md": "# EGM\n\nA skill the session carries.\n",
        "stack/compose.yaml": "services:\n  api:\n    image: api\n",
    };
    const folders = [
        "artifacts/local-test/endpoints-v3",
        "artifacts/pr/export",
        "artifacts/runs/nightly",
    ];
    for (const folder of folders) {
        texts[`${folder}/result.json`] = "{\"ok\": true}\n";
        texts[`${folder}/rows.jsonl`] = "{\"id\": 1}\n{\"id\": 2}\n";
        texts[`${folder}/query.sql`] = "select id, name from rows;\n";
        texts[`${folder}/check.py`] = "print('ok')\n";
        texts[`${folder}/sample.csv`] = "id,name\n1,a\n";
        texts[`${folder}/run.log`] = `${LONG_LINE}\nok\n`;
        texts[`${folder}/run.out`] = "passed\n";
        texts[`${folder}/notes.txt`] = "scratch\n";
    }
    return texts;
}

const DOC_MTIME: Record<string, string> = {
    "artifacts/specs/export-contract.md": "2026-11-30T21:10:00.000Z",
    "artifacts/specs/row-cap.md": "2026-11-30T18:00:00.000Z",
    "artifacts/specs/filters.md": "2026-11-29T16:00:00.000Z",
    "design/export-button.md": "2026-11-30T12:00:00.000Z",
    "design/empty-list.md": "2026-11-28T09:00:00.000Z",
    "egm/concepts_brief.md": "2026-11-27T11:00:00.000Z",
    "artifacts/team-writeup.md": "2026-11-22T11:00:00.000Z",
};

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

/** A small gradient, so the image viewer has something to show. */
function png(width: number, height: number): Buffer {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const row = y * (width * 3 + 1);
        raw[row] = 0;
        for (let x = 0; x < width; x += 1) {
            const at = row + 1 + x * 3;
            raw[at] = 36 + Math.floor((x / width) * 140);
            raw[at + 1] = 72 + Math.floor((y / height) * 80);
            raw[at + 2] = 150;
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

const IMAGE = png(640, 280);

// Viewers: an interactive page with a sibling script and stylesheet, a tone, a binary.
const DEMO_HTML = [
    "<!DOCTYPE html>",
    "<html><head><link rel=\"stylesheet\" href=\"demo.css\"></head>",
    "<body><p id=\"count\">0</p><canvas id=\"pad\" width=\"320\" height=\"120\"></canvas>",
    "<script src=\"demo.js\"></script></body></html>",
].join("");
const DEMO_JS = [
    "const count = document.querySelector('#count');",
    "const pad = document.querySelector('#pad');",
    "const pen = pad.getContext('2d');",
    "let n = 0;",
    "function mark(text) {",
    "  n += 1;",
    "  count.textContent = String(n) + ' ' + text;",
    "  pen.fillStyle = '#1a6';",
    "  pen.fillRect(8, 8, 80, 40);",
    "  pen.fillStyle = '#fff';",
    "  pen.fillText(text, 16, 32);",
    "}",
    "pad.addEventListener('click', () => mark('click'));",
    "window.addEventListener('keydown', (event) => mark(event.key));",
].join("\n");
const DEMO_CSS = "body { font: 16px sans-serif; margin: 12px; } canvas { border: 1px solid #ccc; }";

function toneWav(): Buffer {
    const samples = 800;
    const data = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i += 1) {
        const value = Math.sin((2 * Math.PI * 440 * i) / 8000) * 8000;
        data.writeInt16LE(value | 0, i * 2);
    }
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(8000, 24);
    header.writeUInt32LE(16000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

/** The viewer seeds that are text: the page and what it loads. */
const SEEDED_SITE: Record<string, string> = {
    "artifacts/demo/index.html": DEMO_HTML,
    "artifacts/demo/demo.js": DEMO_JS,
    "artifacts/demo/demo.css": DEMO_CSS,
};

const SEEDED_BYTES: Record<string, Buffer> = {
    "artifacts/tone.wav": toneWav(),
    "artifacts/pack.bin": Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]),
};

function fixtureType(path: string): string {
    if (path.endsWith(".html")) {
        return "text/html; charset=utf-8";
    }
    if (path.endsWith(".js")) {
        return "text/javascript; charset=utf-8";
    }
    if (path.endsWith(".css")) {
        return "text/css; charset=utf-8";
    }
    if (path.endsWith(".wav")) {
        return "audio/wav";
    }
    return "application/octet-stream";
}

function sendJson(response: ServerResponse, body: unknown, status = 200): true {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
    return true;
}

interface StoredFile {
    text: string;
    mtime: string;
    raw?: Buffer | undefined;
    type?: string | undefined;
}

export class FilesFixture {
    private readonly files = new Map<string, Map<string, StoredFile>>();
    private readonly comments = new Map<string, Comment[]>();

    constructor(private readonly host: FilesHost) {}

    /** The files of a session, seeded at the first look. */
    private of(dir: string): Map<string, StoredFile> {
        let files = this.files.get(dir);
        if (files === undefined) {
            files = new Map();
            if (dir !== EMPTY_DIR) {
                const texts = { ...seededTexts(), ...SEEDED_SITE };
                for (const [path, text] of Object.entries(texts)) {
                    files.set(path, { text, mtime: DOC_MTIME[path] ?? SEEDED_AT });
                }
                files.set("design/export-button.png", {
                    text: "", mtime: "2026-11-30T15:00:00.000Z",
                    raw: IMAGE, type: "image/png",
                });
                for (const [path, raw] of Object.entries(SEEDED_BYTES)) {
                    files.set(path, { text: "", raw, mtime: SEEDED_AT });
                }
            }
            this.files.set(dir, files);
        }
        files.set("MISSION.md", { text: this.host.mission(dir), mtime: SEEDED_AT });
        return files;
    }

    private entries(dir: string): SessionFileEntry[] {
        const entries = new Map<string, SessionFileEntry>();
        for (const [path, file] of this.of(dir)) {
            const parts = path.split("/");
            for (let depth = 1; depth < parts.length; depth += 1) {
                const above = parts.slice(0, depth).join("/");
                entries.set(above, { path: above, kind: "dir", bytes: 0, mtime: file.mtime });
            }
            const bytes = file.raw?.length ?? file.text.length;
            entries.set(path, { path, kind: "file", bytes, mtime: file.mtime });
        }
        return [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    }

    private file(dir: string, path: string): SessionFileResponse | null {
        const file = this.of(dir).get(path);
        if (file === undefined) {
            return null;
        }
        return {
            path, absolute: `${HOME}/${dir}/${path}`, text: file.text, bytes: file.text.length,
            mtime: file.mtime, editable: path !== "MISSION.md",
        };
    }

    /** Answers a files or a comments route; false when `path` is neither. */
    handle(
        method: string, path: string, search: string, body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const match = FILES_ROUTE.exec(path);
        if (match === null) {
            return false;
        }
        const [, dir = "", area, rest = ""] = match;
        return area === "files"
            ? this.filesRoute(method, dir, rest, search, body, response)
            : this.commentsRoute(method, dir, rest, body, response);
    }

    private filesRoute(
        method: string, dir: string, rest: string, search: string,
        body: Record<string, unknown>, response: ServerResponse,
    ): boolean {
        const asked = new URLSearchParams(search).get("path") ?? String(body["path"] ?? "");
        if (method === "GET" && rest === "") {
            const root = `${HOME}/${dir}`;
            return sendJson(response, { root, entries: this.entries(dir), truncated: false });
        }
        if (method === "POST" && rest === "/reveal") {
            return sendJson(response, { ok: true });
        }
        if (method === "GET" && rest === "/raw") {
            const stored = this.of(dir).get(asked);
            if (stored === undefined) {
                return sendJson(response, { error: `no file ${asked}` }, 404);
            }
            const body = stored.raw ?? Buffer.from(stored.text);
            const type = stored.type ?? "text/plain; charset=utf-8";
            response.writeHead(200, { "content-type": type });
            response.end(body);
            return true;
        }
        if (method === "GET" && rest.startsWith("/site/")) {
            return this.site(dir, rest.slice("/site/".length), response);
        }
        const file = this.file(dir, asked);
        if (file === null) {
            return sendJson(response, { error: `no file ${asked}` }, 404);
        }
        if (method === "GET" && rest === "/text") {
            return sendJson(response, file);
        }
        if (method === "POST" && rest === "/download") {
            return sendJson(response, { saved: `/home/fixture/Downloads/${asked}` }, 201);
        }
        if (method === "PUT" && rest === "/text") {
            if (!file.editable || body["mtime"] !== file.mtime) {
                const reason = file.editable
                    ? `${asked} changed since you opened it; reload it first`
                    : `Spinner writes ${asked}; ask the lead to change it`;
                return sendJson(response, { error: reason }, 409);
            }
            const mtime = new Date().toISOString();
            this.of(dir).set(asked, { text: String(body["text"] ?? ""), mtime });
            return sendJson(response, this.file(dir, asked));
        }
        return false;
    }

    /** The site route the Files viewers load. Same content types as the daemon, no API. */
    private site(dir: string, encoded: string, response: ServerResponse): boolean {
        let path = encoded;
        try {
            path = decodeURIComponent(encoded);
        } catch {
            return sendJson(response, { error: "bad path" }, 400);
        }
        const stored = this.of(dir).get(path);
        if (stored === undefined) {
            return sendJson(response, { error: `no file ${path}` }, 404);
        }
        const body = stored.raw ?? Buffer.from(stored.text);
        const type = fixtureType(path);
        response.writeHead(200, {
            "content-type": type,
            "content-length": String(body.length),
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
            "accept-ranges": "bytes",
        });
        response.end(body);
        return true;
    }

    private commentsRoute(
        method: string, dir: string, rest: string, body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const list = this.comments.get(dir) ?? [];
        if (method === "GET" && rest === "") {
            return sendJson(response, { comments: [...list].reverse() });
        }
        const now = new Date().toISOString();
        if (method === "POST" && rest === "") {
            const comment: Comment = {
                id: `c${list.length + 1}`, agent: String(body["agent"]), state: "open",
                waiting_on: "agent", anchor: body["anchor"] as Comment["anchor"],
                messages: [{ author: "operator", text: String(body["text"]), created: now }],
                created: now, updated: now,
            };
            this.comments.set(dir, [...list, comment]);
            this.changed(dir, comment);
            return sendJson(response, { comment, delivered: "started" }, 201);
        }
        const [, id, verb] = /^\/([^/]+)\/(reply|resolve)$/.exec(rest) ?? [];
        const comment = list.find((item) => item.id === id);
        if (method !== "POST" || comment === undefined) {
            return sendJson(response, { error: `no comment ${id ?? ""}` }, 404);
        }
        if (verb === "resolve") {
            comment.state = "resolved";
        } else {
            comment.messages.push({ author: "operator", text: String(body["text"]), created: now });
        }
        comment.updated = now;
        this.changed(dir, comment);
        return sendJson(response, { comment });
    }

    private changed(dir: string, comment: Comment): void {
        this.host.emit({
            type: "comment.updated", ts: comment.updated, session: dir, id: comment.id,
            state: comment.state, waiting_on: comment.waiting_on, author: "operator",
        });
    }
}
