// The operator's settings (`<home>/settings.yaml`) and themes (`<home>/themes/<name>.json`),
// behind `GET|PUT /settings` and `GET /themes` (MISSION.md s011, Contracts "settings and
// themes"). Settings are the operator's preferences, which the UI edits; `config.yaml`
// (`config.ts`) stays the daemon's own configuration. A `PUT` replaces the whole document
// after validation, so the file never holds a key the UI did not write. Themes are read on
// every `GET`, so a file the operator drops in shows on the next request; one with missing
// keys is reported with the keys and not listed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import type {
    InvalidTheme,
    LayoutJson,
    LayoutSetting,
    Settings,
    SettingsResponse,
    ThemeEntry,
    ThemesResponse,
} from "@spinner/protocol";
import {
    BUILTIN_THEMES,
    SETTINGS_DEFAULT,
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

/**
 * `agents.harness`, `operator` and `review` are accepted and ignored: the terminal harness,
 * the operator agent and the review swarm are gone, and a settings file that still names
 * them must load. They are not kept, so the next write of the file drops them.
 */
const SETTINGS_KEYS = [
    "theme", "default_model", "default_thinking", "default_project",
    "agents", "operator", "review", "integrations", "sessions", "layouts",
];
const AGENTS_KEYS = ["harness", "github"];
const INTEGRATION_KEYS = ["linear"];
const LINEAR_KEYS = ["enabled"];
const SESSIONS_KEYS = ["spend_limit_usd"];

export function settings_path(home: SpinnerHome): string {
    return join(home.root, "settings.yaml");
}

export function themes_dir(home: SpinnerHome): string {
    return join(home.root, "themes");
}

/**
 * The settings on disk, or the defaults when the file is absent. A file that does not parse
 * or does not validate is reported as an error, so the UI shows the problem rather than
 * silently falling back.
 */
export function read_settings(home: SpinnerHome): SettingsResponse {
    const path = settings_path(home);
    if (!existsSync(path)) {
        return { settings: { ...SETTINGS_DEFAULT }, path };
    }
    const raw: unknown = parse(readFileSync(path, "utf8"));
    // A file from another build may name keys this one does not. Dropping them lets the
    // file load; the next write of the document does not put them back.
    const checked = validate_settings(known_keys(raw ?? {}), home);
    if (typeof checked === "string") {
        throw new Error(`${path}: ${checked}`);
    }
    return { settings: checked, path };
}

/** Validates and writes the whole document. Returns the reason as a string when invalid. */
export function write_settings(home: SpinnerHome, input: unknown): SettingsResponse | string {
    const checked = validate_settings(input, home);
    if (typeof checked === "string") {
        return checked;
    }
    const path = settings_path(home);
    mkdirSync(home.root, { recursive: true });
    writeFileSync(path, stringify(checked));
    return { settings: checked, path };
}

/**
 * Pure apart from the theme lookup: the document to `Settings`, or the first problem as a
 * string. Unknown keys are refused, so a typo does not sit in the file doing nothing.
 */
export function validate_settings(input: unknown, home: SpinnerHome): Settings | string {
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
    const integrations = read_integrations(record["integrations"]);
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
    return settings;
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
function known_keys(input: unknown): unknown {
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
        const integrations = known_block(kept["integrations"], INTEGRATION_KEYS);
        if (is_record(integrations) && "linear" in integrations) {
            integrations["linear"] = known_block(integrations["linear"], LINEAR_KEYS);
        }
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
    return settings;
}

/** `integrations`, or undefined when the block is absent, or the first problem. */
function read_integrations(
    input: unknown,
): Settings["integrations"] | undefined | string {
    if (input === undefined) {
        return undefined;
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return "`integrations` must be a mapping";
    }
    const record = input as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!INTEGRATION_KEYS.includes(key)) {
            return `unknown key "integrations.${key}" (known: ${INTEGRATION_KEYS.join(", ")})`;
        }
    }
    const linear = record["linear"];
    if (linear === undefined) {
        return {};
    }
    if (typeof linear !== "object" || linear === null || Array.isArray(linear)) {
        return "`integrations.linear` must be a mapping";
    }
    const block = linear as Record<string, unknown>;
    for (const key of Object.keys(block)) {
        if (!LINEAR_KEYS.includes(key)) {
            return `unknown key "integrations.linear.${key}" (known: ${LINEAR_KEYS.join(", ")})`;
        }
    }
    const enabled = block["enabled"];
    if (enabled !== undefined && typeof enabled !== "boolean") {
        return "`integrations.linear.enabled` must be a boolean when given";
    }
    return { linear: enabled === undefined ? {} : { enabled } };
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

/** Absent means on, so a settings file without the key keeps syncing Linear. */
export function linear_enabled(settings: Settings): boolean {
    return settings.integrations?.linear?.enabled !== false;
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
