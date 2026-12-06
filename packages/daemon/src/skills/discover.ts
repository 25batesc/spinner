// The installed skills of this machine, as pi finds them for the operator: the groups, each
// skill's state and what it costs in every prompt. The order is pi's
// (`core/package-manager.js`, `resolve` and `resourcePrecedenceRank`): the entries of
// `settings.skills`, then `<config>/skills`, then `~/.agents/skills`, then the packages in
// the order of `settings.packages`. pi keeps the first skill of a name among the skills that
// are on (`core/skills.js`, `loadSkills`; `core/resource-loader.js` loads only what
// `getEnabledResources` returns), and reads one real file once (`toResolvedPaths`).
// A project's own `.pi/skills` and `.agents/skills` are not the operator's configuration
// and are not read.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type {
    InstalledSkill, SkillCostParts, SkillGroup, SkillOrigin, SkillRemoval, SkillsResponse,
} from "@spinner/protocol";
import { SKILL_ORIGIN_FILE, SKILL_PACKAGES_MAX, SKILLS_MAX } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import {
    add_path_entries, collect_skill_entries, is_enabled, is_pattern, package_skill_files,
    package_source, read_skill_file, resolve_entry, skill_prompt_cost,
    SKILLS_PROMPT_FRAME_CHARS, type PackageForm, type SkillEntries, type SkillFileRead,
} from "./pi-rules.js";
import { read_pi_settings, type PackageEntry, type PiSettings } from "./pi-settings.js";

/** The machine's places, so a test reads temporary directories only. */
export interface SkillPlaces {
    /** pi's config directory: `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
    config_dir: string;
    /** The operator's home directory, for `~/.agents/skills` and a `~` in a path. */
    user_home: string;
    home: SpinnerHome;
}

/** The places of the daemon's own environment. */
export function skill_places(
    home: SpinnerHome, env: NodeJS.ProcessEnv, user_home: string = homedir(),
): SkillPlaces {
    const dir = env["PI_CODING_AGENT_DIR"];
    const config_dir = dir !== undefined && dir !== "" ? dir : join(user_home, ".pi", "agent");
    return { config_dir, user_home, home };
}

/** Where a removed skill goes. */
export function removed_dir(home: SpinnerHome): string {
    return join(home.root, "removed-skills");
}

/** How pi's settings switch one skill: which key holds its rule and what the rule names. */
export interface SkillRule {
    /** `skills`, or the entry of `packages` at this index of the file's list. */
    key: { top: true } | { top: false; index: number };
    /** The directory a relative pattern is read against. */
    base: string;
    /** True where plain entries narrow the set (`applyPatterns`). */
    use_includes: boolean;
    /** The package's filter as it is: undefined loads all, an empty list none. */
    filter: readonly string[] | undefined;
}

/** A skill with what the daemon needs to act on it and the page does not. */
export interface FoundSkill {
    skill: InstalledSkill;
    read: SkillFileRead;
    rule: SkillRule;
}

export interface Discovery {
    places: SkillPlaces;
    settings: PiSettings;
    found: FoundSkill[];
    response: SkillsResponse;
}

interface Candidate {
    file: string;
    group: SkillGroup;
    enabled: boolean;
    rule: SkillRule;
}

export function skill_id(file: string): string {
    return createHash("sha256").update(file).digest("hex").slice(0, 16);
}

function group_note(entries: SkillEntries, extra: string | null): string | null {
    const notes = extra === null ? [] : [extra];
    if (entries.ignore_files) {
        notes.push(
            "An ignore file is here. pi skips what it excludes; this page does not read it.",
        );
    }
    if (entries.truncated) {
        notes.push("The directory is larger than the page reads; some skills are not listed.");
    }
    return notes.length === 0 ? null : notes.join(" ");
}

/** True when `path` is `root` or below it, by the paths as written. */
export function is_within(root: string, path: string): boolean {
    const rel = relative(root, path);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function listed_candidates(places: SkillPlaces, settings: PiSettings, out: Candidate[]): void {
    const { config_dir, user_home } = places;
    const patterns = settings.skills.filter(is_pattern);
    const plain = settings.skills.filter((entry) => !is_pattern(entry));
    plain.forEach((entry, index) => {
        const path = resolve_entry(entry, config_dir, user_home);
        const entries: SkillEntries = { files: [], ignore_files: false, truncated: false };
        add_path_entries(path, entries);
        // A Spinner agent's config directory is a copy with links (`pi_idle_overlay`): a
        // relative entry that climbs out of pi's directory lands beside the copy instead.
        const relative_out = !isAbsolute(entry.trim()) && !entry.trim().startsWith("~")
            && !is_within(config_dir, path);
        const extra = !existsSync(path)
            ? "This path does not exist, so pi loads nothing from it."
            : relative_out
                ? "pi in a terminal loads this. A Spinner agent does not: the entry is relative "
                    + "and leaves pi's config directory. Write it as an absolute path to have both."
                : null;
        const group: SkillGroup = {
            id: `listed:${index}`, kind: "listed", label: entry, path,
            note: group_note(entries, extra),
        };
        const rule: SkillRule = {
            key: { top: true }, base: config_dir, use_includes: true, filter: undefined,
        };
        for (const file of entries.files) {
            const enabled = is_enabled(file, patterns, config_dir, user_home, true);
            out.push({ file, group, enabled, rule });
        }
        if (entries.files.length === 0) {
            out.push({ file: "", group, enabled: false, rule });
        }
    });
}

function auto_candidates(places: SkillPlaces, settings: PiSettings, out: Candidate[]): void {
    const { config_dir, user_home } = places;
    const locations = [
        {
            id: "user", kind: "user" as const, label: "Your skills",
            dir: join(config_dir, "skills"), base: config_dir, mode: "pi" as const,
        },
        {
            id: "agents", kind: "agents" as const, label: "~/.agents/skills",
            dir: join(user_home, ".agents", "skills"), base: join(user_home, ".agents"),
            mode: "agents" as const,
        },
    ];
    for (const location of locations) {
        const entries = collect_skill_entries(location.dir, location.mode);
        const group: SkillGroup = {
            id: location.id, kind: location.kind, label: location.label, path: location.dir,
            note: group_note(entries, null),
        };
        const rule: SkillRule = {
            key: { top: true }, base: location.base, use_includes: false, filter: undefined,
        };
        for (const file of entries.files) {
            const enabled = is_enabled(file, settings.skills, location.base, user_home, false);
            out.push({ file, group, enabled, rule });
        }
        if (entries.files.length === 0 && location.kind === "user") {
            out.push({ file: "", group, enabled: false, rule });
        }
    }
}

/** The `skills` filter of a package entry: undefined for a string or an object without one. */
export function package_filter(entry: PackageEntry): string[] | undefined {
    if (typeof entry === "string") {
        return undefined;
    }
    const filter = entry["skills"];
    return Array.isArray(filter) ? filter.filter((item) => typeof item === "string") : undefined;
}

/** Which of pi's three paths reads the package's skills (`package_skill_files`). */
export function package_form(entry: PackageEntry): PackageForm {
    if (typeof entry === "string") {
        return "string";
    }
    return package_filter(entry) === undefined ? "default" : "filter";
}

/** `applyPackageFilter`: no filter loads all, an empty one none, else the patterns decide. */
export function package_enabled(
    file: string, filter: readonly string[] | undefined, root: string, user_home: string,
): boolean {
    if (filter === undefined) {
        return true;
    }
    return filter.length > 0 && is_enabled(file, filter, root, user_home, true);
}

function package_candidates(places: SkillPlaces, settings: PiSettings, out: Candidate[]): void {
    const { config_dir, user_home } = places;
    for (const { index, entry } of settings.packages.slice(0, SKILL_PACKAGES_MAX)) {
        const source = typeof entry === "string" ? entry : entry.source;
        const place = package_source(source, config_dir, user_home);
        const filter = package_filter(entry);
        const form = package_form(entry);
        const installed = existsSync(place.path);
        const entries = installed
            ? package_skill_files(place.path, user_home, form)
            : { files: [], ignore_files: false, truncated: false };
        const group: SkillGroup = {
            id: `package:${index}`, kind: "package", label: source,
            path: installed ? place.path : null,
            note: group_note(
                entries,
                installed
                    ? null
                    : "pi has not installed this package here yet. It does at its next start.",
            ),
        };
        const rule: SkillRule = {
            key: { top: false, index }, base: place.path, use_includes: true, filter,
        };
        for (const file of entries.files) {
            const enabled = package_enabled(file, filter, place.path, user_home);
            out.push({ file, group, enabled, rule });
        }
        if (entries.files.length === 0) {
            out.push({ file: "", group, enabled: false, rule });
        }
    }
}

function real_or_same(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return path;
    }
}

function read_origin(dir: string): SkillOrigin | null {
    try {
        const parsed: unknown = JSON.parse(readFileSync(join(dir, SKILL_ORIGIN_FILE), "utf8"));
        const record = parsed as Record<string, unknown>;
        const { source, path, commit, added, name, tree } = record;
        if (typeof source === "string" && typeof path === "string"
            && typeof commit === "string" && typeof added === "string") {
            return {
                source, path, commit, added,
                ...(typeof name === "string" ? { name } : {}),
                ...(typeof tree === "string" ? { tree } : {}),
            };
        }
    } catch {
        return null;
    }
    return null;
}

interface Removal {
    removal: SkillRemoval;
    note: string | null;
    link_target: string | null;
}

/** What `remove` can do: only a skill directly in `<config>/skills` is the operator's alone. */
function removal_of(candidate: Candidate, path: string, places: SkillPlaces): Removal {
    const { group } = candidate;
    let link_target: string | null = null;
    try {
        if (lstatSync(path).isSymbolicLink()) {
            link_target = real_or_same(path);
        }
    } catch {
        link_target = null;
    }
    if (group.kind === "package") {
        const note = `It is part of the package ${group.label}. Switch it off, or remove the `
            + "whole package.";
        return { removal: "none", note, link_target };
    }
    if (group.kind === "listed") {
        const note = "It is in a directory that `skills` in pi's settings lists, which is not "
            + "Spinner's to move. Switch it off instead.";
        return { removal: "none", note, link_target };
    }
    if (group.kind === "agents") {
        const note = "It is in ~/.agents/skills, which other tools read too. "
            + "Switch it off instead.";
        return { removal: "none", note, link_target };
    }
    const root = join(places.config_dir, "skills");
    if (link_target !== null) {
        return { removal: "link", note: null, link_target };
    }
    // A skill below a linked directory (a clone linked into `skills/`) is not here to move.
    if (!is_within(real_or_same(root), real_or_same(dirname(path)))) {
        const note = "It is inside a linked directory, which is not Spinner's to move. "
            + "Switch it off instead.";
        return { removal: "none", note, link_target };
    }
    return { removal: "move", note: null, link_target };
}

const NO_COST: SkillCostParts = { name: 0, description: 0, path: 0, markup: 0 };

/** What pi adds to the prompt for a skill at `file`; nothing with `disable-model-invocation`. */
export function installed_cost(read: SkillFileRead, file: string): SkillCostParts {
    if (read.disable_model_invocation) {
        return NO_COST;
    }
    return skill_prompt_cost({ name: read.name, description: read.description, file });
}

/** True for an entry of `settings.skills` that is the same path in an agent's copy. */
function is_fixed_entry(entry: string): boolean {
    const text = entry.trim();
    return isAbsolute(text) || text.startsWith("~");
}

/**
 * Where a Spinner agent's copy of pi's config directory is (`agents/harness.ts`,
 * `pi_idle_overlay` under `<session>/agents/<agent>/pi`), and how much longer that path is
 * than pi's own before the two names are counted.
 */
function agent_config_of(places: SkillPlaces): SkillsResponse["agent_config"] {
    const fixed = join(places.home.sessions, "agents", "pi", "idle-config");
    return {
        pattern: join(places.home.sessions, "<session>", "agents", "<agent>", "pi", "idle-config"),
        // Two more separators stand around the two names.
        extra: fixed.length + 2 - places.config_dir.length,
    };
}

/**
 * Since when a skill is here: the time the page added it, else the older of the birth and
 * the last change of its file (a copy that kept its times is as old as they say).
 */
function added_of(file: string, origin: SkillOrigin | null): string | null {
    if (origin !== null && !Number.isNaN(Date.parse(origin.added))) {
        return new Date(origin.added).toISOString();
    }
    try {
        const stats = statSync(file);
        const born = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
        return new Date(Math.min(born, stats.mtimeMs)).toISOString();
    } catch {
        return null;
    }
}

function skill_of(
    candidate: Candidate, read: SkillFileRead, state: InstalledSkill["state"],
    reason: string | null, places: SkillPlaces,
): InstalledSkill {
    const { file, group } = candidate;
    const declared = basename(file) === "SKILL.md";
    const path = declared ? dirname(file) : file;
    const removal = removal_of(candidate, path, places);
    const cost = installed_cost(read, file);
    const origin = declared ? read_origin(path) : null;
    const fixed_entry = group.kind === "listed" && is_fixed_entry(group.label);
    return {
        id: skill_id(file),
        group: group.id,
        name: read.name,
        description: read.description,
        path,
        file,
        state,
        reason,
        cost: cost.name + cost.description + cost.path + cost.markup,
        cost_parts: cost,
        // pi joins every path of its own directories from the config directory it was given.
        cost_differs_in_agent: !read.disable_model_invocation
            && is_within(places.config_dir, file) && !fixed_entry,
        update: null,
        usage: { days_7: 0, days_30: 0, days_90: 0, all: 0, commands: 0, last: null },
        added: added_of(file, origin),
        disable_model_invocation: read.disable_model_invocation,
        link_target: removal.link_target,
        removal: removal.removal,
        removal_note: removal.note,
        origin,
        notes: read.notes,
    };
}

/** Everything pi would find for the operator, with each skill's state. */
export function discover_skills(places: SkillPlaces): Discovery {
    const settings = read_pi_settings(places.config_dir);
    const candidates: Candidate[] = [];
    listed_candidates(places, settings, candidates);
    auto_candidates(places, settings, candidates);
    package_candidates(places, settings, candidates);
    const groups: SkillGroup[] = [];
    const found: FoundSkill[] = [];
    const real_seen = new Set<string>();
    const winners = new Map<string, string>();
    let truncated = false;
    for (const candidate of candidates) {
        if (!groups.includes(candidate.group)) {
            groups.push(candidate.group);
        }
        // A group with no skill has one candidate without a file, so the group is drawn.
        if (candidate.file === "") {
            continue;
        }
        const real = real_or_same(candidate.file);
        if (real_seen.has(real)) {
            continue;
        }
        real_seen.add(real);
        const read = read_skill_file(candidate.file);
        if (read === null) {
            continue;
        }
        if (found.length >= SKILLS_MAX) {
            truncated = true;
            break;
        }
        let state: InstalledSkill["state"] = "on";
        let reason: string | null = null;
        const winner = winners.get(read.name);
        if (read.problem !== null) {
            state = "not_loaded";
            reason = read.problem;
        } else if (!candidate.enabled) {
            state = "off";
        } else if (winner !== undefined) {
            state = "shadowed";
            reason = `pi finds ${winner} first and keeps that one under this name.`;
        } else {
            winners.set(read.name, candidate.file);
        }
        const skill = skill_of(candidate, read, state, reason, places);
        found.push({ skill, read, rule: candidate.rule });
    }
    const response: SkillsResponse = {
        config_dir: places.config_dir,
        settings_path: settings.path,
        settings_error: settings.error,
        groups,
        skills: found.map((entry) => entry.skill),
        truncated,
        removed_dir: removed_dir(places.home),
        cost_frame: SKILLS_PROMPT_FRAME_CHARS,
        agent_config: agent_config_of(places),
        // The routes fill this from the ledger (`usage.ts`); discovery reads no ledger.
        usage: { recorded: 0, now: new Date(0).toISOString(), backfill: "done", others: [] },
    };
    return { places, settings, found, response };
}
