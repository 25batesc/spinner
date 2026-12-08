// The session files and the comments of the fixture daemon, for the Files view
// (`SessionFiles.tsx`). Every session has the same few files in memory: its mission, two
// documents of an EGM skill, a writeup and a log. The routes answer as the daemon's do: the
// tree, a text file, a save that a stale `mtime` refuses, reveal and download (which touch
// nothing here), and the comment threads with a reply and a resolve. No agent answers. One
// session starts with a comment on lines of its code (`code.ts`).
import type { ServerResponse } from "node:http";
import { deflateSync } from "node:zlib";

import {
    COMMENT_QUOTE_CHARS_MAX,
    COMMENT_SEND_BATCH_MAX,
    SESSION_FILE_BATCH_MAX,
    UPLOAD_BYTES_MAX,
    quote_line,
    session_file_fixed,
    session_file_name_refusal,
    session_file_sealed,
    session_file_trash_restore,
    sort_draft_comments,
    type Comment,
    type CommentSendDelivery,
    type SessionFileEntry,
    type SessionFileResponse,
    type SpinnerEvent,
} from "@spinner/protocol";

import { CODE_COMMENT_DIR, codeFileText, seededCodeComment } from "./code.ts";

export interface FilesHost {
    mission(dir: string): string;
    emit(event: SpinnerEvent): void;
}

export const FILES_ROUTE = /^\/sessions\/([^/]+)\/(files|comments)(\/.*)?$/;

/** The token the fixture puts in every session view and accepts on the site route. */
export const FIXTURE_SITE_TOKEN = "0123456789abcdef0123456789abcdef";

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
    "artifacts/refund-report/index.html": "2026-11-30T20:00:00.000Z",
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

/** A page as an agent leaves one for the operator: figures, bars and a table, no script. */
const REPORT_BARS = [
    { name: "Damaged in transit", share: 41 }, { name: "Wrong item", share: 27 },
    { name: "Changed mind", share: 19 }, { name: "Late delivery", share: 13 },
];
const REPORT_HTML = [
    "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Refunds, November</title><style>",
    "body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:28px;color:#1c1c1c}",
    "h1{font-size:22px;margin:0}p.sub{color:#777;margin:2px 0 22px}",
    ".figures{display:flex;gap:14px;margin-bottom:26px}",
    ".figure{border:1px solid #e3e1dc;border-radius:8px;padding:12px 18px;min-width:130px}",
    ".figure b{display:block;font-size:24px}.figure span{color:#777;font-size:13px}",
    ".row{display:flex;align-items:center;gap:12px;margin:8px 0}.row span{width:150px}",
    ".bar{height:18px;border-radius:3px;background:#2f6fdb}.row i{color:#777;font-style:normal}",
    "h2{font-size:16px;margin:26px 0 6px}",
    "</style></head><body><h1>Refunds, November</h1>",
    "<p class=\"sub\">What the reason field shows after two weeks, from the staging data.</p>",
    "<div class=\"figures\"><div class=\"figure\"><b>212</b><span>refunds</span></div>",
    "<div class=\"figure\"><b>$9,480</b><span>paid back</span></div>",
    "<div class=\"figure\"><b>3.1 %</b><span>of orders</span></div></div>",
    "<h2>By reason</h2>",
    ...REPORT_BARS.map(({ name, share }) => `<div class="row"><span>${name}</span>`
        + `<div class="bar" style="width:${share * 9}px"></div><i>${share} %</i></div>`),
    "<h2>Next</h2><p>Damaged items come from one carrier in 31 of 87 cases. ",
    "The export in <code>artifacts/specs</code> has the rows.</p></body></html>",
].join("");

/** The viewer seeds that are text: the page and what it loads. */
const SEEDED_SITE: Record<string, string> = {
    "artifacts/refund-report/index.html": REPORT_HTML,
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

function stringList(value: unknown): string[] | null {
    if (!Array.isArray(value)) {
        return null;
    }
    const paths: string[] = [];
    for (const item of value) {
        if (typeof item !== "string") {
            return null;
        }
        paths.push(item);
    }
    return paths;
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
    /** Empty folders the operator made. A folder that holds a file is implied by the path. */
    private readonly made = new Map<string, Set<string>>();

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
                for (let index = 1; index <= 300; index += 1) {
                    const day = String((index % 28) + 1).padStart(2, "0");
                    files.set(`artifacts/bulk/item-${index}.txt`, {
                        text: `row ${index}\n`,
                        mtime: `2026-11-${day}T12:00:00.000Z`,
                    });
                }
                files.set("artifacts/deep/specs/notes/plan.md", {
                    text: "# Plan\n\nThree folders down.\n",
                    mtime: "2026-11-18T08:00:00.000Z",
                });
                files.set("artifacts/media/tone.mp3", { text: "", mtime: SEEDED_AT });
                files.set("artifacts/media/clip.mp4", { text: "", mtime: SEEDED_AT });
                files.set("artifacts/media/sheet.pdf", { text: "%PDF-1.1\n", mtime: SEEDED_AT });
                files.set("artifacts/media/mesh.glb", { text: "", mtime: SEEDED_AT });
                const made = this.made.get(dir) ?? new Set<string>();
                made.add("artifacts/empty");
                this.made.set(dir, made);
            }
            this.files.set(dir, files);
        }
        files.set("MISSION.md", { text: this.host.mission(dir), mtime: SEEDED_AT });
        return files;
    }

    private entries(dir: string): SessionFileEntry[] {
        const entries = new Map<string, SessionFileEntry>();
        const addDir = (path: string, mtime: string): void => {
            if (path.split("/").some((part) => part.startsWith("."))) {
                return;
            }
            entries.set(path, { path, kind: "dir", bytes: 0, mtime });
        };
        for (const path of this.made.get(dir) ?? []) {
            addDir(path, SEEDED_AT);
        }
        for (const [path, file] of this.of(dir)) {
            if (path.split("/").some((part) => part.startsWith("."))) {
                continue;
            }
            const parts = path.split("/");
            for (let depth = 1; depth < parts.length; depth += 1) {
                addDir(parts.slice(0, depth).join("/"), file.mtime);
            }
            const bytes = file.raw?.length ?? Buffer.byteLength(file.text);
            entries.set(path, { path, kind: "file", bytes, mtime: file.mtime });
        }
        return [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    }

    private operate(
        dir: string, rest: string, body: Record<string, unknown>, response: ServerResponse,
    ): boolean {
        const now = new Date().toISOString();
        if (rest === "/folder") {
            return this.makeFolder(dir, body["path"], response);
        }
        if (rest === "/put") {
            return this.putFile(dir, body, now, response);
        }
        if (rest === "/rename") {
            const path = body["path"];
            const name = body["name"];
            if (typeof path !== "string" || typeof name !== "string") {
                return sendJson(response, { error: "`path` and `name` are required" }, 400);
            }
            const reason = session_file_name_refusal(name);
            if (reason !== null) {
                return sendJson(response, { error: reason }, 400);
            }
            const slash = path.lastIndexOf("/");
            const folder = slash < 0 ? "" : path.slice(0, slash);
            const to = folder === "" ? name : `${folder}/${name}`;
            return this.applyMoves(dir, [{ from: path, to }], "rename", response);
        }
        if (rest === "/trash") {
            const paths = stringList(body["paths"]);
            if (paths === null) {
                return sendJson(response, { error: "`paths` must be a list of paths" }, 400);
            }
            const stamp = now.replace(/:/g, "");
            return this.applyMoves(dir, paths.map((path) => ({
                from: path, to: `.trash/${stamp}/${path}`,
            })), "trash", response);
        }
        if (rest === "/untrash") {
            return this.untrash(dir, body["items"], response);
        }
        const from = stringList(body["from"]);
        const to = body["to"];
        if (from === null || typeof to !== "string") {
            return sendJson(response, { error: "`from` must be a list of paths" }, 400);
        }
        return this.applyMoves(dir, from.map((path) => {
            const name = path.slice(path.lastIndexOf("/") + 1);
            return { from: path, to: to === "" ? name : `${to}/${name}` };
        }), "move", response);
    }

    private present(dir: string, path: string): boolean {
        if (this.of(dir).has(path) || this.made.get(dir)?.has(path) === true) {
            return true;
        }
        const prefix = `${path}/`;
        for (const key of this.of(dir).keys()) {
            if (key.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    private untrash(dir: string, value: unknown, response: ServerResponse): boolean {
        if (!Array.isArray(value)) {
            return sendJson(response, { error: "`items` must be a list of { from, to }" }, 400);
        }
        const pairs: { from: string; to: string }[] = [];
        for (const item of value) {
            if (typeof item !== "object" || item === null || Array.isArray(item)) {
                return sendJson(response, { error: "`items` must be a list of { from, to }" }, 400);
            }
            const from = Reflect.get(item, "from");
            const to = Reflect.get(item, "to");
            if (typeof from !== "string" || typeof to !== "string") {
                return sendJson(response, { error: "`items` must be a list of { from, to }" }, 400);
            }
            const encoded = session_file_trash_restore(from);
            if (encoded === null) {
                const error = `${from} is not in the trash of this session`;
                return sendJson(response, { error }, 400);
            }
            if (to !== encoded) {
                return sendJson(response, { error: `${from} does not restore to ${to}` }, 400);
            }
            if (!this.present(dir, from)) {
                return sendJson(response, { error: `no file ${from}` }, 404);
            }
            if (session_file_fixed(to)) {
                const error = `Spinner keeps ${to}; it cannot be restored`;
                return sendJson(response, { error }, 409);
            }
            if (this.present(dir, to)) {
                return sendJson(response, { error: `${to} already exists` }, 409);
            }
            pairs.push({ from, to });
        }
        if (pairs.length > SESSION_FILE_BATCH_MAX) {
            const error = `a request can move at most ${SESSION_FILE_BATCH_MAX} files`;
            return sendJson(response, { error }, 400);
        }
        for (const pair of pairs) {
            this.relocate(dir, pair.from, pair.to);
            this.followComments(dir, pair.from, pair.to);
        }
        return sendJson(response, { ok: true, restored: pairs });
    }

    private applyMoves(
        dir: string,
        pairs: { from: string; to: string }[],
        kind: "move" | "rename" | "trash",
        response: ServerResponse,
    ): boolean {
        if (pairs.length === 0) {
            return sendJson(response, { error: "name at least one file" }, 400);
        }
        if (pairs.length > SESSION_FILE_BATCH_MAX) {
            const error = `a request can move at most ${SESSION_FILE_BATCH_MAX} files`;
            return sendJson(response, { error }, 400);
        }
        const files = this.of(dir);
        for (const pair of pairs) {
            if (!this.present(dir, pair.from)) {
                return sendJson(response, { error: `no file ${pair.from}` }, 404);
            }
            if (session_file_fixed(pair.from)) {
                const verb = kind === "rename" ? "renamed" : kind === "trash" ? "trashed" : "moved";
                const error = `Spinner keeps ${pair.from}; it cannot be ${verb}`;
                return sendJson(response, { error }, 409);
            }
            if (kind === "move") {
                const slash = pair.to.lastIndexOf("/");
                const folder = slash < 0 ? "" : pair.to.slice(0, slash);
                if (session_file_sealed(folder)) {
                    const error = `Spinner keeps ${folder}; it cannot be written into`;
                    return sendJson(response, { error }, 409);
                }
                if (folder !== "" && this.of(dir).has(folder)) {
                    return sendJson(response, { error: `${folder} is not a folder` }, 400);
                }
                if (folder !== "" && !this.present(dir, folder)) {
                    return sendJson(response, { error: `no file ${folder}` }, 404);
                }
                if (pair.from === folder || folder.startsWith(`${pair.from}/`)) {
                    const error = `${pair.from} cannot be moved into itself`;
                    return sendJson(response, { error }, 409);
                }
            }
            if (pair.to === pair.from || this.present(dir, pair.to) || files.has(pair.to)) {
                return sendJson(response, { error: `${pair.to} already exists` }, 409);
            }
        }
        for (const pair of pairs) {
            this.relocate(dir, pair.from, pair.to);
            this.followComments(dir, pair.from, pair.to);
        }
        const key = kind === "trash" ? "trashed" : kind === "rename" ? "path" : "moved";
        if (kind === "rename") {
            return sendJson(response, { ok: true, path: pairs[0]?.to ?? "" });
        }
        return sendJson(response, { ok: true, [key]: pairs });
    }

    private relocate(dir: string, from: string, to: string): void {
        const files = this.of(dir);
        const prefix = `${from}/`;
        const moved: [string, StoredFile][] = [];
        for (const [path, file] of files) {
            if (path === from || path.startsWith(prefix)) {
                moved.push([path, file]);
            }
        }
        for (const [path] of moved) {
            files.delete(path);
        }
        for (const [path, file] of moved) {
            const next = path === from ? to : `${to}${path.slice(from.length)}`;
            files.set(next, { ...file, mtime: new Date().toISOString() });
        }
        const made = this.made.get(dir);
        if (made === undefined) {
            return;
        }
        const next = new Set<string>();
        for (const path of made) {
            if (path === from) {
                next.add(to);
            } else if (path.startsWith(prefix)) {
                next.add(`${to}${path.slice(from.length)}`);
            } else {
                next.add(path);
            }
        }
        this.made.set(dir, next);
    }

    private followComments(dir: string, from: string, to: string): void {
        const list = this.comments.get(dir);
        if (list === undefined) {
            return;
        }
        for (const comment of list) {
            if (comment.anchor.kind !== "doc") {
                continue;
            }
            const path = comment.anchor.path;
            if (path === from || path.startsWith(`${from}/`)) {
                comment.anchor = { ...comment.anchor, path: `${to}${path.slice(from.length)}` };
            }
        }
    }

    private makeFolder(dir: string, path: unknown, response: ServerResponse): boolean {
        if (typeof path !== "string" || path === "") {
            return sendJson(response, { error: "`path` must name the new folder" }, 400);
        }
        const name = path.slice(path.lastIndexOf("/") + 1);
        const reason = session_file_name_refusal(name);
        if (reason !== null) {
            return sendJson(response, { error: reason }, 400);
        }
        if (session_file_fixed(path)) {
            const error = `Spinner keeps ${path}; it cannot be created`;
            return sendJson(response, { error }, 409);
        }
        const slash = path.lastIndexOf("/");
        const parent = slash < 0 ? "" : path.slice(0, slash);
        if (session_file_sealed(parent)) {
            const error = `Spinner keeps ${parent}; it cannot be written into`;
            return sendJson(response, { error }, 409);
        }
        if (parent !== "" && !this.present(dir, parent)) {
            return sendJson(response, { error: `no file ${parent}` }, 404);
        }
        if (this.present(dir, path)) {
            return sendJson(response, { error: `${path} already exists` }, 409);
        }
        const made = this.made.get(dir) ?? new Set<string>();
        made.add(path);
        this.made.set(dir, made);
        return sendJson(response, { ok: true, path }, 201);
    }

    private putFile(
        dir: string, body: Record<string, unknown>, now: string, response: ServerResponse,
    ): boolean {
        const folder = body["folder"];
        const name = body["name"];
        const data = body["data"];
        if (typeof folder !== "string" || typeof name !== "string" || typeof data !== "string") {
            return sendJson(response, { error: "`folder`, `name` and `data` are required" }, 400);
        }
        const reason = session_file_name_refusal(name);
        if (reason !== null) {
            return sendJson(response, { error: reason }, 400);
        }
        if (session_file_sealed(folder)) {
            const error = `Spinner keeps ${folder}; it cannot be written into`;
            return sendJson(response, { error }, 409);
        }
        if (folder !== "" && !this.present(dir, folder)) {
            return sendJson(response, { error: `no file ${folder}` }, 404);
        }
        if (this.of(dir).has(folder)) {
            return sendJson(response, { error: `${folder} is not a folder` }, 400);
        }
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
            return sendJson(response, { error: "`data` must be the file as base64" }, 400);
        }
        const bytes = Buffer.from(data, "base64");
        if (bytes.length > UPLOAD_BYTES_MAX) {
            const error = `the file is larger than ${UPLOAD_BYTES_MAX} bytes`;
            return sendJson(response, { error }, 413);
        }
        const path = folder === "" ? name : `${folder}/${name}`;
        if (session_file_fixed(path)) {
            const error = `Spinner keeps ${path}; it cannot be written`;
            return sendJson(response, { error }, 409);
        }
        if (this.of(dir).has(path)) {
            return sendJson(response, { error: `${path} already exists` }, 409);
        }
        this.of(dir).set(path, { text: bytes.toString("utf8"), raw: bytes, mtime: now });
        return sendJson(response, { ok: true, path }, 201);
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
        if (method === "POST" && (rest === "/move" || rest === "/rename"
            || rest === "/folder" || rest === "/trash" || rest === "/untrash"
            || rest === "/put")) {
            return this.operate(dir, rest, body, response);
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
        const site_prefix = `/site/${FIXTURE_SITE_TOKEN}/`;
        if (method === "GET" && rest.startsWith(site_prefix)) {
            return this.site(dir, rest.slice(site_prefix.length), response);
        }
        if (method === "GET" && rest.startsWith("/site/")) {
            return sendJson(response, { error: "no file" }, 404);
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

    /** The comments of a session; one session starts with a comment on lines of code. */
    private commentsOf(dir: string): Comment[] {
        let list = this.comments.get(dir);
        if (list === undefined) {
            list = dir === CODE_COMMENT_DIR ? [seededCodeComment("web")] : [];
            this.comments.set(dir, list);
        }
        return list;
    }

    private commentsRoute(
        method: string, dir: string, rest: string, body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const list = this.commentsOf(dir);
        if (method === "GET" && rest === "") {
            return sendJson(response, { comments: [...list].reverse() });
        }
        const now = new Date().toISOString();
        if (method === "POST" && rest === "") {
            const draft = body["draft"] === true;
            const anchor = this.placeAnchor(dir, body["anchor"] as Comment["anchor"]);
            const nextId = list.reduce(
                (max, item) => Math.max(max, Number(item.id.slice(1)) || 0), 0,
            ) + 1;
            const comment: Comment = {
                id: `c${nextId}`,
                agent: String(body["agent"]),
                state: draft ? "draft" : "open",
                waiting_on: draft ? "none" : "agent",
                anchor,
                messages: [{ author: "operator", text: String(body["text"]), created: now }],
                created: now,
                updated: now,
            };
            this.comments.set(dir, [...list, comment]);
            this.changed(dir, comment);
            return sendJson(
                response,
                draft ? { comment } : { comment, delivered: "started" },
                201,
            );
        }
        if (method === "POST" && rest === "/send") {
            const rawIds = Array.isArray(body["ids"]) ? body["ids"].map(String) : null;
            const wanted = rawIds === null ? null : new Set(rawIds);
            const drafts = sort_draft_comments(
                list.filter((item) => item.state === "draft"
                    && (wanted === null || wanted.has(item.id))),
            );
            if (drafts.length === 0) {
                return sendJson(response, { error: "No draft comments to send." }, 409);
            }
            const byAgent = new Map<string, Comment[]>();
            for (const draft of drafts) {
                const group = byAgent.get(draft.agent) ?? [];
                group.push(draft);
                byAgent.set(draft.agent, group);
            }
            const deliveries: CommentSendDelivery[] = [];
            for (const [agent, group] of byAgent) {
                for (let offset = 0; offset < group.length; offset += COMMENT_SEND_BATCH_MAX) {
                    const chunk = group.slice(offset, offset + COMMENT_SEND_BATCH_MAX);
                    for (const item of chunk) {
                        item.state = "open";
                        item.waiting_on = "agent";
                        item.updated = now;
                    }
                    deliveries.push({
                        agent,
                        ids: chunk.map((item) => item.id),
                        delivered: "started",
                    });
                }
            }
            const last = drafts[drafts.length - 1];
            if (last !== undefined) {
                this.changed(dir, last);
            }
            return sendJson(response, { comments: drafts, deliveries });
        }
        const [, editId] = /^\/([^/]+)$/.exec(rest) ?? [];
        if (editId !== undefined && (method === "PUT" || method === "DELETE")) {
            const index = list.findIndex((item) => item.id === editId);
            const comment = index < 0 ? undefined : list[index];
            if (comment === undefined) {
                return sendJson(response, { error: `no comment ${editId}` }, 404);
            }
            if (comment.state !== "draft") {
                return sendJson(
                    response,
                    { error: `comment ${comment.id} was already sent` },
                    409,
                );
            }
            if (method === "PUT") {
                const text = String(body["text"] ?? "").trim();
                if (text === "") {
                    return sendJson(response, { error: "`text` must not be empty" }, 400);
                }
                const first = comment.messages[0];
                if (first !== undefined) {
                    first.text = text;
                }
                comment.updated = now;
                this.changed(dir, comment);
                return sendJson(response, { comment });
            }
            list.splice(index, 1);
            this.changed(dir, comment);
            return sendJson(response, { deleted: comment.id });
        }
        const [, id, verb] = /^\/([^/]+)\/(reply|resolve)$/.exec(rest) ?? [];
        const comment = list.find((item) => item.id === id);
        if (method !== "POST" || comment === undefined) {
            return sendJson(response, { error: `no comment ${id ?? ""}` }, 404);
        }
        if (comment.state === "draft") {
            return sendJson(response, { error: `comment ${comment.id} is a draft` }, 409);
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

    /** Fills `line` for doc/library comments and `quote` for code comments from fixture files. */
    private placeAnchor(dir: string, anchor: Comment["anchor"]): Comment["anchor"] {
        if (anchor.kind === "doc") {
            const stored = this.of(dir).get(anchor.path);
            const line = stored === undefined ? null : quote_line(stored.text, anchor.quote);
            return { ...anchor, line };
        }
        if (anchor.kind === "library") {
            const source = codeFileText(anchor.path);
            const line = source === undefined ? null : quote_line(source, anchor.quote);
            return { ...anchor, line };
        }
        if (anchor.kind === "code" && anchor.quote === "") {
            const source = codeFileText(anchor.path);
            if (source !== undefined) {
                const quote = source.split("\n")
                    .slice(anchor.first - 1, anchor.last)
                    .join("\n")
                    .slice(0, COMMENT_QUOTE_CHARS_MAX);
                return { ...anchor, quote };
            }
        }
        return anchor;
    }

    private changed(dir: string, comment: Comment): void {
        this.host.emit({
            type: "comment.updated", ts: comment.updated, session: dir, id: comment.id,
            state: comment.state, waiting_on: comment.waiting_on, author: "operator",
        });
    }
}
