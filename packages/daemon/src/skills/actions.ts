// What the Skills page does to an installed skill: read its files, switch it, remove it.
// A switch writes pi's own rule and nothing else (`pi-settings.ts`); a remove moves the
// skill's directory into Spinner's home and deletes nothing. Nothing here reads or moves a
// path outside the skill's own directory: a link is listed with its target and not followed.
import { createHash } from "node:crypto";
import {
    closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
    readlinkSync, readSync, realpathSync, renameSync, rmSync, unlinkSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type {
    SkillContent, SkillDetailResponse, SkillFile, SkillRemoveResponse,
} from "@spinner/protocol";
import {
    SKILL_BYTES_MAX, SKILL_FILE_DEPTH_MAX, SKILL_FILES_MAX, SKILL_ORIGIN_FILE,
} from "@spinner/protocol";
import {
    discover_skills, is_within, package_enabled, removed_dir, type Discovery, type FoundSkill,
    type SkillPlaces,
} from "./discover.js";
import {
    is_enabled, is_pattern, matches_any_exact_pattern, type SkillFileRead,
} from "./pi-rules.js";
import { SkillRefusal, write_pi_key, type PackageEntry } from "./pi-settings.js";

/** File names that a shell or an interpreter runs. A file with the execute bit counts too. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
    ".sh", ".bash", ".zsh", ".fish", ".command", ".py", ".rb", ".pl", ".php", ".lua", ".js",
    ".mjs", ".cjs", ".ts", ".ps1", ".bat", ".cmd",
]);

export interface SkillTree {
    files: SkillFile[];
    truncated: boolean;
    bytes: number;
    /** A hash of every listed path and file content, to tell two copies apart. */
    hash: string;
}

function starts_with_shebang(path: string): boolean {
    const buffer = Buffer.alloc(2);
    let fd: number | null = null;
    try {
        fd = openSync(path, "r");
        return readSync(fd, buffer, 0, 2, 0) === 2 && buffer.toString("latin1") === "#!";
    } catch {
        return false;
    } finally {
        if (fd !== null) {
            closeSync(fd);
        }
    }
}

/**
 * The files of one skill directory, sorted, at most `SKILL_FILES_MAX` and
 * `SKILL_FILE_DEPTH_MAX` levels down. `.git` and the origin file are Spinner's and git's own
 * and are left out. A link is not followed: one that points outside the skill is
 * `link_outside`. For a loose Markdown skill the tree is that one file.
 */
export function read_skill_tree(path: string): SkillTree {
    const tree: SkillTree = { files: [], truncated: false, bytes: 0, hash: "" };
    const hash = createHash("sha256");
    let root_real: string;
    try {
        root_real = realpathSync(path);
        if (!lstatSync(root_real).isDirectory()) {
            const bytes = lstatSync(root_real).size;
            tree.files.push({ path: basename(path), kind: "file", bytes, target: null });
            tree.bytes = bytes;
            tree.hash = hash.update(readFileSync(root_real)).digest("hex");
            return tree;
        }
    } catch {
        return tree;
    }
    walk_tree(root_real, root_real, 0, tree, hash);
    tree.hash = hash.digest("hex");
    return tree;
}

function walk_tree(
    root: string, dir: string, depth: number, tree: SkillTree,
    hash: ReturnType<typeof createHash>,
): void {
    let names: string[];
    try {
        names = readdirSync(dir).sort();
    } catch {
        return;
    }
    for (const name of names) {
        const absolute = join(dir, name);
        const path = relative(root, absolute).split(sep).join("/");
        if (name === ".git" || path === SKILL_ORIGIN_FILE) {
            continue;
        }
        if (tree.files.length >= SKILL_FILES_MAX) {
            tree.truncated = true;
            return;
        }
        const stats = lstatSync(absolute);
        if (stats.isSymbolicLink()) {
            const target = readlinkSync(absolute);
            const inside = is_within(root, resolve(dir, target)) && link_stays(root, absolute);
            tree.files.push({ path, kind: inside ? "link" : "link_outside", bytes: 0, target });
            hash.update(`${path}\0->${target}\0`);
        } else if (stats.isDirectory()) {
            if (depth + 1 > SKILL_FILE_DEPTH_MAX) {
                tree.truncated = true;
                continue;
            }
            walk_tree(root, absolute, depth + 1, tree, hash);
        } else if (stats.isFile()) {
            const script = (stats.mode & 0o111) !== 0
                || SCRIPT_EXTENSIONS.has(extname(name).toLowerCase())
                || starts_with_shebang(absolute);
            tree.files.push({
                path, kind: script ? "script" : "file", bytes: stats.size, target: null,
            });
            tree.bytes += stats.size;
            if (tree.bytes > SKILL_BYTES_MAX) {
                tree.truncated = true;
                return;
            }
            hash.update(`${path}\0`).update(readFileSync(absolute)).update("\0");
        }
    }
}

/** True when the link's real target exists inside `root`; a broken link does not stay. */
function link_stays(root: string, link: string): boolean {
    try {
        return is_within(root, realpathSync(link));
    } catch {
        return false;
    }
}

function text_field(value: unknown): string | null {
    if (typeof value === "string" && value !== "") {
        return value;
    }
    if (Array.isArray(value) && value.length > 0) {
        return value.map((item) => String(item)).join(", ");
    }
    return null;
}

/** What the page shows of a skill beyond its row: the body, three fields and the files. */
export function skill_content(read: SkillFileRead, tree: SkillTree): SkillContent {
    return {
        body: read.body,
        body_truncated: read.truncated,
        license: text_field(read.fields["license"]),
        compatibility: text_field(read.fields["compatibility"]),
        allowed_tools: text_field(read.fields["allowed-tools"]),
        files: tree.files,
        files_truncated: tree.truncated,
        bytes: tree.bytes,
    };
}

export function find_skill(discovery: Discovery, id: string): FoundSkill {
    const found = discovery.found.find((entry) => entry.skill.id === id);
    if (found === undefined) {
        throw new SkillRefusal("This skill is not on the machine any more. Refresh the list.", 404);
    }
    return found;
}

/** `GET /skills/installed/:id`. `origin_hash` gives the hash of the source's cached copy. */
export function skill_detail(
    discovery: Discovery, id: string,
    origin_hash: (found: FoundSkill) => string | null,
): SkillDetailResponse {
    const found = find_skill(discovery, id);
    const tree = read_skill_tree(found.skill.path);
    const other = origin_hash(found);
    return {
        skill: found.skill,
        content: skill_content(found.read, tree),
        origin_differs: other === null ? null : other !== tree.hash,
    };
}

function strip(entry: string): string {
    return /^[!+-]/.test(entry) ? entry.slice(1) : entry;
}

function slashes(path: string): string {
    return path.split(sep).join("/");
}

/**
 * The entries of one rule list after a switch of `file`. Off: the exact `+` and `-` entries
 * for this file go, and `-<pattern>` is added when the skill would still load, as `pi
 * config` writes it (`config-selector.js`, `toggleTopLevelResource`). On: the exact `-`
 * entries go, and `+<pattern>` is added only when a glob still excludes the skill, so a
 * switch off and on again leaves the list as it was. `enabled` is pi's own rule over the
 * new list; a list that does not give the asked state is refused, never written.
 */
function switched_entries(
    entries: readonly string[], file: string, pattern: string, on: boolean, base: string,
    user_home: string, enabled: (next: readonly string[]) => boolean,
): string[] {
    const exact = (entry: string): boolean =>
        matches_any_exact_pattern(file, [strip(entry)], base, user_home);
    const drop = on ? ["-"] : ["+", "-"];
    const next = entries.filter((entry) => !(drop.includes(entry[0] ?? "") && exact(entry)));
    if (enabled(next) !== on) {
        next.push(`${on ? "+" : "-"}${pattern}`);
    }
    if (enabled(next) !== on) {
        throw new SkillRefusal(
            "pi's settings decide this skill with a rule the page does not rewrite. "
            + "Change `skills` in pi's settings.json yourself, or use `pi config`.",
        );
    }
    return next;
}

function switch_top(discovery: Discovery, found: FoundSkill, on: boolean): string[] | undefined {
    const { places, settings } = discovery;
    const { base, use_includes } = found.rule;
    const file = found.skill.file;
    // A file inside pi's directory is named as `pi config` names it, relative to its base.
    // One outside is named by its absolute path, which also holds in a Spinner agent's copy
    // of the config directory, where a relative path would start somewhere else.
    const inside = is_within(places.config_dir, file);
    const pattern = inside ? slashes(relative(places.config_dir, file)) : slashes(file);
    const next = switched_entries(
        settings.skills, file, pattern, on, base, places.user_home,
        (entries) => is_enabled(
            file, entries.filter(is_pattern), base, places.user_home, use_includes,
        ),
    );
    // No entry left is the file without the key, as it was before the first switch.
    return next.length === 0 ? undefined : next;
}

/**
 * A package's `skills` filter after a switch; undefined is no filter, which loads all. An
 * empty filter loads none, so the first skill switched on becomes its one plain entry, and
 * taking the last plain entry away leaves the empty filter.
 */
function package_filter_after(
    found: FoundSkill, pattern: string, on: boolean, user_home: string,
): string[] | undefined {
    const { filter, base: root } = found.rule;
    const file = found.skill.file;
    if (filter === undefined) {
        return [`-${pattern}`];
    }
    if (filter.length === 0) {
        return [pattern];
    }
    if (!on) {
        const without = filter.filter((item) => item !== pattern);
        const was_plain = without.length < filter.length;
        if (was_plain && !package_enabled(file, without, root, user_home)) {
            return without;
        }
    }
    const next = switched_entries(
        filter, file, pattern, on, root, user_home,
        (entries) => entries.length === 0 || package_enabled(file, entries, root, user_home),
    );
    return next.length === 0 ? undefined : next;
}

function switch_package(
    discovery: Discovery, found: FoundSkill, index: number, on: boolean,
): unknown[] {
    const { places, settings } = discovery;
    const pattern = slashes(relative(found.rule.base, found.skill.file));
    // SAFETY: `read_pi_settings` accepted `packages` as a list and this entry as one of pi's.
    const packages = [...(settings.value["packages"] as unknown[])];
    const entry = packages[index] as PackageEntry;
    const object: Record<string, unknown> = typeof entry === "string"
        ? { source: entry }
        : { ...entry };
    const next = package_filter_after(found, pattern, on, places.user_home);
    if (next === undefined) {
        delete object["skills"];
    } else {
        object["skills"] = next;
    }
    // pi folds an object with nothing but its source back to the string
    // (`config-selector.js`, `togglePackageResource`).
    packages[index] = Object.keys(object).length === 1 ? object["source"] : object;
    return packages;
}

/** Switches one skill and returns the backup's path. A skill pi cannot load has no switch. */
export async function switch_skill(
    discovery: Discovery, id: string, on: boolean,
): Promise<string | null> {
    const found = find_skill(discovery, id);
    const { skill, rule } = found;
    if (discovery.settings.error !== null) {
        throw new SkillRefusal(discovery.settings.error);
    }
    if (skill.state === "not_loaded") {
        throw new SkillRefusal(`pi cannot load ${skill.name}: ${skill.reason ?? ""}`);
    }
    if ((skill.state !== "off") === on) {
        return null;
    }
    if (rule.key.top) {
        return write_pi_key(discovery.settings, "skills", switch_top(discovery, found, on));
    }
    const packages = switch_package(discovery, found, rule.key.index, on);
    return write_pi_key(discovery.settings, "packages", packages);
}

function utc_stamp(now: Date): string {
    return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Names tried for one removed skill in one second before the remove is refused. */
const REMOVED_NAME_TRIES_MAX = 20;

/**
 * Moves the skill out of `<config>/skills` into `<home>/removed-skills/<name>-<stamp>` and
 * returns the list after it. A linked skill moves as a link: what it points to stays. A
 * skill that is not the operator's own alone is refused with the sentence of its row.
 */
export function remove_skill(
    places: SkillPlaces, id: string, now: Date = new Date(),
): SkillRemoveResponse {
    const discovery = discover_skills(places);
    const { skill } = find_skill(discovery, id);
    if (skill.removal === "none") {
        throw new SkillRefusal(skill.removal_note ?? "This skill cannot be removed alone.");
    }
    const root = join(places.config_dir, "skills");
    const parent_inside = is_within(realpathSync(root), realpathSync(dirname(skill.path)));
    if (!parent_inside || skill.path === root) {
        throw new SkillRefusal("This skill is not in your skills directory.");
    }
    const target_root = removed_dir(places.home);
    mkdirSync(target_root, { recursive: true });
    const stem = `${basename(skill.path).replace(/[^A-Za-z0-9._-]/g, "_")}-${utc_stamp(now)}`;
    let moved_to = join(target_root, stem);
    for (let n = 2; existsSync(moved_to) && n <= REMOVED_NAME_TRIES_MAX; n += 1) {
        moved_to = join(target_root, `${stem}-${n}`);
    }
    if (existsSync(moved_to)) {
        throw new SkillRefusal(`${moved_to} exists already. Try again in a second.`);
    }
    try {
        renameSync(skill.path, moved_to);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
            throw error;
        }
        // Another volume: copy, links as links, then take the original away.
        cpSync(skill.path, moved_to, { recursive: true, verbatimSymlinks: true });
        if (skill.removal === "link") {
            unlinkSync(skill.path);
        } else {
            rmSync(skill.path, { recursive: true });
        }
    }
    return { skills: discover_skills(places).response, moved_to };
}
