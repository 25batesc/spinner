// The operator's filing of a session directory: move, rename, a new folder, trash and a
// file dropped in from the desktop. Trash moves into `.trash` and never deletes. Every
// refusal is decided before the first rename, so a refused request changes nothing. A doc
// comment follows a move; an agent is not told (docs/SESSION_PROTOCOL.md, 2026-11-30).
import assert from "node:assert/strict";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    realpathSync,
    renameSync,
    rmdirSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import type { Context, Hono } from "hono";
import {
    SESSION_FILE_BATCH_MAX,
    SESSION_FILE_PATH_CHARS_MAX,
    UPLOAD_BYTES_MAX,
    session_file_fixed,
    session_file_listed,
    session_file_name_refusal,
    session_file_sealed,
    session_file_trash_restore,
    type SessionFileMoved,
    type SessionFileMoveResponse,
    type SessionFilePutResponse,
    type SessionFileRenameResponse,
    type SessionFileFolderResponse,
    type SessionFileTrashResponse,
    type SessionFileUntrashResponse,
    type SessionSummary,
} from "@spinner/protocol";
import { list_comments, rewrite_doc_paths, session_comments } from "../agents/comments.js";
import { write_session_field } from "../store/session-store.js";
import { FileRefusal, in_plans_library, resolve_session_file } from "./session-files.js";

/** How many stamp suffixes a trash tries before it gives up. */
const TRASH_STAMP_MAX = 20;
/** Base64 is 4/3 of the bytes, plus the folder, the name and the JSON wrapper. */
const PUT_BODY_CHARS_MAX = Math.ceil((UPLOAD_BYTES_MAX * 4) / 3) + 8192;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export { PUT_BODY_CHARS_MAX };

interface Planned {
    from: string;
    to: string;
    source: string;
    dest: string;
}

function refuse_name(name: string): void {
    const reason = session_file_name_refusal(name);
    if (reason !== null) {
        throw new FileRefusal(reason, 400);
    }
}

/**
 * The plans library is outside the session directory: its files open, save and download,
 * but a move, a rename, a trash or a new file there would act on a path the session does
 * not have.
 */
function refuse_plans_library(root: string, path: string): void {
    if (in_plans_library(root, path)) {
        throw new FileRefusal(
            `${path} is in the plans library; it opens and saves here, and it is moved or ` +
            "deleted in the file manager (reveal)",
            409,
        );
    }
}

function kept(path: string, verb: string): FileRefusal {
    return new FileRefusal(`Spinner keeps ${path}; it cannot be ${verb}`, 409);
}

/** A listed path that is a real file or folder inside the session, not a link. */
function locate(root: string, path: string): { absolute: string; dir: boolean } {
    if (path === "") {
        throw new FileRefusal("the session directory cannot be moved", 400);
    }
    refuse_plans_library(root, path);
    resolve_session_file(root, path);
    const absolute = join(root, path);
    let cursor = "";
    for (const part of path.split("/")) {
        cursor = cursor === "" ? part : `${cursor}/${part}`;
        let stat;
        try {
            stat = lstatSync(join(root, cursor));
        } catch {
            throw new FileRefusal(`no file ${path}`, 404);
        }
        if (stat.isSymbolicLink()) {
            throw new FileRefusal(`${path} is not a file of the session`, 400);
        }
    }
    const stat = lstatSync(absolute);
    if (!stat.isFile() && !stat.isDirectory()) {
        throw new FileRefusal(`${path} is not a file of the session`, 400);
    }
    return { absolute, dir: stat.isDirectory() };
}

function parent_of(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash < 0 ? "" : path.slice(0, slash);
}

/** True when anything is at `path`, including a symlink. Does not follow the link. */
function path_exists(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch {
        return false;
    }
}

function join_rel(folder: string, name: string): string {
    return folder === "" ? name : `${folder}/${name}`;
}

/** The folder a move lands in: the session root, or a listed directory that is not sealed. */
function destination_dir(root: string, folder: string): void {
    if (typeof folder !== "string" || folder.length > SESSION_FILE_PATH_CHARS_MAX) {
        throw new FileRefusal("`to` must be a folder of the session", 400);
    }
    if (session_file_sealed(folder)) {
        throw kept(folder, "written into");
    }
    if (folder === "") {
        return;
    }
    const found = locate(root, folder);
    if (!found.dir) {
        throw new FileRefusal(`${folder} is not a folder`, 400);
    }
}

function overlaps(paths: readonly string[]): boolean {
    for (let left = 0; left < paths.length; left += 1) {
        for (let right = 0; right < paths.length; right += 1) {
            const a = paths[left] ?? "";
            const b = paths[right] ?? "";
            if (left !== right && (b === a || b.startsWith(`${a}/`))) {
                return true;
            }
        }
    }
    return false;
}

function plan_into(root: string, from: readonly string[], folder: string): Planned[] {
    if (from.length === 0) {
        throw new FileRefusal("name at least one file", 400);
    }
    if (from.length > SESSION_FILE_BATCH_MAX) {
        throw new FileRefusal(`a request can move at most ${SESSION_FILE_BATCH_MAX} files`, 400);
    }
    if (overlaps(from)) {
        throw new FileRefusal("a request cannot move a folder and a file inside it", 400);
    }
    destination_dir(root, folder);
    const planned: Planned[] = [];
    const taken = new Set<string>();
    for (const path of from) {
        const item = locate(root, path);
        if (session_file_fixed(path)) {
            throw kept(path, "moved");
        }
        if (item.dir && (folder === path || folder.startsWith(`${path}/`))) {
            throw new FileRefusal(`${path} cannot be moved into itself`, 409);
        }
        const to = join_rel(folder, basename(path));
        if (taken.has(to) || existsSync(join(root, to))) {
            throw new FileRefusal(`${to} already exists`, 409);
        }
        taken.add(to);
        planned.push({ from: path, to, source: item.absolute, dest: join(root, to) });
    }
    assert.ok(planned.length === from.length, "a planned move dropped a path");
    return planned;
}

function commit(summary: SessionSummary, planned: readonly Planned[]): SessionFileMoved[] {
    for (const item of planned) {
        renameSync(item.source, item.dest);
    }
    const moved = planned.map((item) => ({ from: item.from, to: item.to }));
    if (rewrite_doc_paths(summary, moved) > 0) {
        const waiting = session_comments(list_comments(summary));
        if (waiting !== undefined) {
            summary.session.comments = waiting;
            write_session_field(summary, "comments");
        } else if (summary.session.comments !== undefined) {
            delete summary.session.comments;
            write_session_field(summary, "comments");
        }
    }
    return moved;
}

/** Moves each path into `folder`. A refusal moves nothing. */
export function move_session_files(
    summary: SessionSummary,
    from: readonly string[],
    folder: string,
): SessionFileMoveResponse {
    const moved = commit(summary, plan_into(summary.path, from, folder));
    return { ok: true, moved };
}

/** The same folder, a new name. A doc comment on the file follows it. */
export function rename_session_file(
    summary: SessionSummary,
    path: string,
    name: string,
): SessionFileRenameResponse {
    refuse_name(name);
    const item = locate(summary.path, path);
    if (session_file_fixed(path)) {
        throw kept(path, "renamed");
    }
    const folder = parent_of(path);
    const to = join_rel(folder, name);
    if (to === path || existsSync(join(summary.path, to))) {
        throw new FileRefusal(`${to} already exists`, 409);
    }
    if (item.dir && (to === path || to.startsWith(`${path}/`))) {
        throw new FileRefusal(`${path} cannot be moved into itself`, 409);
    }
    const moved = commit(summary, [{
        from: path, to, source: item.absolute, dest: join(summary.path, to),
    }]);
    const next = moved[0]?.to ?? to;
    return { ok: true, path: next };
}

/** Makes one folder. The parent must exist, be listed, and not be sealed. */
export function create_session_folder(
    summary: SessionSummary,
    path: string,
): SessionFileFolderResponse {
    if (typeof path !== "string" || path === "" || path.length > SESSION_FILE_PATH_CHARS_MAX) {
        throw new FileRefusal("`path` must name the new folder", 400);
    }
    refuse_name(basename(path));
    if (!session_file_listed(path)) {
        throw new FileRefusal(`${path} is not a file of the session`, 400);
    }
    if (session_file_fixed(path)) {
        throw kept(path, "created");
    }
    const folder = parent_of(path);
    destination_dir(summary.path, folder);
    if (folder !== "") {
        resolve_session_file(summary.path, folder);
    }
    const absolute = join(summary.path, path);
    if (existsSync(absolute)) {
        throw new FileRefusal(`${path} already exists`, 409);
    }
    mkdirSync(absolute);
    return { ok: true, path };
}

function trash_stamp(now: Date): string {
    return now.toISOString().replace(/:/g, "");
}

/** `.trash` must be a real directory of this session, never a link out of it. */
function trash_dir(root: string, stamp: string): string {
    const trash = join(root, ".trash");
    const real_root = realpathSync(root);
    if (existsSync(trash)) {
        const stat = lstatSync(trash);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new FileRefusal("the trash of this session is not a folder", 409);
        }
        const real = realpathSync(trash);
        if (real !== real_root && !real.startsWith(`${real_root}${sep}`)) {
            throw new FileRefusal("the trash of this session is not a folder", 409);
        }
    } else {
        mkdirSync(trash);
    }
    for (let attempt = 0; attempt < TRASH_STAMP_MAX; attempt += 1) {
        const name = attempt === 0 ? stamp : `${stamp}-${attempt + 1}`;
        const dir = join(trash, name);
        if (!existsSync(dir)) {
            mkdirSync(dir);
            return name;
        }
    }
    throw new FileRefusal("the trash of this session is busy; try again", 409);
}

/** Moves each path under `.trash/<stamp>/`, keeping its relative path. Nothing is deleted. */
export function trash_session_files(
    summary: SessionSummary,
    paths: readonly string[],
    now: Date,
): SessionFileTrashResponse {
    if (paths.length === 0) {
        throw new FileRefusal("name at least one file", 400);
    }
    if (paths.length > SESSION_FILE_BATCH_MAX) {
        throw new FileRefusal(`a request can move at most ${SESSION_FILE_BATCH_MAX} files`, 400);
    }
    if (overlaps(paths)) {
        throw new FileRefusal("a request cannot trash a folder and a file inside it", 400);
    }
    const located = paths.map((path) => {
        const item = locate(summary.path, path);
        if (session_file_fixed(path)) {
            throw kept(path, "trashed");
        }
        return { path, ...item };
    });
    const stamp = trash_dir(summary.path, trash_stamp(now));
    const planned: Planned[] = located.map((item) => {
        const to = `.trash/${stamp}/${item.path}`;
        const dest = join(summary.path, ".trash", stamp, item.path);
        return { from: item.path, to, source: item.absolute, dest };
    });
    for (const item of planned) {
        mkdirSync(dirname(item.dest), { recursive: true });
    }
    return { ok: true, trashed: commit(summary, planned) };
}

/** `.trash` of this session, as a real directory, never a link out of the session. */
function real_trash(root: string): string {
    const trash = join(root, ".trash");
    let stat;
    try {
        stat = lstatSync(trash);
    } catch {
        throw new FileRefusal("the trash of this session is not a folder", 404);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new FileRefusal("the trash of this session is not a folder", 409);
    }
    const real_root = realpathSync(root);
    const real = realpathSync(trash);
    if (real !== join(real_root, ".trash")) {
        throw new FileRefusal("the trash of this session is not a folder", 409);
    }
    return real;
}

/** A real file or folder under this session's `.trash`. A symlink is refused, not followed. */
function locate_trashed(root: string, from: string): string {
    if (isAbsolute(from) || session_file_trash_restore(from) === null) {
        throw new FileRefusal(`${from} is not in the trash of this session`, 400);
    }
    const trash = real_trash(root);
    let cursor = "";
    for (const part of from.split("/")) {
        cursor = cursor === "" ? part : `${cursor}/${part}`;
        let stat;
        try {
            stat = lstatSync(join(root, cursor));
        } catch {
            throw new FileRefusal(`no file ${from}`, 404);
        }
        if (stat.isSymbolicLink()) {
            throw new FileRefusal(`${from} is not a file of the session`, 400);
        }
    }
    const absolute = join(root, from);
    const stat = lstatSync(absolute);
    if (!stat.isFile() && !stat.isDirectory()) {
        throw new FileRefusal(`${from} is not a file of the session`, 400);
    }
    const real = realpathSync(absolute);
    if (real !== trash && !real.startsWith(`${trash}${sep}`)) {
        throw new FileRefusal(`${from} is not in the trash of this session`, 400);
    }
    return absolute;
}

/** The folder a restore lands in. A missing one was removed after the trash. */
function require_restore_parent(root: string, folder: string, to: string): void {
    let cursor = "";
    for (const part of folder.split("/")) {
        cursor = cursor === "" ? part : `${cursor}/${part}`;
        let stat;
        try {
            stat = lstatSync(join(root, cursor));
        } catch {
            throw new FileRefusal(`${folder} is gone, so ${to} cannot be put back`, 409);
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new FileRefusal(`${folder} is not a folder of the session`, 400);
        }
    }
}

function plan_one_untrash(root: string, item: SessionFileMoved, taken: Set<string>): Planned {
    const encoded = session_file_trash_restore(item.from);
    if (encoded === null) {
        throw new FileRefusal(`${item.from} is not in the trash of this session`, 400);
    }
    if (item.to !== encoded) {
        throw new FileRefusal(`${item.from} does not restore to ${item.to}`, 400);
    }
    if (!session_file_listed(item.to)) {
        throw new FileRefusal(`${item.to} is not a file of the session`, 400);
    }
    if (session_file_fixed(item.to)) {
        throw kept(item.to, "restored");
    }
    const source = locate_trashed(root, item.from);
    const folder = parent_of(item.to);
    if (folder !== "") {
        require_restore_parent(root, folder, item.to);
    }
    if (taken.has(item.to) || path_exists(join(root, item.to))) {
        throw new FileRefusal(`${item.to} already exists`, 409);
    }
    taken.add(item.to);
    return { from: item.from, to: item.to, source, dest: join(root, item.to) };
}

function plan_untrash(root: string, items: readonly SessionFileMoved[]): Planned[] {
    if (items.length === 0) {
        throw new FileRefusal("name at least one file", 400);
    }
    if (items.length > SESSION_FILE_BATCH_MAX) {
        throw new FileRefusal(`a request can move at most ${SESSION_FILE_BATCH_MAX} files`, 400);
    }
    const planned: Planned[] = [];
    const taken = new Set<string>();
    for (const item of items) {
        planned.push(plan_one_untrash(root, item, taken));
    }
    const sources = planned.map((item) => item.from);
    const dests = planned.map((item) => item.to);
    if (overlaps(sources) || overlaps(dests)) {
        throw new FileRefusal("a request cannot restore a folder and a file inside it", 400);
    }
    assert.ok(planned.length === items.length, "a planned restore dropped a path");
    return planned;
}

/** An empty directory left under `.trash/<stamp>` goes. One that still holds a file stays. */
function drop_empty_trash(root: string, from: string): void {
    const parts = from.split("/");
    for (let depth = parts.length - 1; depth >= 2; depth -= 1) {
        try {
            rmdirSync(join(root, ...parts.slice(0, depth)));
        } catch {
            return;
        }
    }
}

/** Moves each trash pair back. A refusal moves nothing. Nothing is deleted. */
export function untrash_session_files(
    summary: SessionSummary,
    items: readonly SessionFileMoved[],
): SessionFileUntrashResponse {
    const planned = plan_untrash(summary.path, items);
    const restored = commit(summary, planned);
    for (const item of planned) {
        drop_empty_trash(summary.path, item.from);
    }
    return { ok: true, restored };
}

/** Writes a new file the operator dropped in. 409 when the name is taken; never overwrites. */
export function put_session_file(
    summary: SessionSummary,
    folder: string,
    name: string,
    data: string,
): SessionFilePutResponse {
    refuse_name(name);
    destination_dir(summary.path, folder);
    if (typeof data !== "string" || !BASE64.test(data)) {
        throw new FileRefusal("`data` must be the file as base64", 400);
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > UPLOAD_BYTES_MAX) {
        throw new FileRefusal(`the file is larger than ${UPLOAD_BYTES_MAX} bytes`, 413);
    }
    const path = join_rel(folder, name);
    if (!session_file_listed(path)) {
        throw new FileRefusal(`${path} is not a file of the session`, 400);
    }
    if (session_file_fixed(path)) {
        throw kept(path, "written");
    }
    const absolute = join(summary.path, path);
    if (existsSync(absolute)) {
        throw new FileRefusal(`${path} already exists`, 409);
    }
    writeFileSync(absolute, bytes, { flag: "wx", mode: 0o644 });
    return { ok: true, path };
}

type FileGuard = (
    c: Context,
    work: (root: string, summary: SessionSummary) => Response | Promise<Response>,
) => Response | Promise<Response>;

function parse_object(text: string): Record<string, unknown> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text) as unknown;
    } catch {
        throw new FileRefusal("request body must be a JSON object", 400);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new FileRefusal("request body must be a JSON object", 400);
    }
    return parsed as Record<string, unknown>;
}

function strings(body: Record<string, unknown>, key: string, label: string): string[] {
    const value = body[key];
    if (!Array.isArray(value)) {
        throw new FileRefusal(`\`${label}\` must be a list of paths`, 400);
    }
    const paths: string[] = [];
    for (const item of value) {
        if (typeof item !== "string") {
            throw new FileRefusal(`\`${label}\` must be a list of paths`, 400);
        }
        paths.push(item);
    }
    return paths;
}

function moved_items(body: Record<string, unknown>): SessionFileMoved[] {
    const value = body["items"];
    if (!Array.isArray(value)) {
        throw new FileRefusal("`items` must be a list of { from, to }", 400);
    }
    const items: SessionFileMoved[] = [];
    for (const item of value) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
            throw new FileRefusal("`items` must be a list of { from, to }", 400);
        }
        const from = Reflect.get(item, "from");
        const to = Reflect.get(item, "to");
        if (typeof from !== "string" || typeof to !== "string") {
            throw new FileRefusal("`items` must be a list of { from, to }", 400);
        }
        items.push({ from, to });
    }
    return items;
}

/** Move, rename, folder, trash, untrash and put. The other file routes stay in `routes.ts`. */
export function mount_file_ops(app: Hono, guard: FileGuard): void {
    app.post("/sessions/:dir/files/move", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            const body = parse_object(text);
            const to = body["to"];
            if (typeof to !== "string") {
                throw new FileRefusal("`to` must be a folder of the session", 400);
            }
            const moved = move_session_files(summary, strings(body, "from", "from"), to);
            return c.json(moved);
        });
    });

    app.post("/sessions/:dir/files/rename", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            const body = parse_object(text);
            const path = body["path"];
            const name = body["name"];
            if (typeof path !== "string" || path === "") {
                throw new FileRefusal("`path` must name a file of the session", 400);
            }
            if (typeof name !== "string") {
                throw new FileRefusal("`name` must be the new name", 400);
            }
            return c.json(rename_session_file(summary, path, name));
        });
    });

    app.post("/sessions/:dir/files/folder", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            const path = parse_object(text)["path"];
            if (typeof path !== "string") {
                throw new FileRefusal("`path` must name the new folder", 400);
            }
            return c.json(create_session_folder(summary, path), 201);
        });
    });

    app.post("/sessions/:dir/files/trash", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            const paths = strings(parse_object(text), "paths", "paths");
            return c.json(trash_session_files(summary, paths, new Date()));
        });
    });

    app.post("/sessions/:dir/files/untrash", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            const items = moved_items(parse_object(text));
            return c.json(untrash_session_files(summary, items));
        });
    });

    app.post("/sessions/:dir/files/put", async (c) => {
        const text = await c.req.text();
        return guard(c, (_root, summary) => {
            if (text.length > PUT_BODY_CHARS_MAX) {
                throw new FileRefusal("the file is larger than the page can save", 413);
            }
            const body = parse_object(text);
            const folder = body["folder"];
            const name = body["name"];
            const data = body["data"];
            if (typeof folder !== "string") {
                throw new FileRefusal("`folder` must be a folder of the session", 400);
            }
            if (typeof name !== "string") {
                throw new FileRefusal("`name` must be the file's name", 400);
            }
            if (typeof data !== "string") {
                throw new FileRefusal("`data` must be the file as base64", 400);
            }
            return c.json(put_session_file(summary, folder, name, data), 201);
        });
    });
}
