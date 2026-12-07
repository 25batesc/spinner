// The facts of a session for a list (the sessions list, the switcher), and which sessions
// a list shows, in which order. The PR words come from `changeStatus`, the same function
// the PR view uses, counted per change. Pure, so the lists only draw. The names say `card`
// because the list's rows were cards until 2026-12-02.
import type { ChangeView, SessionSetup, SessionView, SetupStep } from "@spinner/protocol";

import { compareChanged, type Changed } from "./changed.ts";
import { changeStatus } from "./changes.ts";
import {
    agentSentence, gaveUp, idleStepMs, lineOf, wakeSentence, type ActivityLine,
} from "./chat.ts";
import { commandBrief } from "./command-text.ts";
import { formatUsd } from "./costs.ts";
import { pluginSearchTerms } from "./plugins.ts";
import type { SidebarStorage } from "./sidebar.ts";
import { atSpendWarn, pausedCost, spendPaused } from "./spend.ts";
import { agentWorking, needsHuman, needsOperator } from "./state.ts";

export type CardSort = "changed" | "worked" | "name" | "cost" | "needs";
export type CardFilter = "active" | "up" | "needs" | "archived";

export const CARD_SORTS: readonly CardSort[] = ["changed", "worked", "name", "cost", "needs"];
export const CARD_FILTERS: readonly CardFilter[] = ["active", "up", "needs", "archived"];

export const CARDS_KEY = "spinner.cards.v1";

/**
 * The id the default sort was stored under until 2026-12-03, while it read his openings.
 * A window that stored it keeps the sort that took its place.
 */
const SORT_BEFORE_CHANGED = "opened";

export interface CardsChoice {
    filter: CardFilter;
    sort: CardSort;
    /** `Group by project`: the rows stand under their project's header. Off is a flat list. */
    grouped: boolean;
}

/**
 * A window without a stored choice: the active sessions, the one he changed last first,
 * by project.
 */
export const DEFAULT_CARDS: CardsChoice = { filter: "active", sort: "changed", grouped: true };

/** True when the list is sorted or filtered another way than a fresh one. */
export function cardsChanged(choice: CardsChoice): boolean {
    return choice.filter !== DEFAULT_CARDS.filter || choice.sort !== DEFAULT_CARDS.sort;
}

/** A counted status on line 2. Only `needs you` and `CI failing` keep a tone. */
export interface CardPrBit {
    text: string;
    count: number;
    tone: "plain" | "warn" | "fail";
}

export interface CardFace {
    title: string;
    working: boolean;
    prs: CardPrBit[];
    /** The checked-out branch, or null when the session has none. */
    branch: string | null;
    /** Under the title when the lead is working, waiting, or a wake is set. */
    activity: ActivityLine | null;
    cost: string | null;
    /** True when line 3 is the pause sentence, drawn in the warn tone. */
    costWarn: boolean;
}

export interface ListedSession {
    dir: string;
    view: SessionView;
    archived: boolean;
}

const OPEN_TEXT = "PR open";

/** `PR open` reads as `open` on a card; every other status keeps its words. */
function bitText(text: string): string {
    return text === OPEN_TEXT ? "open" : text;
}

function bitTone(text: string, tone: string): CardPrBit["tone"] {
    if (text === "needs you" && tone === "warn") {
        return "warn";
    }
    if (text === "CI failing" && tone === "fail") {
        return "fail";
    }
    return "plain";
}

/** Pull-request counts for the card, rank order, zeroes left out. */
export function cardPrBits(changes: readonly ChangeView[]): CardPrBit[] {
    const seen = new Map<string, CardPrBit & { rank: number }>();
    for (const change of changes) {
        if (change.prs.length === 0) {
            continue;
        }
        const status = changeStatus(change);
        const text = bitText(status.text);
        const found = seen.get(text);
        if (found === undefined) {
            seen.set(text, {
                text, count: 1, tone: bitTone(status.text, status.tone), rank: status.rank,
            });
        } else {
            found.count += 1;
        }
    }
    return [...seen.values()]
        .sort((a, b) => a.rank - b.rank)
        .map(({ text, count, tone }) => ({ text, count, tone }));
}

/** The activity line. Waiting-on-you forms win when the lead is not in a turn. */
export function cardActivityLine(view: SessionView, now: Date): ActivityLine | null {
    const at = now.getTime();
    const stalled = Object.values(view.activity ?? {}).find((row) => row.kind === "stalled");
    if (stalled !== undefined) {
        return lineOf(agentSentence(stalled, "", at), true, false);
    }
    // A step that does nothing is said as a stall is: a warning that is not his turn.
    const idle = Object.values(view.activity ?? {}).find((row) => idleStepMs(row, at) !== null);
    if (idle !== undefined) {
        return lineOf(agentSentence(idle, "", at), true, false);
    }
    if (view.summary.session.paused?.reason === "spend") {
        return lineOf("paused at the spending limit", true, false);
    }
    // A turn that ended on a model error is a warning too; it is his turn once Spinner
    // has stopped trying after the two hours.
    const refused = Object.values(view.activity ?? {}).find((row) => row.kind === "refused");
    if (refused !== undefined) {
        return lineOf(agentSentence(refused, "", at), true, gaveUp(refused));
    }
    const lead = view.activity?.lead;
    const leadTurn = view.summary.session.agents?.lead?.process === "running"
        && lead?.kind !== "waiting";
    if (leadTurn && lead !== undefined && (lead.kind === "tool" || lead.kind === "model")) {
        const full = agentSentence(lead, "", at);
        const suffix = setupSuffix(view);
        // A call that sleeps on purpose is long and no warning.
        const long = lead.kind === "tool" && lead.step?.kind !== "sleeping"
            && at - Date.parse(lead.since) >= 15 * 60_000;
        const warn = full.startsWith("waiting on the model") || long;
        return lineOf(suffix === null ? full : `${full}${suffix}`, warn, false);
    }
    const waiting = view.waiting_on_operator;
    if (waiting !== undefined && waiting !== null && waiting.excerpt.length > 0) {
        return lineOf(`waiting on you: ${waiting.excerpt}`, true, true);
    }
    const human = needsHuman(view);
    if (human !== null && !human.startsWith("waiting on you:")) {
        return lineOf(`needs you: ${human}`, true, true);
    }
    const wake = Object.values(view.activity ?? {}).find((row) => row.wake_note !== undefined);
    if (wake?.wake_note !== undefined && wake.wake_at !== undefined) {
        return lineOf(wakeSentence(wake.wake_note, wake.wake_at, at), false, false);
    }
    const setup = setupLine(view, now);
    if (setup !== null) {
        return setup;
    }
    const workers = workerLine(view);
    return workers === null ? null : lineOf(workers, false, false);
}

function setupOf(view: SessionView): SessionSetup | undefined {
    return view.setup ?? view.summary.session.setup;
}

/** The install the card names: the one running, else the first still waiting. */
function currentInstall(setup: SessionSetup): SetupStep | undefined {
    const installs = setup.steps.filter((step) => step.what === "install");
    return installs.find((step) => step.state === "running")
        ?? installs.find((step) => step.state === "waiting")
        ?? installs.find((step) => step.state === "failed");
}

function setupSuffix(view: SessionView): string | null {
    const setup = setupOf(view);
    if (setup?.state !== "running") {
        return null;
    }
    const repos = [...new Set(
        setup.steps
            .filter((step) => step.what === "install"
                && (step.state === "running" || step.state === "waiting"))
            .map((step) => step.repo),
    )];
    if (repos.length === 0) {
        return " · setting up";
    }
    return ` · setting up ${repos.join(", ")}`;
}

/** How the line of a session whose setup runs begins; the row draws the gear before it. */
export const SETTING_UP = "setting up: ";
/** How the line of a session whose setup failed begins; the row's mark is then a failure's. */
export const SETUP_FAILED = "setup failed";

function setupLine(view: SessionView, now: Date): ActivityLine | null {
    const setup = setupOf(view);
    if (setup === undefined || setup.state === "done") {
        return null;
    }
    const step = currentInstall(setup);
    const repo = step?.repo ?? setup.steps.find((item) => item.state === "failed")?.repo;
    const command = step?.command === undefined ? "" : commandBrief(step.command);
    const parts = [repo, command].filter((part) => part !== undefined && part.length > 0);
    const what = parts.join(" · ");
    if (setup.state === "failed") {
        const text = what.length === 0 ? SETUP_FAILED : `${SETUP_FAILED}: ${what}`;
        return lineOf(text, true, true);
    }
    const elapsed = elapsedAfterMinute(step?.started, now);
    const text = elapsed === null
        ? `${SETTING_UP}${what}`
        : `${SETTING_UP}${what} · ${elapsed}`;
    return lineOf(text, false, false);
}

function elapsedAfterMinute(iso: string | undefined, now: Date): string | null {
    if (iso === undefined) {
        return null;
    }
    const ms = now.getTime() - Date.parse(iso);
    if (!Number.isFinite(ms) || ms < 60_000) {
        return null;
    }
    return `${Math.floor(ms / 60_000)} min`;
}

function workerLine(view: SessionView): string | null {
    const names = Object.entries(view.summary.session.agents ?? {})
        .filter(([name, spec]) => name !== "lead" && spec.process === "running")
        .map(([name]) => name);
    if (names.length === 0) {
        return null;
    }
    const shown = names.slice(0, 2).map((name) => {
        const on = view.activity?.[name]?.summary ?? "the work";
        return `${name} on ${on}`;
    });
    // One worker reads as a sentence about it; a count of one would read `1 agents`.
    if (names.length === 1) {
        return shown[0] ?? null;
    }
    const extra = names.length > 2 ? "…" : "";
    return `${names.length} agents working: ${shown.join(", ")}${extra}`;
}

function branchOf(view: SessionView): string | null {
    const current = (view.changes ?? []).find((change) => change.current);
    const branch = current?.branch ?? view.summary.session.branch;
    return branch.length > 0 ? branch : null;
}

/** Line 3's cost: the pause sentence, the 80% ` / $limit`, or the plain cost. */
function costLine(view: SessionView): { cost: string | null; costWarn: boolean } {
    const paused = view.summary.session.paused;
    if (spendPaused(view.summary.session) && paused !== undefined) {
        return { cost: pausedCost(paused.cost_usd, paused.limit_usd), costWarn: true };
    }
    const usd = view.cost?.usd;
    if (usd === undefined) {
        return { cost: null, costWarn: false };
    }
    const limit = view.spend_limit_usd;
    if (atSpendWarn(usd, limit)) {
        return { cost: `${formatUsd(usd)} / ${formatUsd(limit ?? 0)}`, costWarn: false };
    }
    return { cost: formatUsd(usd), costWarn: false };
}

/** The facts of one session that a list's line is made of. */
export function cardFace(view: SessionView, now: Date): CardFace {
    return {
        title: view.summary.session.title,
        working: agentWorking(view),
        prs: cardPrBits(view.changes ?? []),
        branch: branchOf(view),
        activity: cardActivityLine(view, now),
        ...costLine(view),
    };
}

function haystack(item: ListedSession): string {
    const { view } = item;
    const session = view.summary.session;
    const parts = [item.dir, session.title, session.branch];
    for (const key of Object.keys(session.repos ?? {})) {
        parts.push(key);
    }
    for (const change of view.changes ?? []) {
        parts.push(change.branch);
        for (const pr of change.prs) {
            parts.push(pr.repo, String(pr.number), `${pr.repo}#${pr.number}`);
        }
    }
    parts.push(...pluginSearchTerms(view));
    return parts.join("\n").toLowerCase();
}

/** True when `query` is empty or hits the title, a branch, a repo name or a PR number. */
export function matchesQuery(item: ListedSession, query: string): boolean {
    const needle = query.trim().toLowerCase();
    return needle.length === 0 || haystack(item).includes(needle);
}

function passesFilter(item: ListedSession, filter: CardFilter): boolean {
    if (filter === "archived") {
        return item.archived;
    }
    if (item.archived) {
        return false;
    }
    if (filter === "up") {
        return item.view.stack.state === "up";
    }
    if (filter === "needs") {
        return needsOperator(item.view);
    }
    return true;
}

/** The stamp of the last work: his last word to the session, else its creation. */
export function workedAt(view: SessionView): string {
    return view.summary.session.last_interaction ?? view.summary.session.created;
}

function compareWorked(a: ListedSession, b: ListedSession): number {
    return workedAt(b.view).localeCompare(workedAt(a.view));
}

/**
 * The list after the filter, the query and the sort: one list, which `groupSessions`
 * (`session-groups.ts`) then draws by project. Archived rows stay out
 * of Active. `changed` is read by the sort `changed` only: the sessions the operator
 * changed something in, the most recent change first, then the ones he never changed by
 * their last work. The sort `needs` puts the sessions that need him first, each part by
 * the last work.
 */
export function visibleSessions(
    items: readonly ListedSession[],
    filter: CardFilter,
    query: string,
    sort: CardSort,
    changed: Changed = {},
): ListedSession[] {
    const shown = items.filter((item) => passesFilter(item, filter) && matchesQuery(item, query));
    const copy = [...shown];
    if (sort === "changed") {
        copy.sort((a, b) => compareChanged(changed, a.dir, b.dir) || compareWorked(a, b));
        return copy;
    }
    if (sort === "name") {
        copy.sort((a, b) => a.view.summary.session.title.localeCompare(
            b.view.summary.session.title,
        ));
        return copy;
    }
    if (sort === "cost") {
        copy.sort((a, b) => (b.view.cost?.usd ?? 0) - (a.view.cost?.usd ?? 0));
        return copy;
    }
    if (sort === "needs") {
        copy.sort((a, b) => (
            Number(needsOperator(b.view)) - Number(needsOperator(a.view)) || compareWorked(a, b)
        ));
        return copy;
    }
    copy.sort(compareWorked);
    return copy;
}

function known<T extends string>(value: unknown, names: readonly T[]): T | null {
    return names.find((name) => name === value) ?? null;
}

/**
 * The list's stored choice. A missing or broken record, or a field the list does not
 * offer, is the fresh choice. A record from before the groups says nothing of them and
 * reads as grouped. A stored sort `opened` is the sort `changed`.
 */
export function loadCards(storage: SidebarStorage | undefined): CardsChoice {
    let parsed: unknown;
    try {
        const raw = storage?.getItem(CARDS_KEY);
        parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw);
    } catch {
        parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return DEFAULT_CARDS;
    }
    const record = parsed as { filter?: unknown; sort?: unknown; grouped?: unknown };
    const sort = record.sort === SORT_BEFORE_CHANGED ? "changed" : record.sort;
    return {
        filter: known(record.filter, CARD_FILTERS) ?? DEFAULT_CARDS.filter,
        sort: known(sort, CARD_SORTS) ?? DEFAULT_CARDS.sort,
        grouped: record.grouped !== false,
    };
}

export function saveCards(storage: SidebarStorage | undefined, choice: CardsChoice): void {
    try {
        storage?.setItem(CARDS_KEY, JSON.stringify(choice));
    } catch {
        // A full quota keeps the choice for this page only.
    }
}

/** Past 85 % of memory used, the machine line takes the warn tone. */
export function memoryPastWarn(used: number, total: number): boolean {
    return total > 0 && used / total > 0.85;
}

/** The first line of a paste, for the optimistic card. The daemon sets the real title. */
export function pendingTitle(text: string): string {
    const line = text.split("\n").find((entry) => entry.trim().length > 0)?.trim() ?? "";
    return line.length > 0 ? line.slice(0, 80) : "New session";
}

/** The daemon's sentence out of a failed POST, else the thrown text. */
export function daemonSentence(failure: unknown): string {
    const text = failure instanceof Error ? failure.message : String(failure);
    const start = text.indexOf("{");
    if (start < 0) {
        return text;
    }
    try {
        const body = JSON.parse(text.slice(start)) as { error?: unknown };
        if (typeof body.error === "string" && body.error.length > 0) {
            return body.error;
        }
    } catch {
        return text;
    }
    return text;
}
