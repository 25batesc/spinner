// The operator's settings (`<home>/settings.yaml`) and themes (`<home>/themes/<name>.json`),
// behind `GET|PUT /settings` and `GET /themes` (MISSION.md s011, Contracts "settings and
// themes"). Settings are the operator's preferences, which the UI edits; `config.yaml`
// (`config.ts`) stays the daemon's own configuration. A `PUT` replaces the whole document
// after validation: every key this build owns is as the UI wrote it. What else the file
// holds is carried (docs/PLUGINS.md, "The data rule"): a top-level key this build does not
// know and the block of a plugin that is not loaded are written back as they are. Themes
// are read on every `GET`, so a file the operator drops in shows on the next request; one
// with missing keys is reported with the keys and not listed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import type {
    DaemonPlugin,
    InvalidTheme,
    LayoutJson,
    LayoutSetting,
    PluginBlock,
    PluginJson,
    Settings,
    SettingsResponse,
    ThemeEntry,
    ThemesResponse,
} from "@spinner/protocol";
import {
    BUILTIN_THEMES,
    PLUGIN_SWITCH_KEY,
    SETTINGS_DEFAULT,
    SKILL_SOURCE_URL_MAX,
    SKILL_SOURCES_MAX,
    THEME_BUILTIN_NAMES,
    THEME_NAME_PATTERN,
    THEME_SYSTEM,
    is_thinking_level,
    validate_palette,
} from "@spinner/protocol";
import type { SpinnerHome } from "./home.js";

/** Upper bound on theme files one `GET /themes` reads. */
const THEMES_MAX = 200;

/** Upper bound on one theme file; a palette is a few hundred bytes. */
const THEME_FILE_BYTES_MAX = 256 * 1024;

/** The top-level keys this build writes. A `PUT` replaces each one. */
const OWNED_KEYS = [
    "theme", "motion", "default_model", "default_thinking", "default_project",
    "subagent_model", "subagent_thinking", "agents", "integrations", "sessions", "layouts",
    "skill_sources", "manual_preview_projects",
];
/**
 * `agents.harness`, `operator` and `review` are accepted and ignored: the terminal harness,
 * the operator agent and the review swarm are gone, and a request that still names them
 * must pass. A request does not store them.
 */
const SETTINGS_KEYS = [...OWNED_KEYS, "operator", "review"];
const AGENTS_KEYS = ["harness", "github"];
const SESSIONS_KEYS = ["spend_limit_usd"];

/** What the settings need of a plugin: the id of its block and its check. */
export type SettingsPlugin = Pick<DaemonPlugin, "id" | "check_settings">;

export function settings_path(home: SpinnerHome): string {
    return join(home.root, "settings.yaml");
}

export function themes_dir(home: SpinnerHome): string {
    return join(home.root, "themes");
}

/**
 * The settings on disk, or the defaults when the file is absent. A file that does not parse
 * or does not validate is reported as an error, so the UI shows the problem rather than
 * silently falling back. `integrations.<id>` is read for the plugins given and no other.
 */
export function read_settings(
    home: SpinnerHome,
    plugins: readonly SettingsPlugin[] = [],
): SettingsResponse {
    const path = settings_path(home);
    if (!existsSync(path)) {
        return { settings: { ...SETTINGS_DEFAULT }, path };
    }
    const raw: unknown = parse(readFileSync(path, "utf8"));
    // A file from another build may name keys this one does not. Leaving them out lets the
    // file load; a write carries them (`carried_settings`).
    const checked = check_document(known_keys(raw ?? {}, plugins), home, plugins, "file");
    if (typeof checked === "string") {
        throw new Error(`${path}: ${checked}`);
    }
    return { settings: checked, path };
}

/**
 * Validates and writes the document. Returns the reason as a string when invalid. The keys
 * of the file that this build does not own are written back with it.
 */
export function write_settings(
    home: SpinnerHome,
    input: unknown,
    plugins: readonly SettingsPlugin[] = [],
): SettingsResponse | string {
    const checked = validate_settings(input, home, plugins);
    if (typeof checked === "string") {
        return checked;
    }
    const path = settings_path(home);
    mkdirSync(home.root, { recursive: true });
    writeFileSync(path, settings_text(checked, carried_settings(path, plugins)));
    return { settings: checked, path };
}

/** What a settings file holds that this build does not own. */
interface CarriedSettings {
    /** Top-level keys this build does not write. */
    top: PluginBlock;
    /** `integrations.<id>` of each id no loaded plugin owns. */
    integrations: PluginBlock;
}

/**
 * The carried keys of the file as it is now. A file that is absent or does not parse has
 * none: the write that follows replaces it, as it always did.
 */
function carried_settings(path: string, plugins: readonly SettingsPlugin[]): CarriedSettings {
    const carried: CarriedSettings = { top: {}, integrations: {} };
    if (!existsSync(path)) {
        return carried;
    }
    let disk: unknown;
    try {
        disk = parse(readFileSync(path, "utf8"));
    } catch {
        return carried;
    }
    if (!is_block(disk)) {
        return carried;
    }
    for (const [key, value] of Object.entries(disk)) {
        if (!OWNED_KEYS.includes(key)) {
            carried.top[key] = value;
        }
    }
    const integrations = disk["integrations"];
    if (is_block(integrations)) {
        for (const [id, block] of Object.entries(integrations)) {
            if (!plugins.some((plugin) => plugin.id === id)) {
                carried.integrations[id] = block;
            }
        }
    }
    return carried;
}

/** The text the file gets: the checked settings, then what the file carried. */
function settings_text(settings: Settings, carried: CarriedSettings): string {
    if (Object.keys(carried.integrations).length === 0) {
        return stringify({ ...settings, ...carried.top });
    }
    const integrations = { ...settings.integrations, ...carried.integrations };
    return stringify({ ...settings, integrations, ...carried.top });
}

function is_block(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pure apart from the theme lookup: a request's document to `Settings`, or the first
 * problem as a string. Unknown keys are refused, so a typo does not sit in the file doing
 * nothing.
 */
export function validate_settings(
    input: unknown,
    home: SpinnerHome,
    plugins: readonly SettingsPlugin[] = [],
): Settings | string {
    return check_document(input, home, plugins, "request");
}

function check_document(
    input: unknown,
    home: SpinnerHome,
    plugins: readonly SettingsPlugin[],
    source: "file" | "request",
): Settings | string {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return "settings must be a mapping";
    }
    const record = input as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!SETTINGS_KEYS.includes(key)) {
            return `unknown key "${key}" (known: ${SETTINGS_KEYS.join(", ")})`;
        }
    }
    const theme = record["theme"] ?? THEME_SYSTEM;
    if (typeof theme !== "string" || theme.length === 0) {
        return "`theme` must be a non-empty string";
    }
    if (!theme_exists(home, theme)) {
        return `unknown theme "${theme}"; GET /themes lists the valid ones`;
    }
    const settings: Settings = { theme };
    const defaults = read_defaults(record);
    if (typeof defaults === "string") {
        return defaults;
    }
    Object.assign(settings, defaults);
    const integrations = read_integrations(record["integrations"], plugins, source);
    if (typeof integrations === "string") {
        return integrations;
    }
    if (integrations !== undefined) {
        settings.integrations = integrations;
    }
    const sessions = read_sessions(record["sessions"]);
    if (typeof sessions === "string") {
        return sessions;
    }
    if (sessions !== undefined) {
        settings.sessions = sessions;
    }
    const agents = record["agents"];
    if (agents !== undefined) {
        if (typeof agents !== "object" || agents === null || Array.isArray(agents)) {
            return "`agents` must be a mapping";
        }
        const block = agents as Record<string, unknown>;
        for (const key of Object.keys(block)) {
            if (!AGENTS_KEYS.includes(key)) {
                return `unknown key "agents.${key}" (known: ${AGENTS_KEYS.join(", ")})`;
            }
        }
        settings.agents = {};
        const github = block["github"];
        if (github !== undefined) {
            if (github !== "guarded" && github !== "full") {
                return "`agents.github` must be one of guarded, full";
            }
            settings.agents.github = github;
        }
    }
    const layouts = read_layouts(record["layouts"]);
    if (typeof layouts === "string") {
        return layouts;
    }
    if (layouts !== undefined) {
        settings.layouts = layouts;
    }
    const sources = read_skill_sources(record["skill_sources"]);
    if (typeof sources === "string") {
        return sources;
    }
    if (sources !== undefined) {
        settings.skill_sources = sources;
    }
    return settings;
}

/** The Skills page's sources: a bounded list of distinct, bounded strings, or the reason. */
function read_skill_sources(input: unknown): string[] | undefined | string {
    if (input === undefined) {
        return undefined;
    }
    if (!Array.isArray(input) || input.length > SKILL_SOURCES_MAX) {
        return `\`skill_sources\` must be a list of at most ${SKILL_SOURCES_MAX} URLs`;
    }
    const kept: string[] = [];
    for (const entry of input) {
        if (typeof entry !== "string" || entry === "" || entry.length > SKILL_SOURCE_URL_MAX) {
            return "`skill_sources`: each entry is a URL of 1 to "
                + `${SKILL_SOURCE_URL_MAX} characters`;
        }
        if (!kept.includes(entry)) {
            kept.push(entry);
        }
    }
    return kept;
}

const LAYOUTS_MAX = 20;
const LAYOUT_NAME_MAX = 40;
const LAYOUT_DEPTH_MAX = 12;

/** A list, or the reason it is not. A bad entry is dropped; the rest are kept. */
function read_layouts(input: unknown): LayoutSetting[] | undefined | string {
    if (input === undefined) {
        return undefined;
    }
    if (!Array.isArray(input)) {
        return "`layouts` must be a list";
    }
    const kept: LayoutSetting[] = [];
    const names = new Set<string>();
    for (const entry of input) {
        if (kept.length >= LAYOUTS_MAX) {
            break;
        }
        if (!is_record(entry)) {
            continue;
        }
        const name = entry["name"];
        const tree = entry["tree"];
        if (typeof name !== "string" || name.length === 0 || name.length > LAYOUT_NAME_MAX) {
            continue;
        }
        const key = name.toLowerCase();
        if (names.has(key) || !is_record(tree) || !json_bounded(tree, 0)) {
            continue;
        }
        names.add(key);
        // SAFETY: json_bounded accepted this value as JSON of bounded depth.
        kept.push({ name, tree: tree as LayoutJson });
    }
    return kept.length === 0 ? undefined : kept;
}

function json_bounded(value: unknown, depth: number): boolean {
    if (depth > LAYOUT_DEPTH_MAX) {
        return false;
    }
    if (value === null || typeof value === "boolean") {
        return true;
    }
    if (typeof value === "string") {
        return value.length <= 200;
    }
    if (typeof value === "number") {
        return Number.isFinite(value);
    }
    if (Array.isArray(value)) {
        return value.length <= 32 && value.every((item) => json_bounded(item, depth + 1));
    }
    if (!is_record(value) || Object.keys(value).length > 16) {
        return false;
    }
    return Object.values(value).every((item) => json_bounded(item, depth + 1));
}

/** Copies only keys this build knows, so a file with a stranger's key still loads. */
function known_keys(input: unknown, plugins: readonly SettingsPlugin[]): unknown {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return input;
    }
    const record = input as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    for (const key of SETTINGS_KEYS) {
        if (key in record) {
            kept[key] = record[key];
        }
    }
    if ("agents" in kept) {
        kept["agents"] = known_block(kept["agents"], AGENTS_KEYS);
    }
    if ("sessions" in kept) {
        const sessions = known_block(kept["sessions"], SESSIONS_KEYS);
        if (is_record(sessions) && Object.keys(sessions).length === 0) {
            delete kept["sessions"];
        } else {
            kept["sessions"] = sessions;
        }
    }
    if ("integrations" in kept) {
        const ids = plugins.map((plugin) => plugin.id);
        const integrations = known_block(kept["integrations"], ids);
        if (is_record(integrations) && Object.keys(integrations).length === 0) {
            delete kept["integrations"];
        } else {
            kept["integrations"] = integrations;
        }
    }
    return kept;
}

function is_record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The known keys of a mapping; a non-mapping is left for validation to refuse. */
function known_block(input: unknown, keys: readonly string[]): unknown {
    if (!is_record(input)) {
        return input;
    }
    const kept: Record<string, unknown> = {};
    for (const key of keys) {
        if (key in input) {
            kept[key] = input[key];
        }
    }
    return kept;
}

/** The optional defaults, or the first problem. */
function read_defaults(record: Record<string, unknown>): Partial<Settings> | string {
    const settings: Partial<Settings> = {};
    const motion = record["motion"];
    if (motion !== undefined) {
        if (typeof motion !== "boolean") {
            return "`motion` must be a boolean when given";
        }
        settings.motion = motion;
    }
    const manual = record["manual_preview_projects"];
    if (manual !== undefined) {
        if (!Array.isArray(manual) || manual.length > 1000) {
            return "`manual_preview_projects` must be a list of at most 1000 project names";
        }
        const projects = new Set<string>();
        for (const name of manual) {
            if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name)) {
                return "`manual_preview_projects` must contain project names";
            }
            projects.add(name);
        }
        settings.manual_preview_projects = [...projects];
    }
    const default_model = record["default_model"];
    if (default_model !== undefined) {
        if (typeof default_model !== "string" || default_model.length === 0) {
            return "`default_model` must be a non-empty string when given";
        }
        settings.default_model = default_model;
    }
    const default_thinking = record["default_thinking"];
    if (default_thinking !== undefined) {
        if (!is_thinking_level(default_thinking)) {
            return "`default_thinking` must be a thinking level when given";
        }
        settings.default_thinking = default_thinking;
    }
    const default_project = record["default_project"];
    if (default_project !== undefined) {
        if (typeof default_project !== "string" || default_project.length === 0) {
            return "`default_project` must be a non-empty string when given";
        }
        settings.default_project = default_project;
    }
    const subagent_model = record["subagent_model"];
    if (subagent_model !== undefined) {
        if (typeof subagent_model !== "string" || subagent_model.length === 0) {
            return "`subagent_model` must be a non-empty string when given";
        }
        settings.subagent_model = subagent_model;
    }
    const subagent_thinking = record["subagent_thinking"];
    if (subagent_thinking !== undefined) {
        if (!is_thinking_level(subagent_thinking)) {
            return "`subagent_thinking` must be a thinking level when given";
        }
        settings.subagent_thinking = subagent_thinking;
    }
    return settings;
}

/**
 * `integrations`, or undefined when the block is absent, or the first problem. A block no
 * loaded plugin owns is refused here, and one in the file never reaches this (`known_keys`).
 */
function read_integrations(
    input: unknown,
    plugins: readonly SettingsPlugin[],
    source: "file" | "request",
): Settings["integrations"] | undefined | string {
    if (input === undefined) {
        return undefined;
    }
    if (!is_block(input)) {
        return "`integrations` must be a mapping";
    }
    const checked: Record<string, PluginBlock> = {};
    for (const [id, block] of Object.entries(input)) {
        const plugin = plugins.find((entry) => entry.id === id);
        if (plugin === undefined) {
            const known = plugins.map((entry) => entry.id).join(", ");
            return `unknown key "integrations.${id}" (known: ${known})`;
        }
        const stored = check_block(plugin, block, source);
        if (typeof stored === "string") {
            return stored;
        }
        checked[id] = stored;
    }
    return checked;
}

/**
 * One plugin's block, or the problem: the switch, which is the base's, then the plugin's
 * own keys as the plugin checked them. A plugin without a check has no key of its own: one
 * in the file is dropped so the file loads, and one in a request is refused.
 */
function check_block(
    plugin: SettingsPlugin,
    block: PluginJson,
    source: "file" | "request",
): PluginBlock | string {
    const name = `integrations.${plugin.id}`;
    if (!is_block(block)) {
        return `\`${name}\` must be a mapping`;
    }
    const { [PLUGIN_SWITCH_KEY]: enabled, ...own } = block;
    if (enabled !== undefined && typeof enabled !== "boolean") {
        return `\`${name}.${PLUGIN_SWITCH_KEY}\` must be a boolean when given`;
    }
    let kept: PluginBlock = {};
    if (plugin.check_settings !== undefined) {
        const checked = plugin.check_settings(own, source);
        if (typeof checked === "string") {
            return checked;
        }
        kept = checked;
    } else if (source === "request" && Object.keys(own).length > 0) {
        return `unknown key "${name}.${Object.keys(own)[0]}" (known: ${PLUGIN_SWITCH_KEY})`;
    }
    // The switch is written last, so a plugin's check cannot answer another one.
    return enabled === undefined ? kept : { ...kept, [PLUGIN_SWITCH_KEY]: enabled };
}

/**
 * `sessions`, or undefined when the block is absent or only names a zero limit (no limit).
 * A negative or non-number is refused, as a bad `default_model` is.
 */
function read_sessions(input: unknown): Settings["sessions"] | undefined | string {
    if (input === undefined) {
        return undefined;
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return "`sessions` must be a mapping";
    }
    const record = input as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!SESSIONS_KEYS.includes(key)) {
            return `unknown key "sessions.${key}" (known: ${SESSIONS_KEYS.join(", ")})`;
        }
    }
    const limit = record["spend_limit_usd"];
    if (limit === undefined || limit === 0) {
        return undefined;
    }
    if (typeof limit !== "number" || !Number.isFinite(limit)) {
        return "`sessions.spend_limit_usd` must be a number when given";
    }
    if (limit < 0) {
        return "`sessions.spend_limit_usd` must not be negative";
    }
    return { spend_limit_usd: limit };
}

/** `system`, a built-in, or a user file that validates. */
function theme_exists(home: SpinnerHome, name: string): boolean {
    if (name === THEME_SYSTEM || (THEME_BUILTIN_NAMES as readonly string[]).includes(name)) {
        return true;
    }
    return list_themes(home).themes.some((entry) => entry.name === name);
}

/** The built-ins, then every `<home>/themes/*.json` by name; the invalid ones named. */
export function list_themes(home: SpinnerHome): ThemesResponse {
    const themes: ThemeEntry[] = THEME_BUILTIN_NAMES.map((name) => ({
        name,
        source: "builtin",
        palette: BUILTIN_THEMES[name],
    }));
    const invalid: InvalidTheme[] = [];
    const dir = themes_dir(home);
    if (!existsSync(dir)) {
        return { themes, invalid };
    }
    const files = readdirSync(dir)
        .filter((entry) => entry.endsWith(".json"))
        .sort();
    assert.ok(files.length <= THEMES_MAX, `more than ${THEMES_MAX} theme files in ${dir}`);
    for (const file of files) {
        const name = file.slice(0, -".json".length);
        const path = join(dir, file);
        const problem = user_theme(name, path);
        if ("palette" in problem) {
            themes.push({ name, source: "user", palette: problem.palette });
        } else {
            invalid.push(problem);
        }
    }
    return { themes, invalid };
}

function user_theme(
    name: string,
    path: string,
): { palette: ThemeEntry["palette"] } | InvalidTheme {
    if ((THEME_BUILTIN_NAMES as readonly string[]).includes(name)) {
        return { name, path, missing: [], reason: "shadows a built-in theme" };
    }
    if (!THEME_NAME_PATTERN.test(name)) {
        return { name, path, missing: [], reason: "name must match [a-z0-9][a-z0-9_-]{0,63}" };
    }
    const text = readFileSync(path, "utf8");
    if (text.length > THEME_FILE_BYTES_MAX) {
        return { name, path, missing: [], reason: `larger than ${THEME_FILE_BYTES_MAX} bytes` };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { name, path, missing: [], reason: `not JSON: ${reason}` };
    }
    const check = validate_palette(parsed);
    if (!check.ok) {
        return { name, path, missing: check.missing, reason: check.reason };
    }
    return { palette: check.palette };
}
