// The address of a service of a stack (docs/STACK_SPEC.md, "Addresses"): the short name a
// session has in its addresses, the hostnames one service answers on, and which of them
// Spinner shows. Pure: the daemon stores the short name and writes the routes, the UI reads
// the words. A service always answers on `<service>.<session id>.localhost`; a session that
// has a short name answers on `<service>.<short name>[.<project>].localhost` as well.
import type { StackSpec } from "./stack-spec.js";

/** A short name is one DNS label of at most this many characters. */
export const SHORT_NAME_CHARS_MAX = 30;

/** Words of a title a short name is made from, at most. */
const SHORT_NAME_WORDS_MAX = 3;

/** A DNS label holds at most this many characters. */
const DNS_LABEL_CHARS_MAX = 63;

/** What a stack spec writes when it builds its own services' addresses from the id. */
export const ID_ADDRESS_TEXT = "${SESSION_ID}.localhost";

/** What it writes instead for the address Spinner shows. */
export const SESSION_HOST_TEXT = "${SESSION_HOST}";

/** Words that say nothing in an address. */
const FILLER_WORDS: ReadonlySet<string> = new Set([
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it",
    "its", "let", "lets", "me", "my", "of", "on", "or", "our", "please", "so", "that", "the",
    "this", "to", "we", "with", "you", "your",
]);

/** A session id (`s17`): never a short name of another session, since it is an address. */
function is_session_id(name: string): boolean {
    return /^s\d+$/.test(name);
}

/** What the address needs of a session: `session.yaml` has these keys. */
export interface AddressSession {
    id: string;
    short_name?: string;
    project?: string;
}

/**
 * Why `name` cannot be the short name of session `session_id`, as one sentence, or null. The
 * session's own id is the one name of the form `s<digits>` it may have: it is what a
 * session gets whose title leaves no word.
 */
export function short_name_problem(name: string, session_id: string): string | null {
    if (name === session_id) {
        return null;
    }
    if (name.length === 0 || name.length > SHORT_NAME_CHARS_MAX) {
        return `A short name has 1 to ${SHORT_NAME_CHARS_MAX} characters.`;
    }
    if (!/^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(name)) {
        return (
            "A short name is lower-case letters, digits and dashes; it starts with a letter " +
            "and does not end with a dash."
        );
    }
    if (is_session_id(name)) {
        return `${name} reads as a session's id; pick another short name.`;
    }
    return null;
}

/**
 * The short name a session gets at its first spin up, from its title at that moment: the
 * words in lower-case ASCII, without filler words and without the project's own words, from
 * the first that starts with a letter; three of them, joined by dashes, cut at a word to
 * `SHORT_NAME_CHARS_MAX`. A title that leaves nothing gives the session's id.
 */
export function short_name_from_title(
    title: string,
    project: string | undefined,
    session_id: string,
): string {
    const own = new Set(project === undefined ? [] : [project, ...project.split("-")]);
    const ascii = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const words = ascii.split(/[^a-z0-9]+/)
        .filter((word) => word !== "" && !FILLER_WORDS.has(word) && !own.has(word));
    const first = words.findIndex((word) => /^[a-z]/.test(word));
    const kept = first === -1 ? [] : words.slice(first, first + SHORT_NAME_WORDS_MAX);
    while (kept.length > 1 && kept.join("-").length > SHORT_NAME_CHARS_MAX) {
        kept.pop();
    }
    const name = kept.join("-").slice(0, SHORT_NAME_CHARS_MAX);
    return name === "" || is_session_id(name) ? session_id : name;
}

/** `name` when no entry of `taken` is it, else `name-2`, `name-3`: the first that is free. */
export function unique_short_name(name: string, taken: readonly string[]): string {
    const used = new Set(taken);
    if (!used.has(name)) {
        return name;
    }
    for (let n = 2; n <= used.size + 2; n += 1) {
        const suffix = `-${n}`;
        const base = name.slice(0, SHORT_NAME_CHARS_MAX - suffix.length).replace(/-+$/, "");
        if (!used.has(`${base}${suffix}`)) {
            return `${base}${suffix}`;
        }
    }
    // Unreachable: `used.size + 1` candidates cannot all be among `used.size` names.
    return name;
}

/**
 * The project's name as the label of an address, or null when it cannot be one: a name that
 * starts or ends with a dash or is longer than a DNS label, and a name that reads as a
 * session's id. The sessions of such a project keep the address with the id.
 */
export function project_label(project: string): string | null {
    const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(project)
        && project.length <= DNS_LABEL_CHARS_MAX;
    return label && !is_session_id(project) ? project : null;
}

/** How many times the stack spec writes `${SESSION_ID}.localhost` in a service's `env`. */
export function id_address_count(spec: Pick<StackSpec, "services">): number {
    let count = 0;
    for (const service of Object.values(spec.services)) {
        for (const value of Object.values(service.env ?? {})) {
            count += String(value).split(ID_ADDRESS_TEXT).length - 1;
        }
    }
    return count;
}

/** The part of an address after the service's label that carries the session's id. */
export function id_session_host(session_id: string): string {
    return `${session_id}.localhost`;
}

/**
 * The part of an address after the service's label that carries the short name:
 * `evals.atlas.localhost`, or `platformer.localhost` for a session with no project. Null
 * for a session that has no short name yet, and for a project whose name is not a label.
 */
export function named_session_host(session: AddressSession): string | null {
    if (session.short_name === undefined) {
        return null;
    }
    if (session.project === undefined) {
        return `${session.short_name}.localhost`;
    }
    const label = project_label(session.project);
    return label === null ? null : `${session.short_name}.${label}.localhost`;
}

/**
 * Which address Spinner shows, opens and gives to the agents: the one with the short name,
 * except for a session that has none and for a stack spec that writes its own services'
 * addresses with the id. There a page opened at one name would call its API at the other,
 * which the app's own origin rules can refuse, so the address with the id stays the shown
 * one. This is the one place that decides it.
 */
export function shown_address(
    session: AddressSession,
    spec: Pick<StackSpec, "services">,
): "name" | "id" {
    if (named_session_host(session) === null) {
        return "id";
    }
    return id_address_count(spec) > 0 ? "id" : "name";
}

/**
 * The part after the service's label of every address of the session's services, the shown
 * one first. `${SESSION_HOST}` in a stack spec's `env` is the first entry.
 */
export function session_hosts(
    session: AddressSession,
    spec: Pick<StackSpec, "services">,
): string[] {
    const by_id = id_session_host(session.id);
    const named = named_session_host(session);
    if (named === null || named === by_id) {
        return [by_id];
    }
    return shown_address(session, spec) === "name" ? [named, by_id] : [by_id, named];
}
