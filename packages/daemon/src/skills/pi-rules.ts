// pi's own rules for skills, read from pi 1.5.2 (`@earendil-works/pi-coding-agent`, `dist/`).
// The Skills page must show what pi loads, so every rule here is a copy of one function of
// pi, named in the comment above it. When pi changes a rule, this is the one module to
// change; `pi-rules.test.ts` holds the cases derived from pi's source, and one test compares
// the list with the real pi when `pi` is on PATH.
//
// What is not copied: pi skips what `.gitignore`, `.ignore` and `.fdignore` exclude
// (`core/skills.js`, `addIgnoreRules`, through the `ignore` package). The page reads no
// ignore file. `collect_skill_entries` reports that it saw one, and the page says so.
import { existsSync, globSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
    basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep,
} from "node:path";
import { parse } from "yaml";
import {
    SKILL_DESCRIPTION_MAX,
    SKILL_MD_BYTES_MAX,
    SKILL_NAME_MAX,
    SKILL_WALK_ENTRIES_MAX,
} from "@spinner/protocol";

/** Directory levels one walk goes down. pi has no bound; a link that loops needs one. */
const WALK_DEPTH_MAX = 12;

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];

export interface Frontmatter {
    fields: Record<string, unknown>;
    body: string;
}

function is_record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `utils/frontmatter.js`, `parseFrontmatter`: the text between a first line `---` and the
 * next line that starts with `---` is YAML. Throws what the YAML parser throws; pi does not
 * load a `SKILL.md` whose frontmatter throws.
 */
export function parse_frontmatter(text: string): Frontmatter {
    const stripped = text.startsWith("\uFEFF") ? text.slice(1) : text;
    const normalized = stripped.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!normalized.startsWith("---")) {
        return { fields: {}, body: normalized };
    }
    const end = normalized.indexOf("\n---", 3);
    if (end === -1) {
        return { fields: {}, body: normalized };
    }
    const yaml = normalized.slice(4, end);
    const body = normalized.slice(end + 4).trim();
    if (yaml === "") {
        return { fields: {}, body };
    }
    const parsed: unknown = parse(yaml);
    return { fields: is_record(parsed) ? parsed : {}, body };
}

/** `core/skills.js`, `validateName`: the specification's name rules. pi warns and loads. */
export function name_notes(name: string): string[] {
    const notes: string[] = [];
    if (name.length > SKILL_NAME_MAX) {
        notes.push(`The name has ${name.length} characters; the limit is ${SKILL_NAME_MAX}.`);
    }
    if (!/^[a-z0-9-]+$/.test(name)) {
        notes.push("The name must have only lowercase letters, digits and hyphens.");
    }
    if (name.startsWith("-") || name.endsWith("-")) {
        notes.push("The name must not start or end with a hyphen.");
    }
    if (name.includes("--")) {
        notes.push("The name must not have two hyphens in a row.");
    }
    return notes;
}

export interface SkillFileRead {
    name: string;
    description: string;
    disable_model_invocation: boolean;
    /** Null when pi loads the file, else why it does not, as a sentence. */
    problem: string | null;
    /** What the specification asks for and this file does not do, one sentence each. */
    notes: string[];
    fields: Record<string, unknown>;
    body: string;
    truncated: boolean;
}

/**
 * `core/skills.js`, `loadSkillFromFile`. A file that cannot be read, YAML that does not
 * parse, or no description: not loaded. The name is the frontmatter's, else the name of the
 * directory. Null for a loose Markdown file without a description: pi passes it by silently.
 * The check of the name against the directory is the specification's; pi does not make it.
 */
export function read_skill_file(file: string): SkillFileRead | null {
    const declared = basename(file) === "SKILL.md";
    const dir_name = basename(dirname(file));
    const base = {
        name: dir_name, description: "", disable_model_invocation: false,
        notes: [], fields: {}, body: "", truncated: false,
    };
    let text: string;
    let truncated = false;
    try {
        const bytes = readFileSync(file);
        truncated = bytes.length > SKILL_MD_BYTES_MAX;
        text = bytes.subarray(0, SKILL_MD_BYTES_MAX).toString("utf8");
    } catch (error) {
        const reason = error instanceof Error ? error.message : "it cannot be read";
        return { ...base, problem: `pi cannot read the file: ${reason}.` };
    }
    let parsed: Frontmatter;
    try {
        parsed = parse_frontmatter(text);
    } catch (error) {
        if (!declared) {
            return null;
        }
        // The parser's first line ends with a colon before its excerpt of the file.
        const first = error instanceof Error ? error.message.split("\n")[0] ?? "" : "";
        const reason = first.replace(/:\s*$/, "");
        const problem = `The frontmatter is not valid YAML, so pi does not load it: ${reason}.`;
        return { ...base, problem, truncated };
    }
    const { fields, body } = parsed;
    const raw = fields["description"];
    const has_description = typeof raw === "string" && raw.trim() !== "";
    if (!declared && !has_description) {
        return null;
    }
    const description = typeof raw === "string" ? raw : "";
    const front_name = typeof fields["name"] === "string" ? fields["name"] : "";
    const name = front_name !== "" ? front_name : dir_name;
    const notes = name_notes(name);
    if (description.length > SKILL_DESCRIPTION_MAX) {
        notes.push(
            `The description has ${description.length} characters; `
            + `the limit is ${SKILL_DESCRIPTION_MAX}.`,
        );
    }
    if (declared && front_name === "") {
        notes.push("The frontmatter has no name; pi uses the directory's name.");
    } else if (declared && front_name !== dir_name) {
        notes.push(
            `The name is not the directory's name (${dir_name}); `
            + "pi accepts that, other tools may not.",
        );
    }
    return {
        name,
        description,
        disable_model_invocation: fields["disable-model-invocation"] === true,
        problem: has_description ? null : "The file has no description, so pi does not load it.",
        notes,
        fields,
        body,
        truncated,
    };
}

/** Where a location is: `pi` for pi's own directories, `agents` for an `.agents/skills`. */
export type WalkMode = "pi" | "agents";

export interface SkillEntries {
    /** `SKILL.md` files and loose Markdown files, in pi's order. */
    files: string[];
    /** True when the walk met an ignore file, which pi reads and this module does not. */
    ignore_files: boolean;
    /** True when the walk stopped at a bound. */
    truncated: boolean;
}

interface WalkBudget {
    entries: number;
    ignore_files: boolean;
    truncated: boolean;
}

/**
 * `core/package-manager.js`, `collectSkillEntries`. A directory with a `SKILL.md` file is one
 * skill and is not walked further. Entries that start with a dot and `node_modules` are
 * skipped. A loose `.md` file counts at the root of a `pi` location and below the root of an
 * `agents` location. A symlink is followed; a broken one is skipped. The order is the order
 * `readdirSync` gives, which is what pi sees too.
 */
export function collect_skill_entries(dir: string, mode: WalkMode): SkillEntries {
    const budget: WalkBudget = {
        entries: SKILL_WALK_ENTRIES_MAX, ignore_files: false, truncated: false,
    };
    const files: string[] = [];
    walk(dir, dir, mode, 0, budget, files);
    return { files, ignore_files: budget.ignore_files, truncated: budget.truncated };
}

function entry_kind(dir: string, name: string): "file" | "dir" | "other" {
    try {
        const stats = statSync(join(dir, name));
        return stats.isDirectory() ? "dir" : stats.isFile() ? "file" : "other";
    } catch {
        return "other";
    }
}

function walk(
    dir: string, root: string, mode: WalkMode, depth: number, budget: WalkBudget,
    files: string[],
): void {
    let names: string[];
    try {
        names = readdirSync(dir);
    } catch {
        return;
    }
    if (IGNORE_FILE_NAMES.some((name) => names.includes(name))) {
        budget.ignore_files = true;
    }
    if (names.includes("SKILL.md") && entry_kind(dir, "SKILL.md") === "file") {
        files.push(join(dir, "SKILL.md"));
        return;
    }
    for (const name of names) {
        if (name.startsWith(".") || name === "node_modules") {
            continue;
        }
        budget.entries -= 1;
        if (budget.entries < 0) {
            budget.truncated = true;
            return;
        }
        const kind = entry_kind(dir, name);
        const loose = (mode === "pi" && dir === root) || (mode === "agents" && dir !== root);
        if (kind === "file" && name.endsWith(".md") && loose) {
            files.push(join(dir, name));
        } else if (kind === "dir") {
            if (depth + 1 >= WALK_DEPTH_MAX) {
                budget.truncated = true;
                continue;
            }
            walk(join(dir, name), root, mode, depth + 1, budget, files);
        }
    }
}

function posix(path: string): string {
    return path.split(sep).join("/");
}

/** `utils/paths.js`, `normalizePath`: `~` and `~/` are the home directory. */
function expand_tilde(path: string, user_home: string): string {
    if (path === "~") {
        return user_home;
    }
    return path.startsWith("~/") ? join(user_home, path.slice(2)) : path;
}

/**
 * `utils/paths.js`, `resolvePath`: an entry of `settings.json` against the directory of the
 * file. Not a real path: pi compares the paths as written.
 */
export function resolve_entry(entry: string, base: string, user_home: string): string {
    const expanded = expand_tilde(entry.trim(), user_home);
    return isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded);
}

/**
 * pi matches with `minimatch`. Node's `path.matchesGlob` is the same library with the
 * platform's case rule, so no dependency is added; a pattern it refuses matches nothing.
 */
function glob_matches(path: string, pattern: string): boolean {
    try {
        return matchesGlob(path, pattern);
    } catch {
        return false;
    }
}

/** The forms of one skill file a pattern can name: the file and, for `SKILL.md`, its parent. */
function pattern_targets(file: string, base: string): { exact: string[]; names: string[] } {
    const exact = [posix(relative(base, file)), posix(file)];
    const names = [basename(file)];
    if (basename(file) === "SKILL.md") {
        const parent = dirname(file);
        exact.push(posix(relative(base, parent)), posix(parent));
        names.push(basename(parent));
    }
    return { exact, names };
}

/**
 * `core/package-manager.js`, `matchesAnyPattern`: a glob matches the path relative to the
 * base, the file's name or the absolute path; for a `SKILL.md`, also its directory's.
 */
export function matches_any_pattern(
    file: string, patterns: readonly string[], base: string, user_home: string,
): boolean {
    const { exact, names } = pattern_targets(file, base);
    return patterns.some((pattern) => {
        const glob = posix(expand_tilde(pattern, user_home));
        return [...exact, ...names].some((target) => glob_matches(target, glob));
    });
}

/**
 * `core/package-manager.js`, `matchesAnyExactPattern`: an exact path (after a leading `./`)
 * equals the path relative to the base or the absolute path; for a `SKILL.md`, also its
 * directory's.
 */
export function matches_any_exact_pattern(
    file: string, patterns: readonly string[], base: string, user_home: string,
): boolean {
    const { exact } = pattern_targets(file, base);
    return patterns.some((pattern) => {
        const cut = pattern.startsWith("./") ? pattern.slice(2) : pattern;
        return exact.includes(posix(expand_tilde(cut, user_home)));
    });
}

interface SplitPatterns {
    includes: string[];
    excludes: string[];
    force_in: string[];
    force_out: string[];
}

function split_patterns(patterns: readonly string[]): SplitPatterns {
    const split: SplitPatterns = { includes: [], excludes: [], force_in: [], force_out: [] };
    for (const pattern of patterns) {
        if (pattern.startsWith("+")) {
            split.force_in.push(pattern.slice(1));
        } else if (pattern.startsWith("-")) {
            split.force_out.push(pattern.slice(1));
        } else if (pattern.startsWith("!")) {
            split.excludes.push(pattern.slice(1));
        } else {
            split.includes.push(pattern);
        }
    }
    return split;
}

/** `core/package-manager.js`, `isPattern`: an entry that is a rule and not a path to read. */
export function is_pattern(entry: string): boolean {
    return /^[!+-]/.test(entry) || entry.includes("*") || entry.includes("?");
}

/**
 * `core/package-manager.js`, `isEnabledByOverrides` and `applyPatterns`, for one file. With
 * `use_includes` (the entries of `settings.skills` and a package's filter, `applyPatterns`),
 * plain globs narrow the set first. Then `!glob` excludes, `+path` includes again, and
 * `-path` excludes last. The skills pi finds by itself (`isEnabledByOverrides`) skip the
 * first step.
 */
export function is_enabled(
    file: string, patterns: readonly string[], base: string, user_home: string,
    use_includes: boolean,
): boolean {
    const split = split_patterns(patterns);
    let enabled = true;
    if (use_includes && split.includes.length > 0) {
        enabled = matches_any_pattern(file, split.includes, base, user_home);
    }
    if (matches_any_pattern(file, split.excludes, base, user_home)) {
        enabled = false;
    }
    if (matches_any_exact_pattern(file, split.force_in, base, user_home)) {
        enabled = true;
    }
    if (matches_any_exact_pattern(file, split.force_out, base, user_home)) {
        enabled = false;
    }
    return enabled;
}

export type PackageSourceKind = "npm" | "git" | "local";

export interface PackageSource {
    kind: PackageSourceKind;
    /** Where pi installs it, or reads it for a local package. */
    path: string;
}

/**
 * `core/package-manager.js`, `parseSource`, `getManagedNpmInstallPath`, `getGitInstallPath`
 * and `utils/git.js`, `parseGitUrl`: `npm:<name>[@version]` is under `npm/node_modules`, a
 * git source under `git/<host>/<path>`, anything else is a path against the config
 * directory. pi also looks in the global npm root for a package an older pi installed
 * there; that needs `npm root -g`, so this module does not.
 */
export function package_source(
    source: string, config_dir: string, user_home: string,
): PackageSource {
    if (source.startsWith("npm:")) {
        const spec = source.slice(4).trim();
        const name = /^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/.exec(spec)?.[1] ?? spec;
        return { kind: "npm", path: join(config_dir, "npm", "node_modules", name) };
    }
    const git = git_place(source);
    if (git !== null) {
        return { kind: "git", path: join(config_dir, "git", git.host, git.path) };
    }
    return { kind: "local", path: resolve_entry(source, config_dir, user_home) };
}

function git_place(source: string): { host: string; path: string } | null {
    const prefixed = source.startsWith("git:") && !source.startsWith("git://");
    const url = prefixed ? source.slice(4).trim() : source.trim();
    let host = "";
    let path = "";
    const scp = /^git@([^:]+):(.+)$/.exec(url);
    if (scp !== null) {
        host = scp[1] ?? "";
        path = scp[2] ?? "";
    } else if (/^(https?|ssh|git):\/\//.test(url)) {
        try {
            const parsed = new URL(url);
            host = parsed.hostname;
            path = parsed.pathname.replace(/^\/+/, "");
        } catch {
            return null;
        }
    } else if (prefixed && url.includes("/")) {
        host = url.slice(0, url.indexOf("/"));
        path = url.slice(url.indexOf("/") + 1);
    } else {
        return null;
    }
    // A ref follows the path after `@`; the install directory has none.
    const cut = path.includes("@") ? path.slice(0, path.indexOf("@")) : path;
    const clean = cut.replace(/\.git$/, "").replace(/\/+$/, "");
    if (host === "" || clean.split("/").length < 2 || clean.split("/").includes("..")) {
        return null;
    }
    return { host, path: clean };
}

export type ResourceKind = "extensions" | "skills" | "prompts" | "themes";

/** `core/pi-manifest.js`, `readPiManifest`: the string lists under `pi` in `package.json`. */
export function read_manifest(root: string): Partial<Record<ResourceKind, string[]>> | null {
    let pkg: unknown;
    try {
        pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    } catch {
        return null;
    }
    const pi = is_record(pkg) ? pkg["pi"] : undefined;
    if (!is_record(pi)) {
        return null;
    }
    const manifest: Partial<Record<ResourceKind, string[]>> = {};
    for (const kind of ["extensions", "skills", "prompts", "themes"] as const) {
        const entries = pi[kind];
        if (Array.isArray(entries) && entries.every((entry) => typeof entry === "string")) {
            manifest[kind] = entries as string[];
        }
    }
    return manifest;
}

/** How `settings.packages` names a package: a string, an object, an object with `skills`. */
export type PackageForm = "string" | "default" | "filter";

/**
 * The skills a package offers, before the operator's filter. pi has three paths, and they
 * differ when the manifest has no `skills` list (`core/package-manager.js`):
 * - a string entry (`collectPackageResources`): a manifest that lists any resource decides
 *   alone, so one without `skills` offers none; no manifest means the `skills/` directory;
 * - an object without `skills` (`collectDefaultResources`): the manifest's list when it has
 *   one, else the `skills/` directory;
 * - an object with `skills` (`collectManifestFiles`): the manifest's list when it is not
 *   empty, else the `skills/` directory.
 * A manifest's own `!`, `+` and `-` rules apply; a glob entry is expanded as
 * `expandPackageGlob` does: sorted, without dot paths.
 */
export function package_skill_files(
    root: string, user_home: string, form: PackageForm,
): SkillEntries {
    const manifest = read_manifest(root);
    const entries = manifest?.skills;
    const listed = manifest !== null && Object.keys(manifest).length > 0;
    const from_manifest = form === "string"
        ? listed
        : form === "default" ? entries !== undefined : (entries?.length ?? 0) > 0;
    if (!from_manifest) {
        return collect_skill_entries(join(root, "skills"), "pi");
    }
    const found: SkillEntries = { files: [], ignore_files: false, truncated: false };
    const own = entries ?? [];
    for (const entry of own.filter((item) => !/^[!+-]/.test(item))) {
        const paths = entry.includes("*") || entry.includes("?")
            ? globSync(entry, { cwd: root })
                .filter((match) => match.split(sep).every((part) => !part.startsWith(".")))
                .sort()
                .map((match) => resolve(root, match))
            : [resolve(root, entry)];
        for (const path of paths) {
            add_path_entries(path, found);
        }
    }
    const rules = own.filter((item) => /^[!+-]/.test(item));
    found.files = found.files.filter((file) => is_enabled(file, rules, root, user_home, true));
    return found;
}

/**
 * `core/package-manager.js`, `collectFilesFromPaths` for skills: a file as it is, a
 * directory through the walk, a path that does not exist as nothing.
 */
export function add_path_entries(path: string, found: SkillEntries): void {
    if (!existsSync(path)) {
        return;
    }
    const kind = entry_kind(dirname(path), basename(path));
    if (kind === "file") {
        found.files.push(path);
    } else if (kind === "dir") {
        const walked = collect_skill_entries(path, "pi");
        found.files.push(...walked.files);
        found.ignore_files ||= walked.ignore_files;
        found.truncated ||= walked.truncated;
    }
}

/** `core/skills.js`, `escapeXml`: how pi writes a value between two tags. */
function escape_xml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

/**
 * The text around the list of skills in pi's system prompt. `core/skills.js`,
 * `formatSkillsForPrompt` writes the three sentences, an empty line and the two
 * `available_skills` tags. `core/system-prompt.js`, `buildSystemPromptSections` trims that
 * and puts it between `<skills>` and `</skills>`, each on its own line, and pi-ai's
 * `getSystemMessageText` (`utils/text.js`) joins the sections with an empty line. pi names
 * the `read` tool in the second sentence when the agent has it, which is pi's default and
 * what a Spinner agent has; an agent with `bash` and no `read` gets a shorter sentence.
 */
const PROMPT_HEAD = [
    "",
    "",
    "<skills>",
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load a skill's file when the task matches its description.",
    "Resolve relative paths against the skill's directory (parent of SKILL.md). "
        + "Use absolute paths in tool calls.",
    "",
    "<available_skills>",
].join("\n");
const PROMPT_TAIL = "\n</available_skills>\n</skills>";

/** Characters of the text around the list: counted once while any skill is in the prompt. */
export const SKILLS_PROMPT_FRAME_CHARS = PROMPT_HEAD.length + PROMPT_TAIL.length;

export interface PromptSkill {
    name: string;
    description: string;
    /** The skill's file as pi names it: `Skill.filePath`. */
    file: string;
}

/** What one skill adds to the prompt, by part, in characters. */
export interface PromptCost {
    name: number;
    description: number;
    path: number;
    markup: number;
}

/**
 * `core/skills.js`, `formatSkillsForPrompt`, the five lines of one skill, each after a line
 * break: the `skill` tag, then the name, the description and the file's path between their
 * tags, escaped, then the closing tag.
 */
export function skill_prompt_entry(skill: PromptSkill): string {
    return [
        "",
        "  <skill>",
        `    <name>${escape_xml(skill.name)}</name>`,
        `    <description>${escape_xml(skill.description)}</description>`,
        `    <location>${escape_xml(skill.file)}</location>`,
        "  </skill>",
    ].join("\n");
}

/** The parts of `skill_prompt_entry` in characters; they add up to its length. */
export function skill_prompt_cost(skill: PromptSkill): PromptCost {
    const name = escape_xml(skill.name).length;
    const description = escape_xml(skill.description).length;
    const path = escape_xml(skill.file).length;
    const markup = skill_prompt_entry(skill).length - name - description - path;
    return { name, description, path, markup };
}

/**
 * Everything pi adds to its system prompt for these skills, in pi's order: the empty line
 * before the section, the frame and one entry per skill. Empty for no skill, as pi writes
 * no section then. The caller leaves out a skill with `disable-model-invocation`.
 */
export function skills_prompt_text(skills: readonly PromptSkill[]): string {
    if (skills.length === 0) {
        return "";
    }
    return PROMPT_HEAD + skills.map(skill_prompt_entry).join("") + PROMPT_TAIL;
}
