// Types for `session.yaml`, the machine state of one session. The daemon is the only writer;
// the CLI writes the initial file at `spinner new`. The shape follows
// docs/SESSION_PROTOCOL.md, section "session.yaml". The JSON schema in `schema/session.json`
// is generated from this file; run `pnpm --filter @spinner/protocol schema` after an edit.

import type { CommentWaiting } from "./comments.js";

/** The schema version this package understands. The daemon migrates older files forward. */
export const SESSION_VERSION = 1 as const;

/** Pipeline stages, in order. The daemon derives the stage; nobody sets it by hand. */
export const STAGES = [
    "planned",
    "building",
    "bot-review",
    "fixing",
    // Not derived since 2026-11-30 (the verify tick is gone); an old file may still say it.
    "verifying",
    "peer-review",
    "addressing",
    "approving",
    "queued",
    "merged",
    "closed",
] as const;

export type Stage = (typeof STAGES)[number];

export type PrState = "draft" | "open" | "merged" | "closed";
export type CheckState = "pending" | "green" | "red";
export type ApprovalCheckState = "pending" | "pass" | "fail";
export type ReviewDecision = "none" | "changes_requested" | "approved";
export type QueueState = "none" | "queued" | "popped" | "merging";
export type ApprovalRole = "peer" | "owner";

export interface PrApprovals {
    required: ApprovalRole[];
    /** Logins of peers who approved the current head. */
    peer: string[];
    /** Whether the owner (the person named in `github.owner_login`) approved the current head. */
    owner: boolean;
}

export interface PrThreads {
    bots_open: number;
    humans_open: number;
    resolved: number;
    /** Open threads the lead flagged for the operator. Absent in files written before s005. */
    flagged?: number;
}

export interface PullRequest {
    number: number;
    url: string;
    author: string;
    state: PrState;
    head: string;
    checks: CheckState;
    approval_check: ApprovalCheckState;
    approvals: PrApprovals;
    threads: PrThreads;
    review: ReviewDecision;
    /** Head SHA of the latest bot review, or null before the first one. */
    bot_reviewed_head: string | null;
    queue: QueueState;
    /** Why the merge queue removed the PR, from `RemovedFromMergeQueueEvent.reason`. */
    queue_reason?: string | null;
    /** ISO 8601 timestamp of the last activity on the PR. */
    last_activity: string;
    /** PR title, as `gh pr create` set it or GitHub reports it. Absent before s005. */
    title?: string;
    /** Names of the checks that are red, for the CI pill's tooltip (s015). Absent before s015. */
    checks_failing?: string[];
    /** Files and lines the pull request changes, from the poll. Absent before step 2. */
    diff?: PrDiff;
}

/** The size of a pull request, as GitHub counts it. */
export interface PrDiff {
    files: number;
    additions: number;
    deletions: number;
}

export interface SessionRepo {
    /** Path of the repo on this machine. May start with `~` or be relative to the session. */
    path: string;
    /** Worktree path relative to the session directory. Absent for the bootstrap session. */
    worktree?: string;
    /** True when the session's branch has commits ahead of `base` in this repo. */
    changed: boolean;
    /** The PR for this repo, or null when none has been opened. */
    pr?: PullRequest | null;
    /** The worktree against its remote branch (the daemon's sync round). Absent before one. */
    sync?: RepoSync;
}

/**
 * What the worktree holds that the remote branch lacks, and the reverse. The daemon pushes
 * `ahead` commits itself when `upstream` is true, so `ahead` stays 0 unless a push failed.
 */
export interface RepoSync {
    /** Tracked files with uncommitted changes. */
    dirty: number;
    /** Local commits the upstream lacks. */
    ahead: number;
    /** Upstream commits the worktree lacks. */
    behind: number;
    /** True when the branch tracks a remote branch; false before the first push. */
    upstream: boolean;
    /** Commits on the branch that the repo's base lacks. Absent before step 2. */
    commits?: number;
    /** ISO 8601 time of the daemon's last push of this worktree. */
    pushed?: string;
    /** The first line of the last push failure; null when the last push succeeded. */
    error?: string | null;
    /** The repo's base branch name (`repos.<key>.base`, else `session.base`). */
    base?: string;
    /** Commits on `origin/<base>` that HEAD lacks. Absent until the base has been fetched. */
    base_behind?: number;
    /**
     * Files of the project library's folder that changed on `origin/<base>` since the merge
     * base with HEAD. 0 when the project has no library in this repo; absent until fetched.
     */
    library_behind?: number;
    /** ISO 8601 time `origin/<base>` was last fetched for this repo. */
    base_fetched?: string;
}

/**
 * Pipeline facts. Hand-written files may omit `reviewer`; the daemon treats an absent field
 * as empty and fills it in when it first writes the file.
 */
export interface Pipeline {
    /**
     * The record of the verify tick, removed on 2026-11-30. Old files carry these four;
     * nothing reads them.
     */
    verified_locally?: unknown;
    verified_heads?: unknown;
    verified_at?: unknown;
    verified_by?: unknown;
    slack_post: string | null;
    reviewer?: string | null;
    /** When `spinner post` sent the message. Absent until then. */
    posted_at?: string;
    /** Repo name to the head SHA the operator approved in the PR view. */
    approved_heads?: Record<string, string>;
    /** Replies and reactions under the Slack post, as the daemon last polled them. */
    slack_activity?: SlackActivity;
    /**
     * What the autopilot told the lead about this round's pull requests
     * (docs/designs/talk-change-ship.md, 1.5). Absent until `pr` opens a pull request or the
     * poller first sees one; what stands then is recorded as told, without a message.
     */
    autopilot?: AutopilotState;
}

/** The daemon's memory of the failed checks and review threads it sent to the lead. */
export interface AutopilotState {
    /**
     * Per repo key: the head whose red checks the lead was told about, and how many red
     * heads in a row it was told about. A green head removes the entry.
     */
    red: Record<string, { head: string; rounds: number }>;
    /** Ids of the review threads the lead was told about, oldest first, bounded. */
    threads: string[];
}

/** After this many red heads in a row on one pull request, the autopilot stops telling. */
export const AUTOPILOT_RED_MAX = 5;
/** The thread ids the autopilot remembers; past it the oldest go. */
export const AUTOPILOT_THREADS_MAX = 500;

/** What the daemon reads under the session's Slack post. Read-only; counts drive the board. */
export interface SlackActivity {
    replies: number;
    reactions: number;
    /** ISO 8601 time of the latest reply or reaction, or null when there is none. */
    last_activity: string | null;
    /** ISO 8601 time of the poll that produced these counts. */
    polled_at: string;
}

/** Stack state, as the daemon observes it. `none` means the session has no stack. */
export type StackStateName = "none" | "up" | "down" | "starting" | "failed";

export interface StackState {
    /** Docker compose project name, for example `spinner-s17`. */
    project?: string;
    state: StackStateName;
    /** ISO 8601 time `state` became `starting`, so the UI can say how long the start has run. */
    started?: string;
    /**
     * Service name to the hostname Spinner shows (`shown_address`), for example `admin` to
     * `admin.evals.atlas.localhost`, or to `admin.s17.localhost` for a session with no short
     * name yet. The service answers on the hostname with the id as well.
     */
    hosts?: Record<string, string>;
    /** Database name cloned from the seed template. */
    db?: string;
    /** Services with `runtime: host`, by name: the process Spinner started for them. */
    processes?: Record<string, HostProcess>;
    /** The last `up` or `down` job, so an agent can see why a stack failed. */
    last_job?: StackLastJob;
}

/** How the last stack job ended. Written by the daemon when the job finishes. */
export interface StackLastJob {
    action: "up" | "down";
    state: "ok" | "failed";
    /** The error message of a failed job, else null. */
    error: string | null;
    /** ISO 8601 time the job finished. */
    finished: string;
    /** The last `STACK_JOB_TAIL_LINES` lines of the job's log. */
    tail: string[];
}

export const STACK_JOB_TAIL_LINES = 40;

/** A `runtime: host` service's process, as `spinner up` started it. */
export interface HostProcess {
    pid: number;
    /**
     * The process start time as `ps` prints it. A pid is reused once its process exits; the
     * start time tells Spinner's process from a stranger that inherited the number.
     */
    started?: string;
    /** The port the service listens on; the proxy routes its hostname here. */
    port: number;
    /** Log file, relative to the session directory. */
    log: string;
}

export type AgentProcessState = "running" | "idle" | "exited";

/**
 * How an agent's pi runs. Every agent runs on `rpc` (`pi --mode rpc`) and the daemon writes
 * nothing else. `tty` and `pi` are values a file from an older daemon carries; the daemon
 * rewrites them to `rpc` when the agent next starts, on the same transcript.
 */
export type AgentHarnessName = "rpc" | "tty" | "pi";

/** pi's thinking levels (pi's `setThinkingLevel`, rpc `set_thinking_level`), lowest first. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export function is_thinking_level(value: unknown): value is ThinkingLevel {
    return THINKING_LEVELS.some((level) => level === value);
}

/**
 * `provider/id` split at the first slash (an id may hold more, as openrouter's do), or null
 * when either half is empty.
 */
export function split_model(model: string): { provider: string; id: string } | null {
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) {
        return null;
    }
    return { provider: model.slice(0, slash), id: model.slice(slash + 1) };
}

/** One agent of a session: how it runs and whether its process is alive. */
export interface AgentSpec {
    harness: AgentHarnessName;
    model: string;
    /**
     * pi's thinking level as pi last reported it, or as `POST …/thinking` set it. Absent until
     * the extension reports one, and for an rpc agent the operator never set.
     */
    thinking?: ThinkingLevel;
    process: AgentProcessState;
    pid?: number;
    /** The process start time as `ps -o lstart=` prints it, so a restart can tell a reused pid. */
    started?: string;
    /** Repo key of `repos` whose worktree is the agent's cwd; the session dir when absent. */
    repo?: string;
    /** Skill directories pi loads with `--skill`, beyond the session's `skills/` (s015). */
    skills?: string[];
    /**
     * How the process last ended (R9): the exit code (null for a signal), `operator` when
     * the stop route ended it, and the ISO time. The Agents view tells stopped, done and
     * failed apart by it. Absent while the process runs and before its first exit.
     */
    ended?: AgentEnded;
}

/** The last exit of an agent's process, as `AgentSpec.ended` records it. */
export interface AgentEnded {
    code: number | null;
    by?: "operator" | "daemon";
    at: string;
}

/** `running` while installs still go; `done` when none remain; `failed` after a bad step. */
export type SetupState = "running" | "done" | "failed";

/** One seed or install of one repo. `waiting` has not started; `skipped` follows a failure. */
export type SetupStepState = "waiting" | "running" | "done" | "failed" | "skipped";

/** `seed` is a file copy or a link; `install` is the repo's install command. */
export type SetupStepWhat = "seed" | "install";

/** One step of `session.setup`. `dir` is the worktree-relative directory an install runs in. */
export interface SetupStep {
    repo: string;
    what: SetupStepWhat;
    command?: string;
    /** Worktree-relative directory the command runs in. Absent means the worktree root. */
    dir?: string;
    state: SetupStepState;
    /** ISO 8601, set when the step starts. */
    started?: string;
    /** Whole seconds the step ran, set when it ends. */
    seconds?: number;
    error?: string;
}

/**
 * Installs that run beside the lead. Absent in a file from before 2026-12-01, which means
 * the setup is done. `steps` is bounded by `SETUP_STEPS_MAX`.
 */
export interface SessionSetup {
    state: SetupState;
    /** ISO 8601. */
    started: string;
    /** ISO 8601, set when `state` leaves `running`. */
    finished?: string;
    steps: SetupStep[];
}

/** Why a session's agents are not allowed to spend, and what was true at the pause. */
export interface SpendPause {
    reason: "spend";
    /** ISO 8601. */
    at: string;
    cost_usd: number;
    limit_usd: number;
    /** Agents whose turn was interrupted. Each hears the resume notice once. */
    interrupted?: string[];
    /** Agent messages kept in order until the operator lifts the pause. */
    held?: SpendHeld[];
}

/** One message that did not start a turn because the session was paused. */
export interface SpendHeld {
    agent: string;
    text: string;
}

/** The whole of `session.yaml`. */
export interface Session {
    version: typeof SESSION_VERSION;
    /**
     * What an old file said the session was: `plan` (the plans library, removed on
     * 2026-11-23) or `review` (review sessions, removed on 2026-11-30). The daemon reads a
     * `plan` as a session and leaves a `review` out of its list. Never written.
     */
    kind?: unknown;
    /** Short id, for example `s17`. */
    id: string;
    /** URL-safe slug; the directory is `<id>-<slug>`. */
    slug: string;
    title: string;
    /**
     * True after the operator renamed the session (dogfood #27): the lead's `session_title`
     * is refused until the operator unpins it. Absent means false.
     */
    title_pinned?: boolean;
    /**
     * The session's name in its addresses (`web.<short name>.<project>.localhost`): one
     * DNS label, given once at the first spin up from the title of that moment
     * (`short_name_from_title`), and changed by the operator only, while the stack is
     * down. Absent before the first spin up and in a file an older build wrote.
     */
    short_name?: string;
    /** Project name whose `spinner.yaml` configures the stack and the pipeline tracker. */
    project?: string;
    /** ISO 8601 date or timestamp. */
    created: string;
    /**
     * When the operator last spoke to an agent of this session (a prompt or steer from the
     * UI's box, a design answer), ISO 8601. The sidebar sorts by it
     * and shows "n min ago". Absent until the first.
     */
    last_interaction?: string;
    /**
     * The current change (docs/designs/talk-change-ship.md, 2.1): the one checked out in the
     * session's worktrees. `branch`, `repos[*].changed`, `repos[*].pr`, `pipeline`, `stage`
     * and `needs_human` below describe it. Absent in a file written before step 2: it reads
     * as `c1` with the session's title and creation time.
     */
    change?: ChangeHead;
    /** Every other change of the session, open or finished, oldest first. Absent means none. */
    changes?: ChangeRecord[];
    /** The groups the changes are in (`ChangeHead.group`), oldest first. Absent means none. */
    groups?: ChangeGroup[];
    stage: Stage;
    /** The single next action for the operator, or null. */
    needs_human: string | null;
    branch: string;
    base: string;
    /**
     * The round number and the earlier rounds that `spinner reset` recorded, removed on
     * 2026-11-30: one session holds many changes. Old files carry them; nothing reads them.
     */
    round?: unknown;
    rounds?: unknown;
    repos: Record<string, SessionRepo>;
    pipeline?: Pipeline;
    stack: StackState;
    agents: Record<string, AgentSpec>;
    /**
     * The record of the diff viewers, which were removed on 2026-11-30. Old files carry it;
     * nothing reads it.
     */
    diff?: unknown;
    /** The record of the review swarm, removed on 2026-11-30. Nothing reads it. */
    review?: unknown;
    /**
     * Dependency installs that run beside the lead. Absent before 2026-12-01: setup is done.
     */
    setup?: SessionSetup;
    /**
     * This session's spending limit in USD. A positive number wins over the settings
     * default. `none` means no limit for this session. Absent: the default applies, and
     * absent or 0 there means no limit.
     */
    spend_limit_usd?: number | "none";
    /** Set while the agents are paused at the spending limit. Absent means not paused. */
    paused?: SpendPause;
    /**
     * The limit value the 80% notice was already sent for. A different limit may notify
     * again. Absent until the first notice.
     */
    spend_warned_limit_usd?: number;
    /**
     * The state of the EGM lifecycle, removed on 2026-11-23. A file written before
     * that keeps the block; nothing reads it.
     */
    design?: unknown;
    /**
     * Counters of the EGM comparison (fixer rounds, operator steers), removed with the
     * lifecycle on 2026-11-23. A file written before that keeps the block; nothing reads it.
     */
    outcomes?: unknown;
    /**
     * Preview comments (s054) that wait on the operator, oldest first, so the stage
     * derivation can name them. The records are `artifacts/comments/<id>.json`. Absent while
     * none waits.
     */
    comments?: { waiting: CommentWaiting[] };
}

/** What names a change: the current one carries only this; a record adds its facts. */
export interface ChangeHead {
    /** `c1`, `c2`, …: unique in the session. */
    id: string;
    /** The title of the change and of its pull requests. */
    title: string;
    /** ISO 8601 time the change was started. */
    started: string;
    /**
     * The change this one was started on top of. Its pull request opens against that
     * change's branch while that pull request is open. Absent: started from the base.
     */
    on?: string;
    /** The id of the group the change belongs to (`session.groups`). Absent: in no group. */
    group?: string;
}

/**
 * Changes that belong together, under one headline: the pull requests of one piece of work
 * across repos and follow-ups. The lead names a group and says in one line what it is for;
 * the operator can rename it. Either can put it on hold.
 */
export interface ChangeGroup {
    /** `g1`, `g2`, …: unique in the session; a rename keeps it. */
    id: string;
    name: string;
    /** One line: what these pull requests are for. Empty until somebody says. */
    purpose: string;
    /** Set while the group is on hold; absent while work on it goes on. */
    hold?: ChangeHold;
}

/** Why work on a group is paused: not sure yet, other work first, waiting on something. */
export interface ChangeHold {
    /** `operator`, or the name of the agent that set it. */
    by: string;
    reason: string;
    /** ISO 8601. */
    at: string;
}

/** `session.groups` keeps at most this many; a group without a change is dropped. */
export const GROUPS_MAX = 100;
export const GROUP_NAME_CHARS_MAX = 60;
/** Upper bound on a group's purpose and on a hold's reason: one line each. */
export const GROUP_TEXT_CHARS_MAX = 240;

/** The facts of one repo in a change that is not checked out. */
export interface ChangeRepo {
    changed: boolean;
    pr?: PullRequest | null;
}

/**
 * A change of the session that is not the current one: its branch stays in the worktrees'
 * repositories, its pull requests are still polled. The fields mirror the session's
 * top-level change fields, so `focus_change` swaps one for the other.
 */
export interface ChangeRecord extends ChangeHead {
    branch: string;
    /** By repo key of the session's `repos`. */
    repos: Record<string, ChangeRepo>;
    pipeline?: Pipeline;
    stage: Stage;
    needs_human: string | null;
    /** ISO 8601 time every pull request of the change was merged or closed. Absent while open. */
    ended?: string;
}

/** `session.changes` keeps at most this many records; past it the oldest finished drops. */
export const CHANGES_MAX = 200;

/** What the daemon reports about a session: the parsed file plus where it lives. */
export interface SessionSummary {
    /** Directory name under `~/.spinner/sessions`, for example `s17-refund-flow`. */
    dir: string;
    /** Absolute path of the session directory. */
    path: string;
    session: Session;
    /**
     * Daemon-internal, never sent: the id of the change `session` is focused on (2.2). The
     * top-level change fields of `session` are then that change's, and `write_session` stores
     * only them, into wherever that change lives in the file at that moment.
     */
    focus?: string;
}
