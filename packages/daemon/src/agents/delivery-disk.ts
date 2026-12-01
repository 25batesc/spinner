// What of `inbox/` has been delivered. The files are the messages; this record is the
// cursor, so a daemon restart can deliver what the in-memory queue used to drop. A session
// with no record is one this build has not started: everything older than now is treated
// as delivered, or a first start would wake every agent with weeks of old notes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** File names kept. Older names are dropped; the cursor still hides files from before it. */
export const DELIVERED_FILES_MAX = 5_000;

export interface DeliveryRecord {
    /** ISO 8601. Files with mtime at or before this, on a session that had no record, are old. */
    cursor: string;
    files: string[];
}

export function delivery_path(session_path: string): string {
    return join(session_path, "inbox", ".delivery.json");
}

export function read_delivery(session_path: string): DeliveryRecord | null {
    const path = delivery_path(session_path);
    if (!existsSync(path)) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return null;
    }
    const cursor = (parsed as { cursor?: unknown }).cursor;
    const files = (parsed as { files?: unknown }).files;
    if (typeof cursor !== "string" || !Array.isArray(files)) {
        return null;
    }
    return { cursor, files: files.filter((file) => typeof file === "string") };
}

/**
 * Writes the cursor at `now` when the session has none. Returns true when it did, so the
 * caller can say so. A broken record is replaced: the alternative is re-delivering history.
 */
export function ensure_cursor(session_path: string, now: Date): boolean {
    if (read_delivery(session_path) !== null) {
        return false;
    }
    mkdirSync(join(session_path, "inbox"), { recursive: true });
    write_delivery(session_path, { cursor: now.toISOString(), files: [] });
    return true;
}

export function mark_delivered(session_path: string, file: string): void {
    const record = read_delivery(session_path);
    assert.ok(record !== null, "a delivery cursor exists before a file is marked");
    if (record.files.includes(file)) {
        return;
    }
    const files = [...record.files, file];
    if (files.length > DELIVERED_FILES_MAX) {
        files.splice(0, files.length - DELIVERED_FILES_MAX);
    }
    write_delivery(session_path, { ...record, files });
}

export function is_delivered(session_path: string, file: string): boolean {
    return read_delivery(session_path)?.files.includes(file) ?? false;
}

/**
 * Inbox message files newer than the cursor and not yet marked. Oldest name first, which
 * is time order for `<HHMMSS>-…` names written in one day. Dotfiles are the record itself.
 */
export function undelivered_files(session_path: string): string[] {
    const record = read_delivery(session_path);
    if (record === null) {
        return [];
    }
    const dir = join(session_path, "inbox");
    if (!existsSync(dir)) {
        return [];
    }
    const cursor = Date.parse(record.cursor);
    assert.ok(!Number.isNaN(cursor), "the delivery cursor is a time");
    const names = readdirSync(dir)
        .filter((name) => !name.startsWith(".") && name.endsWith(".md"))
        .filter((name) => !record.files.includes(name))
        .filter((name) => {
            const mtime = statSync(join(dir, name)).mtimeMs;
            return mtime > cursor;
        });
    return names.sort();
}

function write_delivery(session_path: string, record: DeliveryRecord): void {
    writeFileSync(delivery_path(session_path), `${JSON.stringify(record)}\n`);
}
