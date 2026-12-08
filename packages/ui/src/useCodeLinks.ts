// The answers of the daemon's resolve request, kept per session and worktree state, and the
// hook that turns the paths of a rendered text into links with them (`code-links.ts`). The
// texts that render together (a chat's messages on its first paint) share one request: the
// candidates wait a moment and go to the daemon in one body of at most `CODE_RESOLVE_MAX`.
import { useEffect, useMemo, useState } from "react";

import { CODE_RESOLVE_MAX, type CodeResolved, type LibraryPlace } from "@spinner/protocol";

import { codeCandidatesIn, linkCode } from "./code-links.ts";
import { resolveCode } from "./remote.ts";

/** What a text needs to link its paths: the session, and what says its worktrees changed. */
export interface CodeLinkSource {
    dir: string;
    /** The absolute path of the session directory. */
    sessionPath: string;
    /** `worktreeState` of the session's view: the answers are forgotten when it moves. */
    state: string;
    /** The session's project library, so files under its folder open in the `Project` root. */
    library?: LibraryPlace | undefined;
}

/** Candidates wait this long for the others of the same paint before the request leaves. */
const BATCH_WAIT_MS = 40;
/** The answers kept for one session and state; past it the oldest are forgotten. */
const ANSWERS_MAX = 5000;

interface Known {
    key: string;
    answers: Map<string, CodeResolved | null>;
    waiting: Set<string>;
    listeners: Set<() => void>;
    timer: number | null;
}

/** One session and state at a time: a new state forgets the answers of the old one. */
const known = new Map<string, Known>();

function knownFor(source: CodeLinkSource): Known {
    const key = `${source.dir}#${source.state}`;
    const held = known.get(source.dir);
    if (held !== undefined && held.key === key) {
        return held;
    }
    const fresh: Known = {
        key, answers: new Map(), waiting: new Set(), listeners: new Set(), timer: null,
    };
    known.set(source.dir, fresh);
    return fresh;
}

/** Forgets what is known of a session's paths: the Library's Refresh reads them again. */
export function forgetCodeLinks(dir: string): void {
    known.delete(dir);
}

/** Sends the waiting candidates, `CODE_RESOLVE_MAX` to a request, until none waits. */
async function flush(dir: string, held: Known): Promise<void> {
    held.timer = null;
    const batch = [...held.waiting].slice(0, CODE_RESOLVE_MAX);
    if (batch.length === 0) {
        return;
    }
    let found: CodeResolved[] = [];
    try {
        found = (await resolveCode(dir, batch)).found;
    } catch {
        // A daemon that does not answer leaves the paths as text; the next render asks again.
        batch.forEach((candidate) => held.waiting.delete(candidate));
        return;
    }
    for (const candidate of batch) {
        held.waiting.delete(candidate);
        held.answers.set(candidate, found.find((item) => item.candidate === candidate) ?? null);
    }
    for (const candidate of held.answers.keys()) {
        if (held.answers.size <= ANSWERS_MAX) {
            break;
        }
        held.answers.delete(candidate);
    }
    held.listeners.forEach((listener) => listener());
    if (held.waiting.size > 0) {
        await flush(dir, held);
    }
}

/**
 * `html` with the repo paths it names as links, once the daemon said which exist. Null
 * `source` (a session with no worktree, a text outside a session) returns `html` as it is.
 */
export function useCodeLinks(html: string, source: CodeLinkSource | null): string {
    const [answered, setAnswered] = useState(0);
    const key = source === null ? "" : `${source.dir}#${source.state}`;
    const candidates = useMemo(
        () => (source === null ? [] : codeCandidatesIn(html, source.sessionPath)),
        [html, key],
    );
    useEffect(() => {
        if (source === null) {
            return;
        }
        const held = knownFor(source);
        const unknown = candidates.filter((candidate) => !held.answers.has(candidate));
        if (unknown.length === 0) {
            return;
        }
        const listener = () => setAnswered((old) => old + 1);
        held.listeners.add(listener);
        unknown.forEach((candidate) => held.waiting.add(candidate));
        held.timer ??= window.setTimeout(() => void flush(source.dir, held), BATCH_WAIT_MS);
        return () => {
            held.listeners.delete(listener);
        };
    }, [candidates, key]);
    return useMemo(() => {
        if (source === null || candidates.length === 0) {
            return html;
        }
        return linkCode(
            html, source.dir, source.sessionPath, knownFor(source).answers, source.library,
        );
    }, [html, key, candidates, answered, source?.library?.repo, source?.library?.path]);
}
