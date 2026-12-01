// Polls GitHub for every change with an open PR, writes the new facts and the derived stage
// to `session.yaml`, and notifies on transitions. One `gh` call per open PR per round, every
// `github.poll_seconds` (60 by default). A round that changes nothing writes nothing and
// notifies nobody. A session's changes are polled one by one, each focused
// (docs/designs/talk-change-ship.md, 2.2 and 2.6), so the facts of a change that is not
// checked out are as fresh as the current one's.
import assert from "node:assert/strict";
import type {
    AutopilotState,
    PipelineConfig,
    PrFacts,
    PrThreadsView,
    Session,
    SessionSummary,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import {
    focus_summary,
    list_sessions,
    read_session,
    write_session,
} from "../store/session-store.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SESSION_SPEC } from "../stack/runner.js";
import { load_spec } from "../stack/spec.js";
import { load_pipeline_config, pipeline_config_from_spec } from "./config.js";
import {
    fetch_owner_login,
    fetch_pr_response,
    parse_pr_url,
    pr_facts_from_response,
    type GhRunner,
} from "./github.js";
import type { Notifier } from "./notify.js";
import { poll_slack_activity } from "./post.js";
import type { SlackClient } from "./slack.js";
import {
    read_pr_threads,
    threads_from_response,
    with_flagged,
    write_pr_threads,
} from "./threads.js";
import { derive_stage } from "./derive-stage.js";
import {
    apply_pr_facts,
    facts_from_session,
    refresh_session,
    session_prs,
    type Transition,
} from "./tracker.js";
import { autopilot_step, autopilot_text, baseline_autopilot } from "./autopilot.js";
import { hold_of_current } from "./groups.js";
import { linear_enabled, read_settings } from "../settings.js";
import { may_link, sync_linear, sync_linked, type LinearApi } from "./linear.js";
import { current_change, has_change, open_change_ids } from "./changes.js";
import {
    new_found_state,
    track_found_prs,
    type FoundDeps,
    type FoundState,
} from "./found-prs.js";

export interface PollOptions {
    gh: GhRunner;
    notify: Notifier;
    /** Directory `find_spec` searches for a `spinner.yaml` when a session names no project. */
    cwd: string;
    now?: () => Date;
    log?: (line: string) => void;
    /** Reads replies under a session's Slack post. No Slack poll when absent. */
    slack?: (summary: SessionSummary) => SlackClient;
    /**
     * The autopilot (docs/designs/talk-change-ship.md, 1.5). `enabled` is read each round
     * (`settings.agents.github: full`); `tell` sends the text to the session's lead and
     * answers false when it could not (no lead, pi did not start), so the facts are told at
     * the next round. No autopilot when absent.
     */
    autopilot?: {
        enabled: () => boolean;
        tell: (dir: string, text: string) => Promise<boolean>;
    };
    /**
     * What the look for pull requests opened outside a change remembers between rounds
     * (found-prs.ts). Absent: every round asks about every repository, which suits a test.
     */
    found?: FoundState;
    /**
     * Linear (`linear.ts`). After the round read GitHub, each session whose project names a
     * Linear team gets its tickets made and moved. No ticket is written when absent.
     */
    linear?: LinearApi;
}

export interface PollReport {
    /** Sessions that had at least one open PR to poll. */
    polled: string[];
    transitions: { dir: string; transition: Transition }[];
    errors: { dir: string; error: string }[];
}

/** Upper bound on PR fetches per round, so a runaway home cannot hammer the API. */
const FETCHES_PER_ROUND_MAX = 200;

/** One round over every session. Never throws: a failing session is reported and skipped. */
export async function poll_once(home: SpinnerHome, options: PollOptions): Promise<PollReport> {
    const now = options.now ?? (() => new Date());
    const log = options.log ?? (() => {});
    const report: PollReport = { polled: [], transitions: [], errors: [] };
    const listed = list_sessions(home);
    for (const failure of listed.errors) {
        report.errors.push(failure);
    }
    let owner_login: string | null = null;
    const login = async (config: PipelineConfig): Promise<string> => {
        owner_login ??= config.github.owner_login ?? (await fetch_owner_login(options.gh));
        return owner_login;
    };
    let fetches = 0;
    const sessions = await with_found(home, listed.sessions, {
        gh: options.gh,
        config: (summary) => config_for_session(summary, home, options.cwd, log),
        owner_login: login,
        now: now(),
        log,
        state: options.found ?? new_found_state(),
    });
    for (const entry of sessions) {
        const ids = open_change_ids(entry.session);
        if (ids.length === 0) {
            continue;
        }
        try {
            const config = config_for_session(entry, home, options.cwd, log);
            const owner = await login(config);
            const pending: AutopilotPending[] = [];
            for (const id of ids) {
                // Read again per change: the poll of the change before wrote the file, and
                // the lead may have started or switched a change since the list.
                const read = read_session(home, entry.dir);
                if (!read.ok || !has_change(read.summary.session, id)) {
                    continue;
                }
                const checked_out = current_change(read.summary.session).id === id;
                const focused = focus_summary(read.summary, id);
                const open = session_prs(focused.session).filter((pr) => is_open(pr.state));
                fetches += open.length;
                assert.ok(fetches <= FETCHES_PER_ROUND_MAX, `over ${FETCHES_PER_ROUND_MAX} PRs`);
                const facts = { config, owner_login: owner, checked_out };
                const result = await poll_session(focused, open, facts, options, now());
                if (result.transition !== null) {
                    report.transitions.push({ dir: entry.dir, transition: result.transition });
                }
                if (result.autopilot !== null) {
                    pending.push(result.autopilot);
                }
            }
            await tell_autopilot(home, entry.dir, pending, options);
            report.polled.push(entry.dir);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            report.errors.push({ dir: entry.dir, error: message });
            log(`poll ${entry.dir}: ${message}`);
        }
    }
    // Off means no read and no write. Stored tickets stay in session.yaml.
    if (options.linear !== undefined && linear_polling(home, log)) {
        await sync_tickets(home, listed.sessions, options, options.linear, log);
    }
    return report;
}

/**
 * True unless Settings turned Linear off. A file that does not load is treated as on: a
 * broken settings file must not silently stop ticket sync.
 */
function linear_polling(home: SpinnerHome, log: (line: string) => void): boolean {
    try {
        return linear_enabled(read_settings(home).settings);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(`linear: settings did not load (${message}); sync stays on`);
        return true;
    }
}

/**
 * The Linear half of a round, after GitHub was read. A session is looked at when it already
 * has tickets or one of its pull requests is open; its project must name a Linear team. A
 * failure is logged and the next session goes on: Linear never stops a poll.
 */
async function sync_tickets(
    home: SpinnerHome,
    sessions: readonly SessionSummary[],
    options: PollOptions,
    api: LinearApi,
    log: (line: string) => void,
): Promise<void> {
    for (const entry of sessions) {
        try {
            const read = read_session(home, entry.dir);
            if (!read.ok) {
                continue;
            }
            const session = read.summary.session;
            const open = open_change_ids(session).length > 0;
            // A title like `(GKA-2688)` has no pull request yet. It is still searched.
            if (session.linear === undefined && !open && !may_link(session)) {
                continue;
            }
            const linear = config_for_session(read.summary, home, options.cwd, log).linear;
            const deps = { home, api, log };
            if (linear !== undefined) {
                await sync_linear(deps, entry.dir, linear);
            }
            // After the pull-request tickets. A linked ticket is read here and never written.
            if (linear !== undefined || (session.linear?.linked?.length ?? 0) > 0) {
                await sync_linked(deps, entry.dir, linear?.team ?? null);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log(`linear ${entry.dir}: ${message}`);
        }
    }
}

/**
 * The sessions after the round's look for pull requests that an agent opened outside a
 * change (found-prs.ts): read again when the look recorded one. A failure is logged and the
 * sessions are polled as they were: the look must never stop the poll of the pull requests
 * the sessions already track.
 */
async function with_found(
    home: SpinnerHome,
    sessions: SessionSummary[],
    deps: FoundDeps,
): Promise<SessionSummary[]> {
    try {
        const recorded = await track_found_prs(home, sessions, deps);
        return recorded.length === 0 ? sessions : list_sessions(home).sessions;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // One line: a failed `gh` prints its command and the cause on separate lines.
        deps.log(`find pull requests: ${message.trim().replace(/\s*\n\s*/g, " | ")}`);
        return sessions;
    }
}

/**
 * The session's pipeline configuration: the spec copy under `stack/spinner.yaml` when the
 * session has one (so `write_repos` and the rest hold wherever the daemon runs), else the
 * project's spec by name, else the defaults.
 */
export function config_for_session(
    summary: SessionSummary,
    home: SpinnerHome,
    cwd: string,
    log: (line: string) => void,
): PipelineConfig {
    const copy = join(summary.path, SESSION_SPEC);
    if (existsSync(copy)) {
        return pipeline_config_from_spec(load_spec(copy).spec);
    }
    return config_for(summary.session, home, cwd, log);
}

/** The project's pipeline configuration, or the defaults when no spec can be found. */
export function config_for(
    session: Session,
    home: SpinnerHome,
    cwd: string,
    log: (line: string) => void,
): PipelineConfig {
    const loaded = load_pipeline_config(session.project, home, cwd);
    if (loaded.path === null) {
        log(`${session.id}: no spinner.yaml for project "${session.project ?? ""}"; defaults`);
    }
    return loaded.config;
}

interface PollFacts {
    config: PipelineConfig;
    owner_login: string;
    /** True when the polled change is the one checked out in the worktrees. */
    checked_out: boolean;
}

/** What the autopilot has to tell the lead about one change, once the session is polled. */
interface AutopilotPending {
    change_id: string;
    body: string;
    /** The state to store for the change once the lead is told. */
    state: AutopilotState;
}

interface PollOutcome {
    transition: Transition | null;
    autopilot: AutopilotPending | null;
}

/** Polls the open PRs of one change. `entry` is focused on it; the write stores that change. */
async function poll_session(
    entry: SessionSummary,
    open: PrFacts[],
    poll: PollFacts,
    options: PollOptions,
    now: Date,
): Promise<PollOutcome> {
    const { config, owner_login } = poll;
    let session = entry.session;
    const views: PrThreadsView[] = [];
    for (const pr of open) {
        const ref = parse_pr_url(pr.url);
        assert.ok(ref !== null, `${entry.dir}: repo ${pr.repo} has a PR without a GitHub URL`);
        const response = await fetch_pr_response(options.gh, ref);
        const context = { config: config.github, owner_login };
        const facts = pr_facts_from_response(response, context);
        // The same response renders `threads/`, so the lead's file is as fresh as the board
        // and no second call is made. Flags survive the render.
        const previous = read_pr_threads(entry, pr.repo, pr.number);
        const view = threads_from_response(pr.repo, response, context, previous);
        write_pr_threads(entry, view, previous);
        views.push(view);
        session = apply_pr_facts(session, pr.repo, with_flagged(facts, view.flagged));
    }
    const refreshed = refresh_session(entry.session, session, config, now);
    const autopilot = await run_autopilot(
        entry,
        refreshed.session,
        views,
        poll.checked_out,
        options,
    );
    const changed = JSON.stringify(refreshed.session) !== JSON.stringify(entry.session);
    if (changed) {
        write_session({ ...entry, session: refreshed.session });
    }
    if (options.slack !== undefined && session.pipeline?.slack_post) {
        const current = { ...entry, session: refreshed.session };
        await poll_slack_activity(current, options.slack(current), config, now);
    }
    if (refreshed.transition !== null) {
        const message = transition_message(refreshed.session, refreshed.transition);
        await options.notify(entry.session.title, message, entry.dir);
    }
    return { transition: refreshed.transition, autopilot };
}

/**
 * What is new on the change's pull requests for the lead, and the state to store once it
 * is told. A session seen without a state gets the baseline and no message; a round with
 * nothing new stores its state at once (a green head resets the red count). Both are
 * recorded in `session` (mutated: the caller writes it).
 */
async function run_autopilot(
    entry: SessionSummary,
    session: Session,
    views: readonly PrThreadsView[],
    checked_out: boolean,
    options: PollOptions,
): Promise<AutopilotPending | null> {
    const autopilot = options.autopilot;
    if (autopilot === undefined || !autopilot.enabled()) {
        return null;
    }
    // A group on hold is work nobody wants done now: the lead hears nothing about its pull
    // requests. The autopilot's state stays as it was, so what arrived during the hold is
    // told when the hold ends.
    if (hold_of_current(session) !== null) {
        return null;
    }
    const pipeline = session.pipeline ?? { slack_post: null };
    session.pipeline = pipeline;
    if (pipeline.autopilot === undefined) {
        pipeline.autopilot = baseline_autopilot(session, views);
        return null;
    }
    const step = autopilot_step(session, views, pipeline.autopilot);
    for (const line of step.stopped) {
        (options.log ?? (() => {}))(`autopilot ${entry.dir}: stopped: ${line}`);
        await options.notify(
            session.title,
            `${session.id} autopilot stopped: ${line}`,
            entry.dir,
        );
    }
    if (step.message === null) {
        pipeline.autopilot = step.state;
        return null;
    }
    const body = with_change_note(session, checked_out, step.message);
    return { change_id: current_change(session).id, body, state: step.state };
}

/**
 * Tells the lead once per session per round, with the bodies of every change that has news
 * (one interrupt, not one per change). Delivered: each change's state is stored, so the
 * next round tells only what is newer. Not delivered: nothing is stored, so the next round
 * tells the same facts.
 */
async function tell_autopilot(
    home: SpinnerHome,
    dir: string,
    pending: readonly AutopilotPending[],
    options: PollOptions,
): Promise<void> {
    if (pending.length === 0) {
        return;
    }
    // A paused session must not be woken. The facts stay untold, so the next round, after
    // the operator lifts the pause, tells them.
    const current = read_session(home, dir);
    if (current.ok && current.summary.session.paused?.reason === "spend") {
        return;
    }
    assert.ok(options.autopilot !== undefined, "pending autopilot bodies without an autopilot");
    const text = autopilot_text(pending.map((item) => item.body));
    const delivered = await options.autopilot.tell(dir, text);
    if (!delivered) {
        return;
    }
    for (const { change_id, state } of pending) {
        // Read again per change: the poll of the changes after this one wrote the file.
        const read = read_session(home, dir);
        if (!read.ok || !has_change(read.summary.session, change_id)) {
            continue;
        }
        const focused = focus_summary(read.summary, change_id);
        const pipeline = focused.session.pipeline ?? { slack_post: null };
        focused.session.pipeline = { ...pipeline, autopilot: state };
        write_session(focused);
    }
}

/**
 * The autopilot's message with the change it is about. For a change that is not checked
 * out, the lead is told how to get to it: its worktrees are on another branch.
 */
export function with_change_note(session: Session, checked_out: boolean, message: string): string {
    const change = current_change(session);
    if (checked_out) {
        return message;
    }
    return (
        `${message}\n\nThese pull requests belong to change ${change.id} "${change.title}" ` +
        `(branch ${session.branch}), which is not checked out. Commit your work in progress, ` +
        `run \`change switch ${change.id}\`, handle the above, wait until the fix is pushed, ` +
        "then switch back to the change you were on."
    );
}

/** `session` is focused on the change of the transition; a second change adds its title. */
export function transition_message(session: Session, transition: Transition): string {
    const several = (session.changes ?? []).length > 0;
    const change = several ? ` · ${current_change(session).title}` : "";
    const head = `${session.id} ${session.slug}${change}: ${transition.from} → ${transition.to}`;
    const parts = [head, ...transition.queue_changes];
    if (session.needs_human !== null) {
        parts.push(`needs you: ${session.needs_human}`);
    }
    return parts.join(" · ");
}

export interface Poller {
    stop(): void;
    /** One round now, after the running one when there is one; for `POST /poll`. */
    round(): Promise<PollReport>;
}

/**
 * Runs `poll_once` now and then every `interval_ms` until stopped. Rounds never overlap: a
 * slow round delays the next one instead of stacking. This loop is intentionally unbounded;
 * `stop()` is the only exit.
 */
export function start_poller(
    home: SpinnerHome,
    options: PollOptions,
    interval_ms: number,
    on_round: (report: PollReport) => void,
): Poller {
    assert.ok(interval_ms >= 1000, "poll interval must be at least one second");
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;
    // Rounds chain on one promise, so a round asked for from outside (`round()`) waits for
    // the loop's own and the loop's next waits for it.
    let chain: Promise<unknown> = Promise.resolve();
    const run = (): Promise<PollReport> => {
        const next = chain.then(() => poll_once(home, options));
        chain = next.catch(() => undefined);
        return next;
    };
    const round = async (): Promise<void> => {
        const report = await run();
        if (stopped) {
            return;
        }
        on_round(report);
        timer = setTimeout(() => void round(), interval_ms);
    };
    void round();
    return {
        round: run,
        stop: () => {
            stopped = true;
            if (timer !== null) {
                clearTimeout(timer);
            }
        },
    };
}

function is_open(state: PrFacts["state"]): boolean {
    return state === "open" || state === "draft";
}

/**
 * A session from before 2026-11-23 can carry a `needs_human` that the removed design tracker
 * wrote (`review the design`, `answer Spinner: …`). No pipeline writer runs for a session
 * without a pull request, so nothing else would clear it: each such session's stage and
 * `needs_human` are derived once at start from the facts the pipeline has.
 */
export function rederive_design_sessions(
    home: SpinnerHome,
    cwd: string,
    log: (line: string) => void,
): void {
    for (const summary of list_sessions(home).sessions) {
        const session = summary.session;
        if (session.design === undefined) {
            continue;
        }
        const config = config_for(session, home, cwd, log);
        const result = derive_stage(facts_from_session(session, config, new Date()));
        if (result.stage !== session.stage || result.needs_human !== session.needs_human) {
            session.stage = result.stage;
            session.needs_human = result.needs_human;
            write_session(summary);
            log(`${summary.dir}: stage and needs_human derived again without the design track`);
        }
    }
}
