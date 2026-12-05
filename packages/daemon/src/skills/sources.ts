// The sources of the Skills page: git repositories the operator lists, each read by one
// shallow clone into `<home>/skill-sources/<id>/repo` when he opens or refreshes it. The
// clone is bounded in time and in bytes, takes no token (no GitHub API), and keeps no
// `.git`. A skill is added by a copy of its one directory into `<config>/skills`, with a
// small origin file. Nothing of a skill runs here: the daemon reads, lists and copies files.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
    copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync,
    realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
    InstalledSkill, SkillAddRequest, SkillConflict, SkillCopy, SkillDiff,
    SkillFileTextResponse, SkillGroup, SkillOrigin, SkillReviewResponse, SkillSource,
    SkillSourceCache, SkillsResponse, SourceSkill, SourceSkillsResponse,
} from "@spinner/protocol";
import {
    SKILL_BYTES_MAX, SKILL_CLONE_BYTES_MAX, SKILL_CLONE_SECONDS_MAX, SKILL_FILES_MAX,
    SKILL_MD_BYTES_MAX, SKILL_ORIGIN_FILE, SKILL_SOURCE_URL_MAX, SKILL_WALK_ENTRIES_MAX,
    SKILLS_MAX,
} from "@spinner/protocol";
import type { JobLog } from "../jobs/jobs.js";
import {
    move_to_removed, read_skill_file_text, read_skill_tree, skill_content,
} from "./actions.js";
import {
    discover_skills, installed_cost, is_within, type Discovery, type FoundSkill,
    type SkillPlaces,
} from "./discover.js";
import {
    collect_skill_entries, name_notes, parse_frontmatter, read_skill_file, type SkillFileRead,
} from "./pi-rules.js";
import { is_one_word, SkillRefusal } from "./pi-settings.js";

/** The bounds of one clone; a test passes small ones. */
export interface CloneBounds {
    bytes_max: number;
    ms_max: number;
}

export const CLONE_BOUNDS: CloneBounds = {
    bytes_max: SKILL_CLONE_BYTES_MAX,
    ms_max: SKILL_CLONE_SECONDS_MAX * 1000,
};

/** How often a running clone's size is measured. */
const CLONE_WATCH_MS = 1_000;

export function sources_dir(places: SkillPlaces): string {
    return join(places.home.root, "skill-sources");
}

export function source_id(url: string): string {
    return createHash("sha256").update(url).digest("hex").slice(0, 12);
}

/**
 * The URL git is given for what the operator typed, or a refusal. `owner/repo` is GitHub.
 * Plain `http` and `git://` are refused: nothing proves who answers, and a skill is
 * instructions for an agent. A leading `-` or a transport helper (`ext::`) is never a URL.
 */
export function normalize_source(input: string): string {
    const url = input.trim();
    if (url === "" || url.length > SKILL_SOURCE_URL_MAX) {
        throw new SkillRefusal(
            `A source is a repository's URL of 1 to ${SKILL_SOURCE_URL_MAX} characters.`, 400,
        );
    }
    // Control characters and white space never belong in a URL or a path given to git.
    if (!is_one_word(url) || url.startsWith("-") || url.includes("::")) {
        throw new SkillRefusal("This is not a repository's URL.", 400);
    }
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url)) {
        return `https://github.com/${url.replace(/\.git$/, "")}`;
    }
    if (/^(https|ssh|file):\/\//.test(url) || /^git@[^:]+:.+/.test(url) || isAbsolute(url)) {
        return url.replace(/\/+$/, "");
    }
    throw new SkillRefusal(
        "A source is `owner/repo` on GitHub, an https or ssh URL, or a path on this machine.",
        400,
    );
}

function label_of(url: string): string {
    const github = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
    return github?.[1] ?? url;
}

function read_cache(places: SkillPlaces, id: string): SkillSourceCache | null {
    try {
        const text = readFileSync(join(sources_dir(places), id, "meta.json"), "utf8");
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const { commit, fetched, skills } = parsed;
        if (typeof commit === "string" && typeof fetched === "string"
            && typeof skills === "number" && existsSync(repo_dir(places, id))) {
            return { commit, fetched, skills };
        }
    } catch {
        return null;
    }
    return null;
}

function repo_dir(places: SkillPlaces, id: string): string {
    return join(sources_dir(places), id, "repo");
}

export function source_of(places: SkillPlaces, url: string): SkillSource {
    const id = source_id(url);
    return { id, url, label: label_of(url), cache: read_cache(places, id) };
}

export function find_source(
    places: SkillPlaces, urls: readonly string[], id: string,
): SkillSource {
    const url = urls.find((candidate) => source_id(candidate) === id);
    if (url === undefined) {
        throw new SkillRefusal("This source is not in the list any more.", 404);
    }
    return source_of(places, url);
}

/** Deletes a source's clone. The id is a hash, so the path stays under `skill-sources`. */
export function forget_source(places: SkillPlaces, id: string): void {
    if (/^[0-9a-f]{12}$/.test(id)) {
        rmSync(join(sources_dir(places), id), { recursive: true, force: true });
    }
}

/** The bytes under `dir`, counted without following a link, up to a bounded walk. */
function dir_bytes(dir: string): number {
    let bytes = 0;
    let entries = SKILL_WALK_ENTRIES_MAX;
    const pending = [dir];
    while (pending.length > 0 && entries > 0) {
        const current = pending.pop() ?? dir;
        let names: string[];
        try {
            names = readdirSync(current);
        } catch {
            continue;
        }
        for (const name of names) {
            entries -= 1;
            try {
                const stats = lstatSync(join(current, name));
                bytes += stats.size;
                if (stats.isDirectory()) {
                    pending.push(join(current, name));
                }
            } catch {
                continue;
            }
        }
    }
    return bytes;
}

interface GitRun {
    code: number | null;
    output: string;
    /** Why the run was stopped at a bound; null when it ended by itself. */
    stopped: string | null;
}

function run_git(args: string[], watch_dir: string | null, bounds: CloneBounds): Promise<GitRun> {
    return new Promise((done, reject) => {
        const child = spawn("git", args, {
            stdio: ["ignore", "pipe", "pipe"],
            // No prompt for a password, and no download of large files a skill does not need.
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
        });
        let output = "";
        let stopped: string | null = null;
        const keep = (chunk: Buffer): void => {
            output = (output + chunk.toString("utf8")).slice(-4000);
        };
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        const stop = (reason: string): void => {
            stopped = reason;
            child.kill("SIGKILL");
        };
        const seconds = Math.round(bounds.ms_max / 1000);
        const timer = setTimeout(
            () => stop(`The clone did not end within ${seconds} seconds.`), bounds.ms_max,
        );
        const watch = setInterval(() => {
            if (watch_dir !== null && dir_bytes(watch_dir) > bounds.bytes_max) {
                stop(too_large(bounds));
            }
        }, CLONE_WATCH_MS);
        const end = (): void => {
            clearTimeout(timer);
            clearInterval(watch);
        };
        child.on("error", (error) => {
            end();
            reject(error);
        });
        child.on("close", (code) => {
            end();
            done({ code, output, stopped });
        });
    });
}

function too_large(bounds: CloneBounds): string {
    const mib = Math.max(1, Math.round(bounds.bytes_max / (1024 * 1024)));
    return `The repository is larger than ${mib} MiB, which is more than the page reads.`;
}

/** The last line git wrote that says something, without the URL's secrets git never prints. */
function git_reason(output: string): string {
    const lines = output.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines.at(-1) ?? "git said nothing";
}

/**
 * The work of a refresh job: clone into a new directory, check the bounds, read the commit,
 * drop `.git`, and put the clone in the place of the one before. A failure leaves the cache
 * that was there. Throws a sentence the job shows.
 */
export async function refresh_source(
    places: SkillPlaces, source: SkillSource, log: JobLog, bounds: CloneBounds = CLONE_BOUNDS,
): Promise<void> {
    const root = join(sources_dir(places), source.id);
    const incoming = join(root, `incoming-${process.pid}`);
    rmSync(incoming, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    log(`Cloning ${source.url}`);
    try {
        const clone = await run_git([
            "-c", "protocol.ext.allow=never", "clone", "--depth", "1", "--single-branch",
            "--no-tags", "--", source.url, incoming,
        ], incoming, bounds);
        if (clone.stopped !== null) {
            throw new Error(clone.stopped);
        }
        if (clone.code !== 0) {
            throw new Error(`git could not clone ${source.url}: ${git_reason(clone.output)}`);
        }
        if (dir_bytes(incoming) > bounds.bytes_max) {
            throw new Error(too_large(bounds));
        }
        const head = await run_git(["-C", incoming, "rev-parse", "HEAD"], null, bounds);
        const commit = head.output.trim();
        if (head.code !== 0 || !/^[0-9a-f]{40,64}$/.test(commit)) {
            throw new Error("The clone has no commit to read.");
        }
        rmSync(join(incoming, ".git"), { recursive: true, force: true });
        const skills = source_skill_dirs(incoming).dirs.length;
        log(`Read ${skills} ${skills === 1 ? "skill" : "skills"} at commit ${commit.slice(0, 7)}`);
        const repo = repo_dir(places, source.id);
        rmSync(repo, { recursive: true, force: true });
        renameSync(incoming, repo);
        const cache: SkillSourceCache = { commit, fetched: new Date().toISOString(), skills };
        writeFileSync(join(root, "meta.json"), `${JSON.stringify(cache, null, 2)}\n`);
        if (skills === 0) {
            log("This repository has no directory with a SKILL.md.");
        }
    } finally {
        rmSync(incoming, { recursive: true, force: true });
    }
}

/** The directories of a clone that hold a `SKILL.md`, relative, in a stable order. */
function source_skill_dirs(repo: string): { dirs: string[]; truncated: boolean } {
    const entries = collect_skill_entries(repo, "agents");
    const dirs = entries.files
        .filter((file) => basename(file) === "SKILL.md")
        .map((file) => relative(repo, dirname(file)).split(sep).join("/"))
        .sort();
    return {
        dirs: dirs.slice(0, SKILLS_MAX),
        truncated: entries.truncated || dirs.length > SKILLS_MAX,
    };
}

function cached(places: SkillPlaces, source: SkillSource): { repo: string; commit: string } {
    if (source.cache === null) {
        throw new SkillRefusal("This source is not read yet. Refresh it first.");
    }
    return { repo: repo_dir(places, source.id), commit: source.cache.commit };
}

/** A `SKILL.md` always reads to something: only a loose Markdown file is passed by. */
function read_declared(dir: string): SkillFileRead {
    const read = read_skill_file(join(dir, "SKILL.md"));
    assert.ok(read !== null, `${dir} has a SKILL.md`);
    return read;
}

/** Hashes of source skills kept between requests, by source, commit and path. */
const TREE_HASHES_MAX = 500;
const tree_hashes = new Map<string, string>();

/** The hash of one skill of a cached clone. A commit's files do not change, so it is kept. */
function source_tree_hash(source: SkillSource, commit: string, path: string, dir: string): string {
    const key = `${source.id}:${commit}:${path}`;
    const kept = tree_hashes.get(key);
    if (kept !== undefined) {
        return kept;
    }
    if (tree_hashes.size >= TREE_HASHES_MAX) {
        tree_hashes.clear();
    }
    const hash = read_skill_tree(dir).hash;
    tree_hashes.set(key, hash);
    return hash;
}

/** The installed skills that an add copied from this skill of this source. */
function copies_of(discovery: Discovery, source: SkillSource, path: string): FoundSkill[] {
    return discovery.found.filter(({ skill }) =>
        skill.origin !== null && skill.origin.source === source.url
        && skill.origin.path === path);
}

/**
 * True when the source still has the files the copy was made from. An origin file from
 * before `tree` was recorded has none: the copy's own files are compared then.
 */
function copy_is_current(copy: FoundSkill, source_hash: string): boolean {
    const recorded = copy.skill.origin?.tree;
    return recorded !== undefined
        ? recorded === source_hash
        : read_skill_tree(copy.skill.path).hash === source_hash;
}

/** The directory name an add gives a source's skill: its directory's, or its name at the root. */
function dir_name_of(path: string, name: string): string {
    return path === "" ? name : basename(path);
}

function source_skill(
    places: SkillPlaces, source: SkillSource, commit: string, path: string,
    discovery: Discovery,
): SourceSkill {
    const repo = repo_dir(places, source.id);
    const dir = path === "" ? repo : join(repo, path);
    const read = read_declared(dir);
    const hash = source_tree_hash(source, commit, path, dir);
    const copy = copies_of(discovery, source, path)[0];
    const named = discovery.found.find((entry) => entry.skill.name === read.name);
    const same = copy !== undefined
        ? copy_is_current(copy, hash)
        : named !== undefined && read_skill_tree(named.skill.path).hash === hash;
    const file = join(places.config_dir, "skills", dir_name_of(path, read.name), "SKILL.md");
    const cost = installed_cost(read, file);
    return {
        path,
        name: read.name,
        description: read.description,
        cost: cost.name + cost.description + cost.path + cost.markup,
        status: copy === undefined && named === undefined
            ? "new"
            : same ? "installed" : "different",
        problem: read.problem,
    };
}

/** `GET /skills/sources/:id/skills`: the cached clone's skills against the machine's. */
export function list_source_skills(
    places: SkillPlaces, source: SkillSource,
): SourceSkillsResponse {
    const { repo, commit } = cached(places, source);
    const discovery = discover_skills(places);
    const { dirs, truncated } = source_skill_dirs(repo);
    return {
        source,
        skills: dirs.map((path) => source_skill(places, source, commit, path, discovery)),
        truncated,
    };
}

/** The source's cached copy of the skill an installed one came from, or null. */
function origin_copy(
    places: SkillPlaces, urls: readonly string[], skill: InstalledSkill,
): { source: SkillSource; commit: string; hash: string } | null {
    const origin = skill.origin;
    if (origin === null || !urls.includes(origin.source)) {
        return null;
    }
    const source = source_of(places, origin.source);
    const repo = repo_dir(places, source.id);
    const dir = join(repo, origin.path);
    if (source.cache === null || !is_within(repo, dir) || !existsSync(join(dir, "SKILL.md"))) {
        return null;
    }
    const { commit } = source.cache;
    return { source, commit, hash: source_tree_hash(source, commit, origin.path, dir) };
}

/**
 * The list with `update` set on each skill whose source, as it is cached now, has other
 * files for it. A skill without an origin, or from a source that is not in the list or not
 * read yet, has none.
 */
export function with_updates(
    places: SkillPlaces, urls: readonly string[], discovery: Discovery,
): SkillsResponse {
    const skills = discovery.found.map((found) => {
        const copy = origin_copy(places, urls, found.skill);
        if (copy === null || copy_is_current(found, copy.hash)) {
            return found.skill;
        }
        const { source, commit } = copy;
        return { ...found.skill, update: { source: source.id, label: source.label, commit } };
    });
    return { ...discovery.response, skills };
}

/** True when the source has other files now, false when the same, null when unknown. */
export function origin_differs(
    places: SkillPlaces, urls: readonly string[], found: FoundSkill,
): boolean | null {
    const copy = origin_copy(places, urls, found.skill);
    return copy === null ? null : !copy_is_current(found, copy.hash);
}

/** One file of a source's skill as text. The skill's path must be one the listing gave. */
export function source_file_text(
    places: SkillPlaces, source: SkillSource, skill: string, path: string,
): SkillFileTextResponse {
    const { repo } = cached(places, source);
    if (!source_skill_dirs(repo).dirs.includes(skill)) {
        throw new SkillRefusal("This source has no skill at that path. Refresh it.", 404);
    }
    return read_skill_file_text(skill === "" ? repo : join(repo, skill), path);
}

function exists_at(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch {
        return false;
    }
}

function conflict_reason(
    skill: InstalledSkill, group: SkillGroup, name: string, same_dir: boolean,
): string {
    const { path } = skill;
    if (group.kind === "user") {
        if (skill.name !== name || skill.state === "not_loaded") {
            return `Your skills already have the directory ${path}, a skill named ${skill.name}.`;
        }
        return same_dir
            ? `A skill named ${name} is in your skills already (${path}).`
            : `A skill named ${name} is in your skills already, in another directory (${path}). `
                + "pi keeps one skill of a name.";
    }
    if (group.kind === "listed") {
        return `A skill named ${name} is in ${group.label} (${path}), a directory that pi's `
            + "settings list. pi reads that directory before your skills, so pi would keep "
            + "that one and the added skill would not load.";
    }
    const where = group.kind === "package" ? `the package ${group.label}` : "~/.agents/skills";
    return `A skill named ${name} is in ${where} (${path}). pi reads your skills before it, `
        + "so pi would keep the added skill and that one would not load.";
}

/**
 * The installed skills an add of `name` into `skills/<dir_name>` collides with, by pi's
 * rules (`pi-rules.ts`): pi keeps the first skill of a name among the skills that are on,
 * and reads the listed directories, then `<config>/skills`, then `~/.agents/skills`, then
 * the packages. A skill of his `skills/` is in the way by its name or by its directory,
 * whatever its state: that is where the added one goes. A skill elsewhere is in the way
 * only while it is on. `skip` holds the skills the add replaces.
 */
function conflicts_for(
    discovery: Discovery, name: string, dir_name: string, skip: readonly string[],
): SkillConflict[] {
    const target = join(discovery.places.config_dir, "skills", dir_name);
    const conflicts: SkillConflict[] = [];
    for (const { skill } of discovery.found) {
        const group = discovery.response.groups.find((entry) => entry.id === skill.group);
        assert.ok(group !== undefined, `skill ${skill.id} has a group`);
        const same_dir = skill.path === target;
        const same_name = skill.name === name && skill.state !== "not_loaded";
        const user = group.kind === "user";
        const in_the_way = user
            ? same_dir || same_name
            : same_name && (skill.state === "on" || skill.state === "shadowed");
        if (skip.includes(skill.id) || !in_the_way) {
            continue;
        }
        conflicts.push({
            skill: skill.id,
            name: skill.name,
            path: skill.path,
            place: group.kind,
            effect: user ? "replace" : group.kind === "listed" ? "shadowed" : "shadows",
            replaceable: user && skill.removal !== "none",
            reason: conflict_reason(skill, group, name, same_dir),
        });
    }
    const taken = discovery.found.some(({ skill }) => skill.path === target);
    if (!taken && exists_at(target)) {
        conflicts.push({
            skill: null, name: dir_name, path: target, place: "user", effect: "replace",
            replaceable: false,
            reason: `${target} exists already and is not a skill of the list.`,
        });
    }
    return conflicts;
}

/**
 * The `SKILL.md` bytes with the frontmatter's `name` set to `name`. Only the value on the
 * `name` line changes; every other byte stays. A frontmatter without a `name` is returned
 * as it is: pi then takes the directory's name, which is the new name. Throws when the name
 * is written in a way one line does not hold, so nothing else is ever rewritten.
 */
export function rename_in_frontmatter(bytes: Buffer, name: string): Buffer {
    // latin1 maps each byte to one character and back, so no other byte can change.
    const text = bytes.toString("latin1");
    const start = text.startsWith("\u00ef\u00bb\u00bf") ? 3 : 0;
    const end = text.startsWith("---", start) ? text.indexOf("\n---", start + 3) : -1;
    const region = end === -1 ? "" : text.slice(start, end);
    const line = /^(name[ \t]*:[ \t]*)[^\r\n]*/m.exec(region);
    if (line === null) {
        return bytes;
    }
    const at = start + line.index;
    const renamed = Buffer.from(
        text.slice(0, at) + (line[1] ?? "name: ") + name + text.slice(at + line[0].length),
        "latin1",
    );
    const before = parse_frontmatter(bytes.toString("utf8")).fields;
    const after = parse_frontmatter(renamed.toString("utf8")).fields;
    if (!isDeepStrictEqual(after, { ...before, name })) {
        throw new SkillRefusal(
            "The page could not change the name in this SKILL.md and leave the rest as it "
            + "is. Add the skill under its own name, or rename it by hand.",
        );
    }
    return renamed;
}

function sha256(bytes: Buffer): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/** The source's files against an installed copy's. A copy under a new name differs by it. */
function copy_diff(source_dir: string, source_name: string, copy: InstalledSkill): SkillDiff {
    const theirs = read_skill_tree(source_dir).digests;
    const ours = read_skill_tree(copy.path).digests;
    if (copy.name !== source_name && theirs.has("SKILL.md")) {
        const bytes = readFileSync(join(source_dir, "SKILL.md"));
        theirs.set("SKILL.md", sha256(rename_in_frontmatter(bytes, copy.name)));
    }
    return {
        added: [...theirs.keys()].filter((path) => !ours.has(path)),
        removed: [...ours.keys()].filter((path) => !theirs.has(path)),
        changed: [...theirs.keys()].filter(
            (path) => ours.has(path) && ours.get(path) !== theirs.get(path),
        ),
    };
}

interface Reviewed {
    response: SkillReviewResponse;
    /** The skill's directory in the clone. */
    dir: string;
    discovery: Discovery;
    /** The hash of the skill's files in the clone. */
    hash: string;
}

/**
 * `GET /skills/sources/:id/review`: one skill of the clone as he must read it before an add.
 * The path must be one the listing gave, so no request names a directory outside the clone.
 */
export function review_source_skill(
    places: SkillPlaces, source: SkillSource, path: string,
): Reviewed {
    const { repo, commit } = cached(places, source);
    if (!source_skill_dirs(repo).dirs.includes(path)) {
        throw new SkillRefusal("This source has no skill at that path. Refresh it.", 404);
    }
    const dir = path === "" ? repo : join(repo, path);
    const discovery = discover_skills(places);
    const skill = source_skill(places, source, commit, path, discovery);
    const tree = read_skill_tree(dir);
    const bytes = readFileSync(join(dir, "SKILL.md"));
    const dir_name = dir_name_of(path, skill.name);
    const blockers: string[] = [];
    if (skill.problem !== null) {
        blockers.push(skill.problem);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dir_name)) {
        blockers.push(`The directory's name (${dir_name}) is not one the page writes.`);
    }
    for (const file of tree.files.filter((entry) => entry.kind === "link_outside")) {
        blockers.push(
            `${file.path} is a link that leaves the skill (to ${file.target ?? "?"}). `
            + "The page does not add a skill with such a link.",
        );
    }
    if (tree.truncated) {
        blockers.push(
            `The skill has more than ${SKILL_FILES_MAX} files or `
            + `${SKILL_BYTES_MAX / (1024 * 1024)} MiB, which is more than the page adds.`,
        );
    }
    const copies: SkillCopy[] = copies_of(discovery, source, path).map(({ skill: copy }) => ({
        id: copy.id,
        name: copy.name,
        path: copy.path,
        commit: copy.origin?.commit ?? "",
        diff: copy_diff(dir, skill.name, copy),
    }));
    return {
        dir,
        discovery,
        hash: tree.hash,
        response: {
            source,
            skill,
            commit,
            text: bytes.subarray(0, SKILL_MD_BYTES_MAX).toString("utf8"),
            text_truncated: bytes.length > SKILL_MD_BYTES_MAX,
            content: skill_content(read_declared(dir), tree),
            target: join(places.config_dir, "skills", dir_name),
            blockers,
            conflicts: conflicts_for(discovery, skill.name, dir_name, []),
            copies,
        },
    };
}

/** Skills one add may replace. An override names the one or two that are in the way. */
const ADD_REPLACE_MAX = 8;

/** The installed skills an add may move away: in the way of it, or copies of the same skill. */
function replaced_skills(reviewed: Reviewed, ids: readonly string[]): InstalledSkill[] {
    const { response, discovery } = reviewed;
    if (ids.length > ADD_REPLACE_MAX) {
        throw new SkillRefusal(`An add replaces at most ${ADD_REPLACE_MAX} skills.`, 400);
    }
    return ids.map((id) => {
        const found = discovery.found.find((entry) => entry.skill.id === id);
        const known = response.conflicts.some((entry) => entry.skill === id)
            || response.copies.some((entry) => entry.id === id);
        if (found === undefined || !known) {
            throw new SkillRefusal(
                "The skill to replace is not in the way of this one any more. Read it again.",
            );
        }
        const group = discovery.response.groups.find((entry) => entry.id === found.skill.group);
        if (group?.kind !== "user" || found.skill.removal === "none") {
            throw new SkillRefusal(
                `${found.skill.path} is not in your skills directory, so the page does not `
                + "replace it. Switch it off, or add this skill under another name.",
            );
        }
        return found.skill;
    });
}

/** The new name of a `rename to add`, checked against the specification's rules. */
function checked_new_name(name: string): string {
    const problem = name === "" ? "The name is empty." : name_notes(name)[0];
    if (problem !== undefined) {
        throw new SkillRefusal(problem, 400);
    }
    return name;
}

/**
 * `POST /skills/sources/:id/add`: copies the reviewed directory to `<config>/skills`, links
 * that stay inside as links, and writes the origin file. The copy is made beside the target
 * under a dot name, which pi skips, and renamed, so pi never sees half a skill. What the add
 * replaces moves to `removed-skills` after the copy is whole and before it takes its place.
 * With a new name, the copy's `SKILL.md` has that name and no other change. A conflict that
 * the request does not resolve is refused with its reason.
 */
export function add_source_skill(
    places: SkillPlaces, source: SkillSource, request: SkillAddRequest, now: Date = new Date(),
): { added: string; replaced: string[] } {
    if (request.read !== true) {
        throw new SkillRefusal("Read the skill's files first, then say so.", 400);
    }
    const reviewed = review_source_skill(places, source, request.path);
    const { response, dir, discovery } = reviewed;
    if (response.commit !== request.commit) {
        throw new SkillRefusal(
            "The source was refreshed after you read this skill. Read it again, then add it.",
        );
    }
    const blocker = response.blockers[0];
    if (blocker !== undefined) {
        throw new SkillRefusal(blocker);
    }
    const new_name = request.name === undefined ? null : checked_new_name(request.name);
    const name = new_name ?? response.skill.name;
    const target = new_name === null
        ? response.target
        : join(places.config_dir, "skills", new_name);
    const replaced = replaced_skills(reviewed, request.replace ?? []);
    const open = conflicts_for(
        discovery, name, basename(target), replaced.map((skill) => skill.id),
    )[0];
    if (open !== undefined) {
        throw new SkillRefusal(
            new_name === null
                ? `It conflicts. ${open.reason}`
                : `The name ${new_name} is taken. ${open.reason}`,
        );
    }
    const real = realpathSync(dir);
    if (!is_within(realpathSync(repo_dir(places, source.id)), real)) {
        throw new SkillRefusal("This skill's directory is a link that leaves the source.");
    }
    const skills_root = join(places.config_dir, "skills");
    const temp = join(skills_root, `.spinner-adding-${process.pid}`);
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(temp, { recursive: true });
    try {
        for (const file of response.content.files) {
            const from = join(real, file.path);
            const to = join(temp, file.path);
            mkdirSync(dirname(to), { recursive: true });
            if (file.kind === "link") {
                symlinkSync(readlinkSync(from), to);
            } else {
                copyFileSync(from, to);
            }
        }
        if (new_name !== null) {
            const skill_md = join(temp, "SKILL.md");
            writeFileSync(skill_md, rename_in_frontmatter(readFileSync(skill_md), new_name));
        }
        const origin: SkillOrigin = {
            source: source.url, path: request.path, commit: response.commit,
            added: now.toISOString(), name: response.skill.name, tree: reviewed.hash,
        };
        writeFileSync(join(temp, SKILL_ORIGIN_FILE), `${JSON.stringify(origin, null, 2)}\n`);
        const moved = replaced.map((skill) => move_to_removed(places, skill, now));
        renameSync(temp, target);
        return { added: target, replaced: moved };
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}
