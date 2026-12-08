// Assembles the `SessionView` the API returns and `session.updated` carries: the session file
// (store), the derived stage and PR facts (tracker), and the stack as the spec describes it
// plus the daemon's last docker observation. Pure apart from reading the session's spec copy,
// so a test builds a view from a summary and an observation.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
    AgentSeamView,
    ApprovalView,
    BoardView,
    AgentActivity,
    GoldfishView,
    PluginJson,
    ServiceLoginView,
    ServiceStatus,
    WaitingOnOperator,
    ServiceView,
    SessionCost,
    SessionSummary,
    SessionUsage,
    SessionView,
    StackSpec,
    StackView,
} from "@spinner/protocol";
import { session_hosts, setup_or_done, shown_address } from "@spinner/protocol";
import { site_token } from "../files/site-key.js";
import type { SpinnerHome } from "../home.js";
import { session_library_view } from "../library/project-library.js";
import { derive_stage } from "../pipeline/derive-stage.js";
import { config_for } from "../pipeline/poller.js";
import { facts_from_session, session_prs } from "../pipeline/tracker.js";
import { changes_view } from "../pipeline/changes.js";
import { login_views, session_logins } from "../preview-login/live.js";
import { hostname } from "../stack/compose.js";
import { SESSION_SPEC, read_session_spec } from "../stack/runner.js";

/** What the stack observer saw last for one session. */
export interface StackObservation {
    /** ISO 8601 time of the observation. */
    observed: string;
    /** Service name to status, for every service of the spec. */
    statuses: Record<string, ServiceStatus>;
}

export interface ViewContext {
    home: SpinnerHome;
    /** Directory `find_spec` searches when a session names no project. */
    cwd: string;
    /** The last observation per session directory, or none before the first round. */
    observation: (dir: string) => StackObservation | null;
    /** The last usage sample per session directory; none when the stack is down or unsampled. */
    usage?: (dir: string) => SessionUsage | null;
    /** Agents whose pi process the daemon hosts, per session directory. */
    agents_running: (dir: string) => string[];
    /** The session's spend from the cost ledger (s013); absent when not given. */
    cost?: (dir: string) => SessionCost;
    /** The spending limit in force, or null when the session has none. */
    spend_limit?: (summary: SessionSummary) => number | null;
    /** The lead's subagents (`agents/subagents.ts`); the view lists none when not given. */
    subagents?: (summary: SessionSummary) => GoldfishView[];
    now: () => Date;
    log: (line: string) => void;
    /** `SessionView.plugins` (`plugins/host.ts` `session_slices`); none when not given. */
    plugins?: (summary: SessionSummary) => Record<string, PluginJson> | undefined;
    /** `SessionView.agent_seam` (`plugins/host.ts` `agent_seam`); none when not given. */
    agent_seam?: (summary: SessionSummary) => AgentSeamView | undefined;
    /** The approvals that wait and that an agent of the session asked for. */
    approvals?: (dir: string) => ApprovalView[];
    /** In-turn activity, plus a pending wake on an idle agent. */
    activity?: (dir: string) => Record<string, AgentActivity>;
    waiting_on_operator?: (dir: string) => WaitingOnOperator | null;
    /** Set by the daemon. The view then carries `files_site_token`. */
    site_key?: Buffer;
}

const PROXY_PORT_DEFAULT = 80;

export function build_session_view(ctx: ViewContext, summary: SessionSummary): SessionView {
    assert.ok(summary.dir.length > 0);
    const spec = session_spec_or_null(summary);
    const cost = ctx.cost?.(summary.dir);
    const plugins = ctx.plugins?.(summary);
    const agent_seam = ctx.agent_seam?.(summary);
    const approvals = ctx.approvals?.(summary.dir) ?? [];
    const library = session_library_view(ctx.home, ctx.cwd, summary, spec);
    return {
        summary,
        board: build_board(ctx, summary),
        stack: build_stack(
            summary,
            spec,
            ctx.observation(summary.dir),
            ctx.usage?.(summary.dir) ?? null,
            // The one fact of a service that is the project's as it is now, not the session's.
            spec === null
                ? {}
                : login_views(ctx.home, session_logins(ctx.home, ctx.cwd, summary, spec)),
        ),
        agents_running: ctx.agents_running(summary.dir),
        ...(cost === undefined ? {} : { cost }),
        ...(ctx.spend_limit === undefined ? {} : { spend_limit_usd: ctx.spend_limit(summary) }),
        subagents: ctx.subagents?.(summary) ?? [],
        ...(ctx.activity === undefined ? {} : { activity: ctx.activity(summary.dir) }),
        ...(ctx.waiting_on_operator === undefined
            ? {}
            : { waiting_on_operator: ctx.waiting_on_operator(summary.dir) }),
        // A hand-written file may lack `repos`; it then has no change to show.
        changes: summary.session.repos === undefined ? [] : changes_view(summary.session),
        ...(summary.session.groups === undefined ? {} : { groups: summary.session.groups }),
        setup: setup_or_done(summary.session.setup, summary.session.created),
        ...(plugins === undefined ? {} : { plugins }),
        ...(agent_seam === undefined ? {} : { agent_seam }),
        ...(approvals.length === 0 ? {} : { approvals }),
        ...(ctx.site_key === undefined
            ? {}
            : { files_site_token: site_token(ctx.site_key, summary.dir) }),
        ...(library === null ? {} : { library }),
    };
}

/** The session's spec copy, or null when the session has no stack (adopted, or no project). */
export function session_spec_or_null(summary: SessionSummary): StackSpec | null {
    if (!existsSync(join(summary.path, SESSION_SPEC))) {
        return null;
    }
    return read_session_spec(summary).spec;
}

// A hand-written `session.yaml` may lack `repos` or `stack`; the store's shape check lets it
// through, so the view treats an absent block as empty rather than failing the whole event.
function build_board(ctx: ViewContext, summary: SessionSummary): BoardView | null {
    if (summary.session.repos === undefined) {
        return null;
    }
    const prs = session_prs(summary.session);
    if (prs.length === 0) {
        return null;
    }
    const config = config_for(summary.session, ctx.home, ctx.cwd, ctx.log);
    const result = derive_stage(facts_from_session(summary.session, config, ctx.now()));
    return { ...result, prs };
}

/** Pure: the stack view from the session file, its spec and the last observation. */
export function build_stack(
    summary: SessionSummary,
    spec: StackSpec | null,
    observation: StackObservation | null,
    usage: SessionUsage | null = null,
    logins: Record<string, ServiceLoginView> = {},
): StackView {
    const stack: SessionSummary["session"]["stack"] = summary.session.stack ?? { state: "none" };
    if (spec === null) {
        return {
            state: stack.state,
            project: null,
            database: null,
            services: [],
            observed: null,
            last_job: stack.last_job ?? null,
            usage: null,
        };
    }
    const http_port = spec.proxy?.http_port ?? PROXY_PORT_DEFAULT;
    const services: ServiceView[] = [];
    const parts = session_hosts(summary.session, spec);
    for (const [name, service] of Object.entries(spec.services)) {
        const host = stack.hosts?.[name] ?? null;
        const label = service.host;
        const other_hosts = host === null || label === undefined
            ? []
            : parts.map((part) => hostname(label, part)).filter((other) => other !== host);
        const process = stack.processes?.[name] ?? null;
        const login = logins[name];
        services.push({
            name,
            where: service.runtime === "host" ? "host" : "container",
            status: service_status(stack.state, observation?.statuses[name]),
            host,
            other_hosts,
            url: host === null ? null : service_url(host, http_port),
            process,
            preview: service.preview ?? "frame",
            ...(login === undefined ? {} : { login }),
            usage: usage?.services[name] ?? null,
        });
    }
    return {
        state: stack.state,
        project: stack.project ?? null,
        database: stack.db ?? null,
        services,
        shown_address: shown_address(summary.session, spec),
        observed: observation?.observed ?? null,
        last_job: stack.last_job ?? null,
        usage: usage?.stack ?? null,
    };
}

/**
 * The observation wins while the stack is up or starting; otherwise every service is
 * stopped, since `down` and `close` have run and the containers are gone or paused.
 */
function service_status(
    state: SessionSummary["session"]["stack"]["state"],
    observed: ServiceStatus | undefined,
): ServiceStatus {
    if (state === "up" || state === "starting" || state === "failed") {
        return observed ?? "unknown";
    }
    return "stopped";
}

export function service_url(host: string, http_port: number): string {
    return http_port === 80 ? `http://${host}` : `http://${host}:${http_port}`;
}
