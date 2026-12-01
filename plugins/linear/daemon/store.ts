// The plugin's door to `session.yaml`. The base is the only writer of the file and hands a
// plugin its own block as parsed JSON (`PluginContext`, docs/PLUGINS.md); this module turns
// that into the typed `SessionLinear` the sync works on, and back. Nothing here opens a file.
import type { ChangeView, PluginContext, PluginSession, Session } from "@spinner/protocol";
import { session_linear, type SessionLinear } from "../protocol/linear.js";

/** A session as the sync reads it: the base's file, its changes, and the plugin's block. */
export interface TicketSession {
    dir: string;
    /** Absolute path of the session directory, for the lead's brief. */
    path: string;
    session: Session;
    /** The session's changes as the view shows them, oldest first. */
    changes: readonly ChangeView[];
    /** `session.yaml` `linear`; undefined before the first ticket. */
    linear: SessionLinear | undefined;
}

/** How the sync reads a session and stores its tickets. A test passes a home's own. */
export interface TicketStore {
    /** The session read now; null when it is gone or its file does not load. */
    read(dir: string): TicketSession | null;
    /** Stores the block in the file as it is now; undefined removes it. */
    write(dir: string, linear: SessionLinear | undefined): void;
}

/** Throws for a `linear` block that cannot be one; the caller logs it and writes nothing. */
export function ticket_session(session: PluginSession): TicketSession {
    return {
        dir: session.summary.dir,
        path: session.summary.path,
        session: session.summary.session,
        changes: session.changes,
        linear: session_linear(session.block),
    };
}

export function ticket_store(ctx: Pick<PluginContext, "session" | "write_block">): TicketStore {
    return {
        read: (dir) => {
            const session = ctx.session(dir);
            return session === null ? null : ticket_session(session);
        },
        write: (dir, linear) => ctx.write_block(dir, linear),
    };
}
