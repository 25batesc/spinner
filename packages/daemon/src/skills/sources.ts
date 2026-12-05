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
import type {
    SkillAddRequest, SkillOrigin, SkillReviewResponse, SkillSource, SkillSourceCache,
    SourceSkill, SourceSkillsResponse,
} from "@spinner/protocol";
import {
    SKILL_BYTES_MAX, SKILL_CLONE_BYTES_MAX, SKILL_CLONE_SECONDS_MAX, SKILL_FILES_MAX,
    SKILL_MD_BYTES_MAX, SKILL_ORIGIN_FILE, SKILL_SOURCE_URL_MAX, SKILL_WALK_ENTRIES_MAX,
    SKILLS_MAX,
} from "@spinner/protocol";
import type { JobLog } from "../jobs/jobs.js";
import { read_skill_tree, skill_content } from "./actions.js";
import {
    discover_skills, is_within, type Discovery, type FoundSkill, type SkillPlaces,
} from "./discover.js";
import { collect_skill_entries, read_skill_file, type SkillFileRead } from "./pi-rules.js";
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

function source_skill(repo: string, path: string, discovery: Discovery): SourceSkill {
    const dir = path === "" ? repo : join(repo, path);
    const read = read_declared(dir);
    const installed = discovery.found.find((entry) => entry.skill.name === read.name);
    const same = installed !== undefined
        && read_skill_tree(installed.skill.path).hash === read_skill_tree(dir).hash;
    return {
        path,
        name: read.name,
        description: read.description,
        cost: read.disable_model_invocation ? 0 : read.name.length + read.description.length,
        status: installed === undefined ? "new" : same ? "installed" : "different",
        problem: read.problem,
    };
}

/** `GET /skills/sources/:id/skills`: the cached clone's skills against the machine's. */
export function list_source_skills(
    places: SkillPlaces, source: SkillSource,
): SourceSkillsResponse {
    const { repo } = cached(places, source);
    const discovery = discover_skills(places);
    const { dirs, truncated } = source_skill_dirs(repo);
    return {
        source,
        skills: dirs.map((path) => source_skill(repo, path, discovery)),
        truncated,
    };
}

/** The hash of the cached copy an installed skill came from, or null when there is none. */
export function origin_hash(places: SkillPlaces, found: FoundSkill): string | null {
    const origin = found.skill.origin;
    if (origin === null) {
        return null;
    }
    const repo = repo_dir(places, source_id(origin.source));
    const dir = join(repo, origin.path);
    if (!existsSync(join(dir, "SKILL.md")) || !is_within(repo, dir)) {
        return null;
    }
    return read_skill_tree(dir).hash;
}

interface Reviewed {
    response: SkillReviewResponse;
    /** The skill's directory in the clone. */
    dir: string;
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
    const skill = source_skill(repo, path, discovery);
    const tree = read_skill_tree(dir);
    const bytes = readFileSync(join(dir, "SKILL.md"));
    const dir_name = path === "" ? skill.name : basename(path);
    const target = join(places.config_dir, "skills", dir_name);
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
    const installed = discovery.found.find((entry) => entry.skill.name === skill.name);
    if (installed !== undefined) {
        blockers.push(
            `A skill named ${skill.name} is installed already (${installed.skill.path}). `
            + "Remove that one first: the page does not replace a skill.",
        );
    } else if (existsSync(target)) {
        blockers.push(`${target} exists already.`);
    }
    return {
        dir,
        response: {
            source,
            skill,
            commit,
            text: bytes.subarray(0, SKILL_MD_BYTES_MAX).toString("utf8"),
            text_truncated: bytes.length > SKILL_MD_BYTES_MAX,
            content: skill_content(read_declared(dir), tree),
            target,
            blockers,
        },
    };
}

/**
 * `POST /skills/sources/:id/add`: copies the reviewed directory to `<config>/skills`, links
 * that stay inside as links, and writes the origin file. The copy is made beside the target
 * under a dot name, which pi skips, and renamed, so pi never sees half a skill.
 */
export function add_source_skill(
    places: SkillPlaces, source: SkillSource, request: SkillAddRequest, now: Date = new Date(),
): string {
    if (request.read !== true) {
        throw new SkillRefusal("Read the skill's files first, then say so.", 400);
    }
    const { response, dir } = review_source_skill(places, source, request.path);
    if (response.commit !== request.commit) {
        throw new SkillRefusal(
            "The source was refreshed after you read this skill. Read it again, then add it.",
        );
    }
    const blocker = response.blockers[0];
    if (blocker !== undefined) {
        throw new SkillRefusal(blocker);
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
        const origin: SkillOrigin = {
            source: source.url, path: request.path, commit: response.commit,
            added: now.toISOString(),
        };
        writeFileSync(join(temp, SKILL_ORIGIN_FILE), `${JSON.stringify(origin, null, 2)}\n`);
        renameSync(temp, response.target);
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
    return response.target;
}
