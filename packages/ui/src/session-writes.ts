// Which request to the daemon is a change the operator made to a session, and the signal
// that says so. The write helpers (`events-client.ts`, `remote.ts`) report every write the
// daemon did not refuse; the app listens and moves the session up its list (`changed.ts`).
// The rule is here once, so no caller of a helper says what its write means. The helpers also
// hold each write open here until the daemon answers it, so the page is not loaded again
// under a request (`new-build.ts`). No React.

/**
 * Writes under a session that are not a change he made: `QUIET_WRITES`. Each is matched
 * against the path after `/sessions/<dir>/`, without its query.
 *
 * A preview asks for a sign-in address by itself when it shows, and again when he signs in
 * once more or opens it in a tab: the session is as it was.
 */
const PREVIEW_SIGN_IN = /^services\/[^/]+\/login$/;

/** A refresh reads the review threads from GitHub again and writes nothing of his. */
const THREADS_REFRESH = /^threads\/refresh$/;

/** Revealing a file, or copying it to Downloads, leaves the session's files as they were. */
const FILE_SHOWN = /^files\/(reveal|download)$/;
/** Revealing or downloading a project library document changes nothing of the session. */
const LIBRARY_SHOWN = /^library\/(reveal|download)$/;

/**
 * The Terminal panel starts its first shell by itself when it shows, and a shell is a
 * place he types in: starting, moving or ending one is not a change to the session.
 */
const TERMINAL = /^terminals(\/|$)/;

/**
 * The Database panel's query box sends its statement as a body, and the daemon runs it in a
 * read-only transaction: a read of the database is not a change he made to the session.
 */
const DATABASE_QUERY = /^database\/query$/;

/**
 * The Library's `Code` root only looks: asking which paths of a text exist, and opening a
 * file in VS Code, leave the session as it was.
 */
const CODE_LOOKED = /^code\/(resolve|open)$/;

const QUIET_WRITES: readonly RegExp[] = [
    PREVIEW_SIGN_IN, THREADS_REFRESH, FILE_SHOWN, LIBRARY_SHOWN, TERMINAL, DATABASE_QUERY,
    CODE_LOOKED,
];

const SESSION_WRITE = /^\/sessions\/([^/?#]+)\/([^?#]+)/;

/**
 * The session a request changed, or undefined: a read, a path that is not under one
 * session (`/sessions`, `/sessions/extract`, `/poll`, `/projects/…`), or a quiet write.
 */
export function changedSession(method: string, path: string): string | undefined {
    if (method === "GET" || method === "HEAD") {
        return undefined;
    }
    const match = SESSION_WRITE.exec(path);
    const dir = match?.[1];
    const rest = match?.[2];
    if (dir === undefined || rest === undefined || QUIET_WRITES.some((quiet) => quiet.test(rest))) {
        return undefined;
    }
    try {
        return decodeURIComponent(dir);
    } catch {
        // A stray percent sign is not a dir a helper wrote: the path names no session.
        return undefined;
    }
}

const listeners = new Set<(dir: string) => void>();

/** Calls `listener` with the dir of each session he changes. Returns the way to stop. */
export function onSessionChange(listener: (dir: string) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** A write helper calls this once the daemon answered a write without refusing it. */
export function reportWrite(method: string, path: string): void {
    const dir = changedSession(method, path);
    if (dir === undefined) {
        return;
    }
    for (const listener of listeners) {
        listener(dir);
    }
}

let writesOpen = 0;

/**
 * A write helper passes its request through this: the write is in flight until the daemon
 * answers it or the request fails.
 */
export async function untilAnswered(request: Promise<Response>): Promise<Response> {
    writesOpen += 1;
    try {
        return await request;
    } finally {
        writesOpen -= 1;
    }
}

/** True while a write waits for the daemon's answer. */
export function writeInFlight(): boolean {
    return writesOpen > 0;
}
