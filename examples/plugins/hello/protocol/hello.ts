// The types of the example plugin's blocks, and the pure rules its parts share. The daemon
// half, the UI half and the fixture part all import this file, so the three agree on what
// a block holds. It imports nothing but the seam's types: it runs in Node and in a browser.
//
// The base hands a plugin its block as parsed JSON and checks nothing inside it. A person
// can edit `session.yaml` by hand, so every reader below takes what is there and falls
// back to a default for what is missing or of another type. It never throws: a block the
// plugin cannot read must not take a session's view down with it.
import type { PluginBlock, PluginJson, SessionView } from "@spinner/protocol";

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
