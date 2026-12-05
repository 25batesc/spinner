// pi's `settings.json`, as the Skills page reads and writes it. The page owns two keys,
// `skills` and `packages`. A write replaces the text of one key and nothing else, so every
// other key keeps its bytes and its place. The write is atomic (a temporary file, then a
// rename), holds the lock pi itself takes (`core/settings-manager.js`, `withLock`:
// `settings.json.lock`, a directory, from the `proper-lockfile` package), and is refused when
// the file does not parse or changed since the page read it. The file as it was before the
// page's first write is kept once as `settings.json.spinner-backup`.
import {
    copyFileSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync,
    rmdirSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** Bytes of a `settings.json` that are read. pi's own file is a few kilobytes. */
const SETTINGS_BYTES_MAX = 2 * 1024 * 1024;
/** A lock older than this is a crashed writer's; `proper-lockfile` uses the same age. */
const LOCK_STALE_MS = 10_000;
const LOCK_TRIES_MAX = 10;
const LOCK_WAIT_MS = 20;

/** True for text without white space or a control character: one argument of a command. */
export function is_one_word(text: string): boolean {
    return [...text].every((char) => char.charCodeAt(0) > 0x20 && char.charCodeAt(0) !== 0x7f);
}

/** A refusal the page shows as it is: one sentence for the operator. */
export class SkillRefusal extends Error {
    constructor(message: string, readonly status: 400 | 404 | 409 = 409) {
        super(message);
    }
}

/** One entry of `packages`: a source, or the object form that narrows what loads. */
export type PackageEntry = string | (Record<string, unknown> & { source: string });

export interface PiSettings {
    path: string;
    /** The file's text; null when there is no file. */
    text: string | null;
    /** The parsed object; empty when the file is absent or does not parse. */
    value: Record<string, unknown>;
    /** The entries of `skills`, in order. */
    skills: string[];
    /** The entries of `packages` that pi can read, in order, with their index in the file. */
    packages: { index: number; entry: PackageEntry }[];
    /** Why the file cannot be used, as a sentence; null when it can. */
    error: string | null;
}

function is_record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function is_package_entry(value: unknown): value is PackageEntry {
    return typeof value === "string" || (is_record(value) && typeof value["source"] === "string");
}

/**
 * The file as it is now. pi starts with empty settings when the file does not parse
 * (`SettingsManager.tryLoadFromStorage`), so the list is still drawn; `error` stops a write.
 */
export function read_pi_settings(config_dir: string): PiSettings {
    const path = join(config_dir, "settings.json");
    const empty: PiSettings = {
        path, text: null, value: {}, skills: [], packages: [], error: null,
    };
    if (!existsSync(path)) {
        return empty;
    }
    let text: string;
    try {
        if (statSync(path).size > SETTINGS_BYTES_MAX) {
            return { ...empty, error: `${path} is larger than the page reads.` };
        }
        text = readFileSync(path, "utf8");
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { ...empty, error: `${path} cannot be read: ${reason}.` };
    }
    let value: unknown;
    try {
        value = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
            ...empty, text,
            error: `${path} is not valid JSON (${reason}). The page changes nothing until `
                + "the file is repaired.",
        };
    }
    if (!is_record(value)) {
        return { ...empty, text, error: `${path} must hold one JSON object.` };
    }
    const skills = value["skills"] ?? [];
    const packages = value["packages"] ?? [];
    if (!Array.isArray(skills) || !skills.every((entry) => typeof entry === "string")) {
        return { ...empty, text, value, error: `\`skills\` in ${path} must be a list of strings.` };
    }
    if (!Array.isArray(packages)) {
        return { ...empty, text, value, error: `\`packages\` in ${path} must be a list.` };
    }
    const kept: PiSettings["packages"] = [];
    packages.forEach((entry: unknown, index) => {
        if (is_package_entry(entry)) {
            kept.push({ index, entry });
        }
    });
    return { path, text, value, skills: skills as string[], packages: kept, error: null };
}

interface Member {
    key: string;
    key_start: number;
    value_start: number;
    value_end: number;
}

function skip_space(text: string, from: number): number {
    let at = from;
    while (at < text.length && /\s/.test(text[at] ?? "")) {
        at += 1;
    }
    return at;
}

/** The index after the string that starts at `from`, which holds its opening quote. */
function string_end(text: string, from: number): number {
    let at = from + 1;
    while (at < text.length && text[at] !== "\"") {
        at += text[at] === "\\" ? 2 : 1;
    }
    return at + 1;
}

/** The index after the JSON value that starts at `from`. The text is known to parse. */
function value_end(text: string, from: number): number {
    const first = text[from];
    if (first === "\"") {
        return string_end(text, from);
    }
    if (first !== "{" && first !== "[") {
        let at = from;
        while (at < text.length && !/[\s,}\]]/.test(text[at] ?? "")) {
            at += 1;
        }
        return at;
    }
    let depth = 0;
    let at = from;
    while (at < text.length) {
        const char = text[at];
        if (char === "\"") {
            at = string_end(text, at);
            continue;
        }
        if (char === "{" || char === "[") {
            depth += 1;
        } else if (char === "}" || char === "]") {
            depth -= 1;
            if (depth === 0) {
                return at + 1;
            }
        }
        at += 1;
    }
    return at;
}

/** The members of the top-level object of a text that parses as one, with their places. */
function top_members(text: string): { open: number; members: Member[] } {
    const open = text.indexOf("{");
    const members: Member[] = [];
    let at = skip_space(text, open + 1);
    while (at < text.length && text[at] === "\"") {
        const key_start = at;
        const key_end = string_end(text, at);
        const colon = skip_space(text, key_end);
        const value_start = skip_space(text, colon + 1);
        const end = value_end(text, value_start);
        members.push({
            key: JSON.parse(text.slice(key_start, key_end)) as string,
            key_start, value_start, value_end: end,
        });
        const next = skip_space(text, end);
        at = text[next] === "," ? skip_space(text, next + 1) : next;
    }
    return { open, members };
}

/** The file's indent: the white space before its first key. Two spaces for an empty file. */
function indent_of(text: string, members: readonly Member[], open: number): string | null {
    const first = members[0];
    if (first === undefined) {
        return "  ";
    }
    const lead = text.slice(open + 1, first.key_start);
    return lead.includes("\n") ? lead.slice(lead.lastIndexOf("\n") + 1) : null;
}

function value_text(value: unknown, indent: string | null): string {
    if (indent === null) {
        return JSON.stringify(value);
    }
    return JSON.stringify(value, null, indent).split("\n").join(`\n${indent}`);
}

/**
 * The text with one top-level key set to `value`, or removed when `value` is undefined.
 * Everything outside that member is the text as it was. A new key goes after the last one.
 */
export function splice_key(text: string, key: string, value: unknown): string {
    const { open, members } = top_members(text);
    const indent = indent_of(text, members, open);
    const at = members.findIndex((member) => member.key === key);
    const member = members[at];
    if (member !== undefined && value !== undefined) {
        return text.slice(0, member.value_start) + value_text(value, indent)
            + text.slice(member.value_end);
    }
    if (member !== undefined) {
        const before = members[at - 1];
        const after = members[at + 1];
        if (before !== undefined) {
            return text.slice(0, before.value_end) + text.slice(member.value_end);
        }
        const until = after === undefined ? member.value_end : after.key_start;
        return text.slice(0, member.key_start) + text.slice(until);
    }
    if (value === undefined) {
        return text;
    }
    const pair = `${JSON.stringify(key)}: ${value_text(value, indent)}`;
    const last = members.at(-1);
    if (last === undefined) {
        const rest = text.slice(open + 1).trimStart();
        return `${text.slice(0, open + 1)}\n${indent ?? ""}${pair}\n${rest}`;
    }
    const joint = indent === null ? ", " : `,\n${indent}`;
    return text.slice(0, last.value_end) + joint + pair + text.slice(last.value_end);
}

/** `settings.json.spinner-backup` beside the file. */
export function backup_path(settings_path: string): string {
    return `${settings_path}.spinner-backup`;
}

function sleep(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms));
}

/** Takes pi's lock, a directory beside the file. A stale lock is a dead writer's. */
async function take_lock(path: string): Promise<string> {
    const lock = `${path}.lock`;
    for (let attempt = 0; attempt < LOCK_TRIES_MAX; attempt += 1) {
        try {
            mkdirSync(lock);
            return lock;
        } catch {
            let age = 0;
            try {
                age = Date.now() - statSync(lock).mtimeMs;
            } catch {
                continue;
            }
            if (age > LOCK_STALE_MS) {
                rmdirSync(lock);
                continue;
            }
            await sleep(LOCK_WAIT_MS);
        }
    }
    throw new SkillRefusal("pi is writing its settings now. Nothing was changed; try again.");
}

/**
 * Sets or removes one key of the file `read` describes and returns the backup's path, or
 * null when the file did not exist before. Refuses, with nothing written, when the file
 * does not parse, when it is no longer the text that was read, or when the new text would
 * not parse to exactly the old object with that one key changed.
 */
export async function write_pi_key(
    read: PiSettings, key: "skills" | "packages", value: unknown,
): Promise<string | null> {
    if (read.error !== null) {
        throw new SkillRefusal(read.error);
    }
    const old_text = read.text ?? "{}\n";
    const next_text = splice_key(old_text, key, value);
    const expected = { ...read.value };
    if (value === undefined) {
        delete expected[key];
    } else {
        expected[key] = value;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(next_text.startsWith("\uFEFF") ? next_text.slice(1) : next_text);
    } catch {
        parsed = undefined;
    }
    if (!isDeepStrictEqual(parsed, expected)
        || !isDeepStrictEqual(Object.keys(parsed as object).filter((name) => name !== key),
            Object.keys(read.value).filter((name) => name !== key))) {
        throw new SkillRefusal(
            `The page could not change \`${key}\` in ${read.path} without touching the rest `
            + "of the file. Nothing was written.",
        );
    }
    mkdirSync(dirname(read.path), { recursive: true });
    const lock = await take_lock(read.path);
    try {
        const now = existsSync(read.path) ? readFileSync(read.path, "utf8") : null;
        if (now !== read.text) {
            throw new SkillRefusal(
                `${read.path} changed while the page worked. Nothing was written; `
                + "the list shows the file as it is now, so do it again.",
            );
        }
        const backup = backup_path(read.path);
        if (now !== null && !existsSync(backup)) {
            copyFileSync(read.path, backup, constants.COPYFILE_EXCL);
        }
        // A settings file that is a symlink (a dotfiles checkout) keeps its link: the new
        // text replaces the file the link points to.
        const target = now === null ? read.path : realpathSync(read.path);
        const temp = join(dirname(target), `.settings.json.spinner-${process.pid}.tmp`);
        writeFileSync(temp, next_text, { mode: now === null ? 0o600 : statSync(target).mode });
        renameSync(temp, target);
        return existsSync(backup) ? backup : null;
    } finally {
        rmdirSync(lock);
    }
}
