// The types of the example plugin's blocks, and the pure rules its parts share. The daemon
// half, the UI half and the fixture part all import this file, so the three agree on what
// a block holds. It imports nothing but the seam's types: it runs in Node and in a browser.
//
// The base hands a plugin its block as parsed JSON and checks nothing inside it. A person
// can edit `session.yaml` by hand, so every reader below takes what is there and falls
// back to a default for what is missing or of another type. It never throws: a block the
// plugin cannot read must not take a session's view down with it.
import type { PluginBlock, PluginJson, PluginToolSpec, SessionView } from "@spinner/protocol";

/**
 * The plugin's id. It is also the key the plugin owns in three files (docs/PLUGINS.md,
 * "The data rule") and the segment of its routes, so it is written in this one place.
 */
export const HELLO_ID = "hello";

/** A note longer than this is refused. It is one line on a panel, not a document. */
export const NOTE_CHARS_MAX = 280;

/**
 * The key `hello` of `session.yaml`. A `type` and not an `interface`: only a type alias can
 * be handed to the seam where it takes JSON (`PluginJson`), which is how a block is stored.
 */
export type SessionHello = {
    /** What the operator wrote about the session. Empty when there is none. */
    note: string;
    /** The session's pull requests, as the daemon half counted them at the last poll. */
    pull_requests: number;
};

/** `integrations.hello` of `settings.yaml`, without the switch, which is the base's. */
export type HelloSettings = {
    /** The word the plugin's status line starts with. */
    greeting: string;
};

export const GREETING_DEFAULT = "Hello";
export const GREETING_CHARS_MAX = 40;

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The block of a session; undefined when the session has none. */
export function session_hello(block: PluginJson | undefined): SessionHello | undefined {
    if (!is_block(block)) {
        return undefined;
    }
    const { note, pull_requests } = block;
    return {
        note: typeof note === "string" ? note : "",
        pull_requests: typeof pull_requests === "number" ? pull_requests : 0,
    };
}

/** The plugin's slice of a session's view, which is the block as the daemon half sent it. */
export function hello_of(view: SessionView): SessionHello | undefined {
    return session_hello(view.plugins?.[HELLO_ID]);
}

/** The plugin's settings, with the default for a key the file does not state. */
export function hello_settings(block: PluginBlock): HelloSettings {
    const { greeting } = block;
    return { greeting: typeof greeting === "string" ? greeting : GREETING_DEFAULT };
}

/** `plugins.hello` of a project's row and page: what `project_summary` answers. */
export type ProjectHello = {
    /** True once the operator pressed `Say hello` for the project. */
    greeted: boolean;
};

/** The plugin's store names at most this many greeted projects; the oldest leave first. */
export const GREETED_PROJECTS_MAX = 200;

/** The greeted projects of the plugin's store document. A hand-edited file reads as none. */
export function greeted_projects(document: PluginBlock): string[] {
    const { greeted } = document;
    if (!Array.isArray(greeted)) {
        return [];
    }
    return greeted.filter((name) => typeof name === "string").slice(-GREETED_PROJECTS_MAX);
}

/**
 * The approval of the last wave at each project, of the plugin's store document: a newer
 * wave withdraws one that still waits. A hand-edited file reads as none.
 */
export function wave_approvals(document: PluginBlock): Record<string, string> {
    const { waves } = document;
    const entries = is_block(waves) ? Object.entries(waves) : [];
    return Object.fromEntries(entries.flatMap(([project, id]) =>
        typeof id === "string" ? [[project, id]] : []).slice(-GREETED_PROJECTS_MAX));
}

/** The plugin's slice of a project; not greeted when the slice is absent. */
export function project_hello(slice: PluginJson | undefined): ProjectHello {
    return { greeted: is_block(slice) && slice["greeted"] === true };
}

/** The variable an agent of a session gets: the greeting of the settings. */
export const HELLO_GREETING_ENV = "HELLO_GREETING";

/** The made-up shell commands the example's guard is asked about, and the one it refuses. */
export const HELLO_COMMAND_TRIGGER = "\\bhello-[a-z]+";
export const HELLO_COMMAND_REFUSED = "hello-shout";

/** A note in an agent's prompt is cut to this: a prompt line has 160 characters. */
export const NOTE_PROMPT_CHARS_MAX = 120;

/**
 * The plugin's block of a project's `spinner.yaml`, the top-level key `hello`: the
 * project's own greeting. The base carries the block and checks nothing inside it.
 */
export type HelloBlock = {
    /** The word this project is greeted with; the setting's when absent. */
    greeting?: string;
};

/** The block as the plugin reads it. A block of another shape reads as an empty one. */
export function hello_block(block: PluginJson | undefined): HelloBlock {
    const greeting = is_block(block) ? block["greeting"] : undefined;
    return typeof greeting === "string" ? { greeting } : {};
}

/** The problem of the block's one key, in the loader's style; null when it is fine. */
export function hello_block_problem(block: PluginJson): string | null {
    if (!is_block(block)) {
        return "`hello` must be a mapping";
    }
    const stranger = Object.keys(block).find((key) => key !== "greeting");
    if (stranger !== undefined) {
        return `\`hello.${stranger}\` is not a key of the Hello example (known: greeting)`;
    }
    const { greeting } = block;
    const fits = greeting === undefined ||
        (typeof greeting === "string" && greeting !== "" && greeting.length <= GREETING_CHARS_MAX);
    return fits ? null : `\`hello.greeting\` must be 1 to ${GREETING_CHARS_MAX} characters`;
}

/**
 * The plugin's one tool for agents, as the model reads it. A tool's name starts with the
 * plugin's id and `_`. The description is prompt text the operator pays for: the base
 * bounds it and shows its size on the plugin's row. The daemon half adds what the tool
 * does; the fixture part reads the size from the same words.
 */
export const HELLO_TOOL: PluginToolSpec = {
    name: "hello_wave",
    description: "Ask the operator to say hello to this session's project. It starts a " +
        "job and answers at once; the operator approves or refuses.",
    parameters: { reason: { type: "string", description: "Why, in a few words." } },
    required: [],
    roles: ["lead", "worker"],
};

/** An approval of a wave waits this long for the operator, in seconds. */
export const WAVE_APPROVAL_LIFE_S = 600;
