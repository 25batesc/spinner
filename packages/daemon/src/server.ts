// The HTTP and WebSocket surface of spinnerd. Routes are the ones listed in
// `@spinner/protocol` `ROUTES`; the WebSocket at `EVENTS_PATH` forwards every bus event as one
// JSON message. Reads return `SessionView`s; writes start a job and answer 202. The server
// binds to loopback only. Every request and both sockets pass `gate_request` before a handler
// runs: Spinner's own page, a named dev origin, or a caller with no Origin that is not
// cross-site. Route handlers parse, look up and answer; the work is in `actions.ts`.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { WebSocketServer, type WebSocket } from "ws";
import { parse } from "yaml";
import {
    CORS_ALLOW_HEADERS,
    CORS_ALLOW_METHODS,
    extra_origins,
    gate_request,
    is_terminal_http,
    login_step,
    RefusalLog,
    terminal_socket_path,
} from "./gate.js";
import {
    bind_terminals,
    mount_terminal_routes,
    TerminalHost,
} from "./terminals/index.js";
import type {
    ProjectAccountsResponse,
    ProjectCheckResponse,
    ProjectCreateResponse,
    ProjectDetailResponse,
    ProjectExportResponse,
    ProjectInspectResponse,
    ProjectRenameBlockersResponse,
    ProjectRenameRefusal,
    GithubAccess,
    AgentCommandResponse,
    AgentEventsResponse,
    AgentTranscriptResponse,
    ArchiveListResponse,
    ArchiveSizeResponse,
    CostRow,
    CostsResponse,
    AgentNotRunningResponse,
    AgentResponse,
    BuildInfo,
    ErrorResponse,
    ExtractResponse,
    HealthResponse,
    IntegrationsResponse,
    Job,
    JobAction,
    JobResponse,
    JobsResponse,
    ModelsRefreshResponse,
    ModelsResponse,
    AgentActivity,
    NewSessionRequest,
    OkResponse,
    ProjectsResponse,
    SessionResponse,
    SessionsResponse,
    SessionSummary,
    SettingsResponse,
    SessionStackSpecResponse,
    StackLogsResponse,
    StackSpec,
    UsageResponse,
    SessionView,
    ThinkingLevel,
} from "@spinner/protocol";
import {
    DAEMON_HOST,
    DAEMON_PORT,
    EVENTS_CLIENT_DESKTOP,
    EVENTS_CLIENT_PARAM,
    EVENTS_PATH,
    LEAD_NAME,
    TRANSCRIPT_EVENTS_MAX,
    STACK_LOGS_LINES_DEFAULT,
    STACK_LOGS_LINES_MAX,
    USAGE_INTERVAL_MS,
    COSTS_REFOLD_INTERVAL_MS,
    SPEND_REFRESH_MS,
    UPLOAD_BYTES_MAX,
} from "@spinner/protocol";
import * as actions from "./actions.js";
import type { ActionContext } from "./actions.js";
import { Deliverer } from "./agents/delivery.js";
import { WakeChecker } from "./agents/wakes.js";
import { OperatorWait } from "./agents/waiting.js";
import {
    PiRpcHarness,
    refresh_pi_overlays,
    type AgentHandle,
    type SubagentDefaults,
} from "./agents/harness.js";
import { mount_comment_routes } from "./agents/routes-comments.js";
import { agent_history, agent_history_tail } from "./agents/history.js";
import { TranscriptLog } from "./agents/transcript-log.js";
import { AgentManager, FIRST_TURN } from "./agents/manager.js";
import { mount_agent_routes } from "./agents/routes.js";
import { ModelCatalog, fetch_models, update_pi_models } from "./agents/models.js";
import { PiRefusal, resolve_pi_binary } from "./agents/pi-rpc.js";
import { message_images, parse_upload, save_upload, UPLOAD_BODY_MAX } from "./agents/uploads.js";
import { EventBus } from "./event-bus.js";
import type { SpinnerHome } from "./home.js";
import { read_home_build } from "./home-build.js";
import { JobRunner, type JobWork } from "./jobs/jobs.js";
import { load_site_key } from "./files/site-key.js";
import { mount_file_routes, type FileHooks } from "./files/routes.js";
import type { CodeHooks } from "./code/editor.js";
import { mount_code_routes } from "./code/routes.js";
import { mount_library_routes } from "./library/routes.js";
import {
    GoldfishWatcher,
    mount_subagent_routes,
    subagent_views,
} from "./agents/subagents.js";
import { gh_runner, type GhRunner } from "./pipeline/github.js";
import { git_runner, type GithubWriter, type GitRunner } from "./pipeline/github-write.js";
import { watch_operator_notices } from "./pipeline/operator-notices.js";
import {
    bound_notifier,
    event_notifier,
    macos_notifier,
    type Notifier,
} from "./pipeline/notify.js";
import { new_found_state } from "./pipeline/found-prs.js";
import {
    poll_once,
    rederive_design_sessions,
    start_poller,
    type Poller,
    type PollOptions,
} from "./pipeline/poller.js";
import {
    BaseFetchState,
    start_syncer,
    SYNC_SECONDS_DEFAULT,
    type Syncer,
    type SyncOptions,
} from "./pipeline/sync.js";
import { mount_repo_update_routes } from "./pipeline/repo-update.js";
import { mount_pipeline_routes } from "./pipeline/routes.js";
import { watch_stack_jobs } from "./stack/job-record.js";
import { interrupt_setups, SetupHost } from "./stack/setup.js";
import { service_log_lines, StackLogsError } from "./stack/logs.js";
import { ShortNameRefusal, change_short_name } from "./stack/addresses.js";
import { StackSpecRefusal, stack_spec_of, write_stack_spec } from "./stack/session-spec.js";
import { start_usage_sampler, type UsageSampler } from "./stack/usage.js";
import { start_cost_ledger, session_cost_of, type LedgerLoop } from "./costs/ledger.js";
import { parse_span, report } from "./costs/periods.js";
import { parse_spend_limit, SpendGate } from "./costs/spend.js";
import type { Discovered } from "./plugins/discover.js";
import { PluginHost } from "./plugins/host.js";
import { mount_plugin_routes } from "./plugins/routes.js";
import { mount_approval_routes } from "./approvals/routes.js";
import { ApprovalStore } from "./approvals/store.js";
import { append_log_line } from "./pipeline/mission-sections.js";
import { clock as clock_text } from "./pipeline/pr.js";
import { list_themes, read_settings, write_settings } from "./settings.js";
import { snapshot_ui } from "./ui-snapshot.js";
import {
    create_project,
    delete_project,
    find_project,
    link_project,
    list_projects,
    project_detail,
    project_help,
    ProjectRefusal,
    save_project_spec,
} from "./projects.js";
import { machine_probes, ProjectChecker, type MachineProbes } from "./projects-check.js";
import {
    RenameBlocked,
    rename_blockers,
    rename_project,
    type Renamed,
} from "./projects-rename.js";
import {
    account_views,
    delete_account,
    parse_account_values,
    write_account,
} from "./accounts.js";
import { mount_preview_login_routes } from "./preview-login/routes.js";
import { BROWSER_IDLE_MS_DEFAULT, BrowserShots } from "./shots/browser.js";
import type { ShotEngine } from "./shots/engine.js";
import { mount_shot_routes } from "./shots/routes.js";
import { skill_places, type SkillPlaces } from "./skills/discover.js";
import { mount_skill_routes } from "./skills/routes.js";
import { mount_database_routes } from "./database/routes.js";
import { start_skill_usage, type SkillUsageLedger, type UsageLoop } from "./skills/usage.js";
import { machine_login_proxy, type LoginProxy } from "./preview-login/route.js";
import { LoginTokens } from "./preview-login/tokens.js";
import { load_spec } from "./stack/spec.js";
import { export_project } from "./projects-export.js";
import {
    import_request_of,
    inspect_import,
    plan_import,
    run_import,
    IMPORT_BODY_MAX,
    type ImportDeps,
} from "./projects-import.js";
import {
    parse_add_agent,
    parse_adopt,
    parse_agent_message,
    parse_agent_answer,
    parse_agent_model,
    parse_agent_thinking,
    parse_extract,
    parse_new_session,
    parse_project_rename,
    parse_session_adopt,
    parse_short_name,
    parse_stack_spec,
    parse_up,
} from "./requests.js";
import { start_lead_session, type LeadStartDeps } from "./agents/lead.js";
import { MissionWriter, SPEC_AUTHOR } from "./store/mission-writer.js";
import {
    ArchiveRefusal,
    archive_status,
    delete_archived,
    directory_measure,
    list_archived,
    resolve_archived,
    restore_archived,
} from "./store/archive.js";
import { reveal_in_file_manager } from "./files/routes.js";
import {
    find_session,
    list_sessions,
    read_session,
    touch_interaction,
} from "./store/session-store.js";
import {
    build_session_view,
    session_spec_or_null,
    type ViewContext,
} from "./views/session-view.js";
import {
    OBSERVE_INTERVAL_MS,
    start_stack_observer,
    type StackObserver,
} from "./views/stack-observer.js";
import { watch_session_files } from "./watch/session-files.js";
import { watch_sessions, type SessionWatcher, type ViewBuilder } from "./watcher.js";

export interface DaemonOptions {
    home: SpinnerHome;
    /** TCP port. 0 asks the OS for a free port, which tests use. */
    port?: number;
    host?: string;
    /** Logger for one-line notices. Defaults to console.error so stdout stays clean. */
    log?: (line: string) => void;
    /** Directory `find_spec` searches when a session names no project. Defaults to cwd. */
    cwd?: string;
    /** The `gh` runner and the notifier of the poller; tests pass fakes. */
    gh?: GhRunner;
    /** `gh` and `git` for GitHub writes, behind the allow-list; tests pass fakes. */
    writer?: GithubWriter;
    /** `land`'s wait between looks at the merge queue; tests shorten it. */
    land_poll_ms?: number;
    /**
     * The banner the daemon shows while no desktop app is connected; `macos_notifier` when
     * absent. Every notification is also a `notify` event (`pipeline/notify.ts`).
     */
    notify?: Notifier;
    /** GitHub poll interval. 0 disables the poller. */
    poll_seconds?: number;
    /** Seconds between worktree sync rounds (`pipeline/sync.ts`); 0 is off. Default 15. */
    sync_seconds?: number;
    /** Milliseconds between scheduled base fetches per repo clone; defaults to 5 minutes. */
    base_fetch_ms?: number;
    /** The built UI. Null means none; `GET /` then says how to build it. */
    ui_dir?: string | null;
    observe_interval_ms?: number;
    /** The usage sampler's interval; tests shorten it. */
    usage_interval_ms?: number;
    /** The cost ledger's refold timer; tests shorten it. */
    costs_refold_ms?: number;
    /** How often a running session's cost is read for the spending limit. Tests shorten it. */
    spend_refresh_ms?: number;
    /** The pi executable; `SPINNER_PI` or `pi` on PATH when absent. Tests pass a fake. */
    pi?: string;
    /** Kill bound for `pi update --models`. Tests shorten it. */
    models_update_ms?: number;
    /** The Spinner pi extension entry; the checkout's `packages/pi-extension` when absent. */
    extension?: string | null;
    /** `provider/model` for an agent that names none; pi's own default when absent. */
    default_model?: string;
    /** What `GET /health` reports as the build; `main.ts` reads it from the checkout. */
    build?: BuildInfo;
    /** The cap on hosted agents; tests lower it. */
    agents_running_max?: number;
    /** Clock for agents, delivery and wakes. Tests inject one. */
    now?: () => Date;
    /** Model-call silence bound. Tests pass a short one. */
    model_silence_ms?: number;
    /** 0 disables the silence interval; tests call `tick_watch`. */
    watch_ms?: number;
    /** How long a minute of the step watch lasts (`agents/step-watch.ts`); a proof's. */
    step_minute_ms?: number;
    /** How long a minute of the model retry lasts (`agents/model-retry.ts`); a proof's. */
    retry_minute_ms?: number;
    /** Wake checker interval. 0 disables it; tests call `tick`. */
    wake_tick_ms?: number;
    /** Kill bound for a wake command. Tests shorten it. */
    wake_kill_ms?: number;
    /** How long an ask stands before the notice. Tests shorten it. */
    waiting_notify_ms?: number;
    /** Inbox wake window. Tests shorten it. */
    inbox_window_ms?: number;
    /** Entries one archive size walk counts. Tests inject a small bound. */
    archive_walk_max?: number;
    /** The file manager and the Downloads folder of the Files view; tests pass their own. */
    files?: FileHooks;
    /** Where `Open in VS Code` looks for the editor; tests pass a stand-in. */
    code?: CodeHooks;
    /** The plugins `main.ts` found in the checkout (`plugins/discover.ts`). None when absent. */
    plugins?: Discovered;
    /** The environment the plugins read; the process's own when absent. Tests pass theirs. */
    plugin_env?: Readonly<Record<string, string | undefined>>;
    /** The argv that starts the terminal host. Tests run the host from source. */
    terminal_host_command?: string[];
    /** The terminal host's idle exit. Tests shorten it. */
    terminal_host_idle_ms?: number;
    /** The shell a terminal starts. Tests pass `/bin/sh` so zsh config is not involved. */
    terminal_shell?: string;
    terminal_args?: string[];
    /**
     * Called once the bus exists, before agents resume. A test records events that adopt
     * publishes; subscribing after `start_daemon` returns misses them when the machine is busy.
     */
    on_bus?: (bus: EventBus) => void;
    /**
     * The person's home directory: where import looks for clones and what export writes as
     * `$HOME` and `~`. `os.homedir()` when absent; tests pass a temporary directory.
     */
    user_home?: string;
    /** The machine as a project's check sees it; Docker and Postgres when absent. */
    probes?: MachineProbes;
    /** The proxy as a preview's sign-in sees it; Docker and the proxy's port when absent. */
    login_proxy?: LoginProxy;
    /** What takes an agent's pictures; the daemon's own headless browser when absent. */
    shots?: ShotEngine;
    /** How long that browser stays without a picture. `BROWSER_IDLE_MS_DEFAULT` when absent. */
    browser_idle_ms?: number;
}

export interface Daemon {
    /** The bound port, which differs from the requested one when 0 was asked for. */
    port: number;
    home: SpinnerHome;
    bus: EventBus;
    jobs: JobRunner;
    agents: AgentManager;
    wakes: WakeChecker;
    waits: OperatorWait;
    watcher: SessionWatcher;
    /**
     * The unbounded notifier: the `notify` event, and the fallback banner while no desktop
     * app is connected. Exposed so a test can drive that choice. The poller, `land` and the
     * operator notices use the same path with a per-session bound.
     */
    notify: Notifier;
    /** The ledger of skill uses, so a test can wait for its backfill. */
    skill_usage: SkillUsageLedger;
    /** The Hono app, so a test can see every registered route. */
    app: Hono;
    close(): Promise<void>;
}

/** What the routes need. `start_daemon` builds one; a route test builds its own. */
export interface AppDeps {
    home: SpinnerHome;
    started: string;
    build: BuildInfo;
    log: (line: string) => void;
    ctx: ActionContext;
    jobs: JobRunner;
    view: ViewBuilder;
    /** Called after a job on `dir` finished, so the view carries fresh stack facts. */
    refresh: (dir: string) => Promise<void>;
    ui_dir: string | null;
    /** The snapshot's name under `<home>/ui`, for `GET /health`; null without a UI. */
    ui_commit: string | null;
    agents: AgentManager;
    /** Retries a failed setup. The daemon always sets it. */
    retry_setup?: (dir: string) => Job;
    /** `GET /usage`; a route test passes a stub. */
    usage?: () => UsageResponse;
    /** `GET /costs`: the ledger's rows; a route test passes a stub. 503 when absent. */
    cost_rows?: () => CostRow[];
    /** Reread transcripts before an archive list, so a just-moved session still has a cost. */
    refold_costs?: () => void;
    /** `GET /models` and `POST /models/refresh`. */
    models: Pick<ModelCatalog, "current" | "refresh">;
    bus: EventBus;
    /** ext: the mission writer and the deliverer; the agent routes mount when both are set. */
    writer?: MissionWriter;
    deliverer?: Deliverer;
    /** One GitHub poll round now, for `POST /poll`; absent in a route test. */
    poll?: () => Promise<void>;
    /** After a settings write, so the views follow a switch without waiting for a poll. */
    on_settings?: () => void;
    /** The spending-limit rule. Absent in a route test that does not start the ledger. */
    spend?: SpendGate;
    wakes?: WakeChecker;
    waits?: OperatorWait;
    /** Entries one archive size walk counts. Tests inject a small bound. */
    archive_walk_max?: number;
    /** The file manager and the Downloads folder of the Files view; the system's when absent. */
    files?: FileHooks | undefined;
    /** Where `Open in VS Code` looks for the editor; the machine's own when absent. */
    code?: CodeHooks | undefined;
    /** The started plugins. Absent in a route test: no plugin route, row or slice. */
    plugins?: PluginHost;
    /** The approvals the plugins asked. Absent in a route test: no approval route. */
    approvals?: ApprovalStore;
    /** The operator's shells. Absent in a route test that does not start them. */
    terminals?: TerminalHost;
    /** The port the server is bound to. 0 until it listens. */
    listen_port?: () => number;
    /** `SPINNER_UI_ORIGINS`, read once at start. The process env when absent. */
    ui_origins?: readonly string[];
    /** Shared with the WebSocket upgrade so one origin is logged once a minute. */
    refusals?: RefusalLog;
    /** The home's site-file key. The site route 404s a token that is not this key's. */
    site_key: Buffer;
    /** The person's home directory, for a project's export and import; the system's when absent. */
    user_home?: string | undefined;
    /** The machine as a project's check sees it; Docker and Postgres when absent. */
    probes?: MachineProbes | undefined;
    /** The open sign-ins of previews. A route test gets its own on the system clock. */
    login_tokens?: LoginTokens;
    /** The proxy as a preview's sign-in sees it; Docker and the proxy's port when absent. */
    login_proxy?: LoginProxy | undefined;
    /** What takes an agent's pictures, and the clock of their names. No route when absent. */
    shots?: { engine: ShotEngine; now: () => Date };
    /** The pi executable of the Skills page's package jobs; `resolve_pi_binary` when absent. */
    pi?: (() => string) | undefined;
    /** pi's config directory for the Skills page; the daemon's environment when absent. */
    skill_places?: SkillPlaces | undefined;
    /** The ledger of skill uses. A route test gets one over its home, fed by nothing. */
    skill_usage?: SkillUsageLedger | undefined;
    /** Sessions currently running a repo update (`pipeline/repo-update.ts`). */
    updating?: Set<string> | undefined;
    /** Shared scheduled base-fetch state (`pipeline/sync.ts`). */
    base_fetch?: BaseFetchState | undefined;
    /** Clock for repo updates; defaults to the system clock. */
    now?: () => Date;
}

const POLL_SECONDS_DEFAULT = 60;

/** `packages/ui/dist`, from `packages/daemon/{src,dist}/server.{ts,js}`. */
export function default_ui_dir(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "ui", "dist");
}

/** Builds the Hono app alone, without sockets, so route tests can call `app.request()`. */
export function create_app(deps: AppDeps): Hono {
    const app = new Hono();
    const { plugins } = deps;
    const slices = plugins === undefined ? undefined : plugins.project_slices.bind(plugins);
    const ui_origins = deps.ui_origins ?? extra_origins(process.env);
    const refusals = deps.refusals ?? new RefusalLog();
    const login_tokens = deps.login_tokens ?? new LoginTokens(() => Date.now());
    // One gate for every route, including /health. OPTIONS is answered here and never
    // reaches a handler. A named page origin is echoed; `*` is never sent.
    app.use("*", async (c, next) => {
        const host = c.req.header("host");
        const login = login_step(c.req.method, c.req.path);
        const gate = gate_request({
            method: c.req.method,
            path: c.req.path,
            origin: c.req.header("origin"),
            host,
            login_admitted: login !== null && login_tokens.admits(login.step, login.token, host),
            referer: c.req.header("referer"),
            content_type: c.req.header("content-type"),
            sec_fetch_site: c.req.header("sec-fetch-site"),
            port: deps.listen_port?.() ?? 0,
            extra_origins: ui_origins,
            require_json: is_terminal_http(c.req.path),
        });
        if (!gate.ok) {
            log_refusal(deps.log, refusals, gate.log_key, gate.error);
            return c.json(error_body(gate.error), gate.status);
        }
        cors_headers(c, gate.origin);
        if (c.req.method === "OPTIONS") {
            return c.body(null, 204);
        }
        await next();
    });

    app.get("/health", (c) => {
        const body: HealthResponse = {
            ok: true,
            home: deps.home.root,
            home_default: deps.home.root === join(homedir(), ".spinner"),
            started: deps.started,
            build: deps.build,
            ui_commit: deps.ui_commit,
            home_build: read_home_build(deps.home).record,
        };
        return c.json(body);
    });

    app.get("/projects", (c) => {
        const body: ProjectsResponse = { projects: list_projects(deps.home, deps.log, slices) };
        return c.json(body);
    });

    app.get("/projects/help", (c) => c.json(project_help()));

    // A project made from inside a session (the lead's `project` tool).
    app.post("/projects", async (c) => {
        const input = (await json_body(c)) as Record<string, unknown> | null;
        const spec = input?.["spec"];
        if (typeof spec !== "string" || spec.trim().length === 0) {
            return c.json(error_body("`spec` is required: the spinner.yaml as text"), 400);
        }
        try {
            const project = create_project(deps.home, spec, input?.["replace"] === true, deps.log);
            const body: ProjectCreateResponse = { project };
            return c.json(body, 201);
        } catch (error) {
            const status = error instanceof ProjectRefusal ? error.status : 400;
            return c.json(error_body(describe_error(error)), status);
        }
    });

    // The Projects view of the UI: a project's page, the operator's edit of its file, its
    // removal, and the registration of a spec kept elsewhere.
    const project_route = (c: Context, answer: (sessions: SessionSummary[]) => Response) => {
        try {
            return answer(list_sessions(deps.home).sessions);
        } catch (error) {
            if (error instanceof ProjectRefusal) {
                return c.json(error_body(error.message), error.status);
            }
            throw error;
        }
    };

    app.post("/projects/link", async (c) => {
        const input = (await json_body(c)) as Record<string, unknown> | null;
        const path = input?.["path"];
        if (typeof path !== "string" || path.length === 0) {
            return c.json(error_body("`path` is required: a spinner.yaml or its directory"), 400);
        }
        return project_route(c, (sessions) => {
            const body: ProjectDetailResponse =
                link_project(deps.home, path, sessions, deps.log, slices);
            return c.json(body, 201);
        });
    });

    app.get("/projects/:name", (c) =>
        project_route(c, (sessions) => {
            const name = c.req.param("name");
            const body: ProjectDetailResponse =
                project_detail(deps.home, name, sessions, deps.log, slices);
            return c.json(body);
        }),
    );

    app.put("/projects/:name/spec", async (c) => {
        const input = (await json_body(c)) as Record<string, unknown> | null;
        const spec = input?.["spec"];
        if (typeof spec !== "string" || spec.trim().length === 0) {
            return c.json(error_body("`spec` is required: the spinner.yaml as text"), 400);
        }
        return project_route(c, (sessions) => {
            const name = c.req.param("name");
            const body: ProjectDetailResponse =
                save_project_spec(deps.home, name, spec, sessions, deps.log, slices);
            return c.json(body);
        });
    });

    app.delete("/projects/:name", (c) =>
        project_route(c, (sessions) => {
            delete_project(deps.home, c.req.param("name"), sessions, deps.log);
            const body: OkResponse = { ok: true };
            return c.json(body);
        }),
    );

    app.get("/projects/:name/rename", (c) =>
        project_route(c, () => {
            const body: ProjectRenameBlockersResponse = {
                blockers: rename_blockers(deps, c.req.param("name")),
            };
            return c.json(body);
        }),
    );

    // The operator's route: no tool and no CLI command renames a project.
    app.post("/projects/:name/rename", async (c) => {
        const request = parse_project_rename(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        return project_route(c, () => {
            try {
                const renamed = rename_project(deps, c.req.param("name"), request.to);
                publish_rename(deps, renamed);
                const sessions = list_sessions(deps.home).sessions;
                const body: ProjectDetailResponse =
                    project_detail(deps.home, renamed.to, sessions, deps.log, slices);
                return c.json(body);
            } catch (error) {
                if (error instanceof RenameBlocked) {
                    const body: ProjectRenameRefusal = {
                        error: error.message,
                        blockers: [...error.blockers],
                    };
                    return c.json(body, 409);
                }
                throw error;
            }
        });
    });

    mount_project_sharing(app, deps);
    mount_preview_login_routes(app, {
        home: deps.home,
        cwd: deps.ctx.cwd,
        log: deps.log,
        bus: deps.bus,
        tokens: login_tokens,
        daemon_port: () => deps.listen_port?.() ?? 0,
        proxy: deps.login_proxy ?? machine_login_proxy(deps.home),
    });
    if (deps.shots !== undefined) {
        mount_shot_routes(app, {
            home: deps.home,
            cwd: deps.ctx.cwd,
            log: deps.log,
            engine: deps.shots.engine,
            git: deps.ctx.writer?.git ?? git_runner,
            now: deps.shots.now,
        });
    }

    app.get("/sessions", (c) => {
        const result = list_sessions(deps.home);
        const body: SessionsResponse = { sessions: result.sessions.map(deps.view) };
        return c.json(body);
    });

    app.get("/archive", (c) => {
        deps.refold_costs?.();
        const rows = deps.cost_rows?.() ?? [];
        const sessions = list_archived(deps.home).map((summary) => {
            const cost = session_cost_of(rows.filter((row) => row.session === summary.dir));
            const view = { ...deps.view(summary), cost };
            return { view };
        });
        const body: ArchiveListResponse = { sessions };
        return c.json(body);
    });

    app.get("/archive/:dir/size", (c) => {
        try {
            const path = resolve_archived(deps.home, c.req.param("dir"));
            const measured = directory_measure(path, deps.archive_walk_max);
            const body: ArchiveSizeResponse = measured;
            return c.json(body);
        } catch (error) {
            if (error instanceof ArchiveRefusal) {
                return refused(c, error);
            }
            const message = error instanceof Error ? error.message : String(error);
            return c.json(error_body(message), 500);
        }
    });

    const refused = (c: Context, error: unknown) => {
        const status = archive_status(error);
        return c.json(error_body(status.message), status.status);
    };

    app.post("/archive/:dir/restore", (c) => {
        try {
            restore_archived(deps.home, c.req.param("dir"));
            const body: OkResponse = { ok: true };
            return c.json(body);
        } catch (error) {
            return refused(c, error);
        }
    });

    app.post("/archive/:dir/reveal", async (c) => {
        try {
            const path = resolve_archived(deps.home, c.req.param("dir"));
            const reveal = deps.files?.reveal ?? reveal_in_file_manager;
            await reveal(path);
            const body: OkResponse = { ok: true };
            return c.json(body);
        } catch (error) {
            return refused(c, error);
        }
    });

    app.delete("/archive/:dir", async (c) => {
        try {
            await delete_archived(deps.home, c.req.param("dir"));
            const body: OkResponse = { ok: true };
            return c.json(body);
        } catch (error) {
            return refused(c, error);
        }
    });

    app.post("/sessions", async (c) => {
        const input = await json_body(c);
        const parsed = parse_new_session(input);
        if (typeof parsed === "string") {
            return c.json(error_body(parsed), 400);
        }
        const request = with_default_project(deps.home, parsed, deps.log);
        let summary;
        try {
            summary = actions.new_session(deps.ctx, request);
        } catch (error) {
            return c.json(error_body(describe_error(error)), 409);
        }
        const dir = summary.dir;
        if (request.text !== undefined) {
            // s014, chat first: attach, adopt, start the lead, send the paste as its message.
            return start_job(c, deps, "new", dir, (log) =>
                start_lead_session(lead_deps_of(deps), summary, request, log).then(() => {}),
            );
        }
        return start_job(c, deps, "new", dir, (log) =>
            actions.attach_new_session(deps.ctx, summary, request.project, log).then(() => {}),
        );
    });

    app.post("/sessions/extract", async (c) => {
        const request = parse_extract(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        try {
            const body: ExtractResponse = await actions.extract(deps.ctx, request);
            return c.json(body);
        } catch (error) {
            // A project that does not resolve is the caller's; GitHub trouble is a reason
            // on each entry, so what reaches here is the daemon's own fault.
            const message = describe_error(error);
            const status = message.includes("not found") || message.includes("no ") ? 400 : 500;
            return c.json(error_body(message), status);
        }
    });

    app.post("/sessions/:dir/adopt", async (c) => {
        const request = parse_session_adopt(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        if (summary.session.project === undefined) {
            return c.json(error_body(`${summary.dir} has no project; attach one first`), 409);
        }
        return start_job(c, deps, "adopt", summary.dir, async (log) => {
            const urls = await actions.adopt_refs(deps.ctx, summary, request, log);
            log(`adopted ${urls.length} PR${urls.length === 1 ? "" : "s"} into ${summary.dir}`);
        });
    });

    app.post("/sessions/adopt", async (c) => {
        const request = parse_adopt(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        return start_job(c, deps, "adopt", null, async (log, set_session) => {
            const summary = await actions.adopt(deps.ctx, request, log);
            set_session(summary.dir);
        });
    });

    app.get("/sessions/:dir", (c) => {
        const read = read_session(deps.home, c.req.param("dir"));
        if (!read.ok) {
            return c.json(error_body(read.error), 404);
        }
        const body: SessionResponse = { session: deps.view(read.summary) };
        return c.json(body);
    });

    app.get("/sessions/:dir/mission", (c) => {
        const file = join(deps.home.sessions, c.req.param("dir"), "MISSION.md");
        if (!existsSync(file)) {
            return c.json(error_body(`${file} does not exist`), 404);
        }
        return c.body(readFileSync(file, "utf8"), 200, { "content-type": "text/markdown" });
    });

    app.post("/sessions/:dir/up", async (c) => {
        const request = parse_up(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        return start_job(c, deps, "up", summary.dir, (log) =>
            actions.up(deps.ctx, summary, request, log).then(() => {}),
        );
    });

    app.post("/sessions/:dir/down", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        return start_job(c, deps, "down", summary.dir, (log) =>
            actions.down(deps.ctx, summary, log),
        );
    });

    app.get("/sessions/:dir/stack-spec", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const body: SessionStackSpecResponse = stack_spec_of(summary);
        return c.json(body);
    });

    app.put("/sessions/:dir/stack-spec", async (c) => {
        const request = parse_stack_spec(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        let body: SessionStackSpecResponse;
        try {
            body = write_stack_spec(summary, request.spec);
        } catch (error) {
            if (error instanceof StackSpecRefusal) {
                return c.json(error_body(error.message), error.status);
            }
            throw error;
        }
        await deps.refresh(summary.dir);
        return c.json(body);
    });

    // The operator's route: the lead has no tool for it, and nothing else writes the name.
    app.put("/sessions/:dir/short-name", async (c) => {
        const request = parse_short_name(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        try {
            const spec = session_spec_or_null(summary);
            change_short_name(deps.home, summary, spec, request.short_name);
        } catch (error) {
            if (error instanceof ShortNameRefusal) {
                return c.json(error_body(error.message), error.status);
            }
            throw error;
        }
        await deps.refresh(summary.dir);
        const body: SessionResponse = { session: deps.view(summary) };
        return c.json(body);
    });

    app.post("/sessions/:dir/close", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        return start_job(c, deps, "close", summary.dir, (log) =>
            actions.close(deps.ctx, summary, log).then(() => {}),
        );
    });

    app.post("/sessions/:dir/agents", async (c) => {
        const request = parse_add_agent(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        // A listed agent is a resume: pi continues its transcript, so only an explicit
        // `message` is sent. A new agent gets the go signal, else it sits idle until the
        // operator types (dogfood row 37).
        const resumed = summary.session.agents?.[request.name] !== undefined;
        const text = request.message ?? (resumed ? null : FIRST_TURN);
        const paused = deps.spend?.refusal(summary.dir);
        if (paused != null) {
            return c.json(error_body(paused), 409);
        }
        if (deps.updating?.has(summary.dir) === true) {
            return c.json(error_body(
                `"${summary.session.title}" is updating a repository; wait for it to end.`,
            ), 409);
        }
        try {
            const handle = await deps.agents.add(summary, request);
            const first_turn =
                text === null
                    ? "none"
                    : await deps.agents.first_turn(summary.dir, request.name, handle, text);
            const body: AgentResponse = {
                name: request.name,
                pi_session_id: handle.pi_session_id,
                first_turn,
            };
            return c.json(body, 201);
        } catch (error) {
            // An agent that runs already, or a repo without a worktree, is the caller's
            // conflict; a pi that fails to start is the daemon's fault.
            const message = describe_error(error);
            const conflict = message.includes("already running") || message.includes("no worktree");
            const status = conflict ? 409 : 500;
            return c.json(error_body(message), status);
        }
    });

    for (const command of ["prompt", "steer"] as const) {
        app.post(`/sessions/:dir/agents/:name/${command}`, async (c) => {
            const request = parse_agent_message(await json_body(c));
            if (typeof request === "string") {
                return c.json(error_body(request), 400);
            }
            const name = c.req.param("name");
            const summary = find_session(deps.home, c.req.param("dir"));
            if (summary === null) {
                return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
            }
            const images = message_images(summary.path, request.images ?? []);
            if (typeof images === "string") {
                return c.json(error_body(images), 400);
            }
            // An operator message must not spend past the limit, and must not be queued
            // silently. Another agent's steer is held and delivered on resume.
            if (deps.updating?.has(summary.dir) === true) {
                return c.json(error_body(
                    `"${summary.session.title}" is updating a repository; wait for it to end.`,
                ), 409);
            }
            if (request.source === "operator") {
                const paused = deps.spend?.refusal(summary.dir);
                if (paused != null) {
                    return c.json(error_body(paused), 409);
                }
            } else if (deps.spend?.blocks_wake(summary.dir)) {
                deps.spend.hold(summary.dir, name, request.text);
                const body: AgentCommandResponse = { ok: true, disposition: "queued" };
                return c.json(body);
            }
            let handle = deps.agents.get(summary.dir, name);
            let resumed = false;
            if (handle === null) {
                // An agent the session never had is a 404. A listed but stopped agent is
                // resumed for a message from the UI's box (dogfood #57); for any other
                // sender it is a 409 with its state.
                const listed = summary.session.agents?.[name];
                if (listed === undefined) {
                    return c.json(error_body(`agent ${name} is not in ${summary.dir}`), 404);
                }
                if (request.source !== "operator") {
                    const body: AgentNotRunningResponse = {
                        error: `agent ${name} is not running (${listed.process})`,
                        process: listed.process,
                    };
                    return c.json(body, 409);
                }
                try {
                    handle = await deps.agents.ensure_running(summary.dir, name);
                    resumed = true;
                } catch (error) {
                    return c.json(error_body(describe_error(error)), 500);
                }
            }
            if (request.source === "operator") {
                touch_interaction(deps.home, summary.dir, new Date());
                deps.waits?.clear(summary.dir);
                deps.agents.operator_spoke(summary.dir, name);
            }
            try {
                // An agent resumed a moment ago has no turn to steer: the message starts one.
                const disposition = await handle[resumed ? "prompt" : command](
                    request.text,
                    images,
                );
                const body: AgentCommandResponse = { ok: true, disposition };
                return c.json(body);
            } catch (error) {
                const status = error instanceof PiRefusal ? 400 : 500;
                return c.json(error_body(describe_error(error)), status);
            }
        });
    }

    app.post("/sessions/:dir/spend-limit", (c) => spend_limit(c, deps));

    app.post("/sessions/:dir/agents/:name/abort", async (c) => {
        const handle = running_agent(deps, c.req.param("dir"), c.req.param("name"));
        if (handle === null) {
            return c.json(error_body(`agent ${c.req.param("name")} is not running`), 404);
        }
        deps.agents.operator_hold(c.req.param("dir"), c.req.param("name"));
        await handle.abort();
        const body: AgentCommandResponse = { ok: true };
        return c.json(body);
    });

    // The operator's answer to the prompt pi waits on: a damage-control confirm, a select.
    app.post("/sessions/:dir/agents/:name/answer", async (c) => {
        const name = c.req.param("name");
        const handle = running_agent(deps, c.req.param("dir"), name);
        if (handle === null) {
            return c.json(error_body(`agent ${name} is not running`), 404);
        }
        const request = parse_agent_answer(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        try {
            if (handle.answer?.(request) !== true) {
                return c.json(error_body(`${name} does not wait on prompt ${request.id}`), 409);
            }
        } catch (error) {
            const status = error instanceof PiRefusal ? 400 : 500;
            return c.json(error_body(describe_error(error)), status);
        }
        const body: AgentCommandResponse = { ok: true, disposition: request.kind };
        return c.json(body);
    });

    app.post("/sessions/:dir/agents/:name/compact", (c) => compact_agent(c, deps));

    app.post("/sessions/:dir/agents/:name/model", async (c) => {
        const request = parse_agent_model(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        return apply_agent_setting(c, deps, { model: request.model });
    });

    app.post("/sessions/:dir/agents/:name/thinking", async (c) => {
        const request = parse_agent_thinking(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        return apply_agent_setting(c, deps, { thinking: request.level });
    });

    app.post("/sessions/:dir/uploads", async (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const too_large = error_body(`the file is larger than ${UPLOAD_BYTES_MAX} bytes`);
        if (Number(c.req.header("content-length") ?? "0") > UPLOAD_BODY_MAX) {
            return c.json(too_large, 413);
        }
        const text = await c.req.text();
        if (text.length > UPLOAD_BODY_MAX) {
            return c.json(too_large, 413);
        }
        const upload = parse_upload(parse_json_text(text));
        if ("error" in upload) {
            return c.json(error_body(upload.error), upload.status);
        }
        return c.json(save_upload(summary.path, upload, new Date()), 201);
    });

    app.post("/sessions/:dir/agents/:name/stop", async (c) => {
        try {
            const summary = find_session(deps.home, c.req.param("dir"));
            await deps.agents.stop(summary?.dir ?? c.req.param("dir"), c.req.param("name"));
        } catch (error) {
            return c.json(error_body(describe_error(error)), 404);
        }
        const body: AgentCommandResponse = { ok: true };
        return c.json(body);
    });

    // The chat's transcript: the hosted agent's log, or the file's tail for a stopped agent.
    app.get("/sessions/:dir/agents/:name/transcript", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const name = c.req.param("name");
        if (summary.session.agents?.[name] === undefined) {
            return c.json(error_body(`agent ${name} is not in ${summary.dir}`), 404);
        }
        const since = Number(c.req.query("since") ?? "0");
        if (!Number.isInteger(since) || since < 0) {
            return c.json(error_body("`since` must be a non-negative integer"), 400);
        }
        return c.json(agent_transcript(deps.agents, summary, name, since));
    });

    app.get("/sessions/:dir/agents/:name/events", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const body: AgentEventsResponse = {
            events: agent_history(summary.path, c.req.param("name")),
        };
        return c.json(body);
    });

    app.get("/sessions/:dir/stack/logs/:service", async (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const lines = parse_lines(c.req.query("lines"));
        if (typeof lines === "string") {
            return c.json(error_body(lines), 400);
        }
        const service = c.req.param("service");
        if (!/^[a-z0-9][a-z0-9_-]*$/i.test(service)) {
            return c.json(error_body(`service name "${service}" is not valid`), 400);
        }
        try {
            const body: StackLogsResponse = await service_log_lines(summary, service, lines);
            return c.json(body);
        } catch (error) {
            const status = error instanceof StackLogsError ? error.status : 500;
            return c.json(error_body(describe_error(error)), status);
        }
    });

    app.get("/settings", (c) => {
        try {
            const body: SettingsResponse = read_settings(deps.home, plugins?.settings_plugins);
            return c.json(body);
        } catch (error) {
            return c.json(error_body(describe_error(error)), 500);
        }
    });

    app.put("/settings", async (c) => {
        const input = await json_body(c);
        if (input === undefined || input === null) {
            return c.json(error_body("request body must be the settings document"), 400);
        }
        const written = write_settings(deps.home, input, plugins?.settings_plugins);
        if (typeof written === "string") {
            return c.json(error_body(written), 400);
        }
        deps.bus.publish({
            type: "settings",
            ts: new Date().toISOString(),
            session: null,
            settings: written.settings,
        });
        deps.on_settings?.();
        return c.json(written);
    });

    app.get("/integrations", (c) => {
        const body: IntegrationsResponse = { integrations: plugins?.integration_rows() ?? [] };
        return c.json(body);
    });

    app.get("/themes", (c) => {
        return c.json(list_themes(deps.home));
    });

    app.get("/costs", (c) => {
        if (deps.cost_rows === undefined) {
            return c.json(error_body("the cost ledger is not available"), 503);
        }
        const from = c.req.query("from");
        const to = c.req.query("to");
        const group = c.req.query("group");
        const span = parse_span(
            {
                ...(from === undefined ? {} : { from }),
                ...(to === undefined ? {} : { to }),
                ...(group === undefined ? {} : { group }),
            },
            { now: () => new Date() },
        );
        if (typeof span === "string") {
            return c.json(error_body(span), 400);
        }
        const title_of = (dir: string): string => session_title(deps.home, dir);
        const body: CostsResponse = report(deps.cost_rows(), span, title_of);
        return c.json(body);
    });

    app.get("/usage", (c) => {
        if (deps.usage === undefined) {
            return c.json(error_body("usage sampling is not available"), 503);
        }
        const body: UsageResponse = deps.usage();
        return c.json(body);
    });

    app.get("/models", async (c) => {
        try {
            const body: ModelsResponse = await deps.models.current();
            return c.json(body);
        } catch (error) {
            return c.json(error_body(describe_error(error)), 503);
        }
    });

    app.post("/models/refresh", async (c) => {
        try {
            const body: ModelsRefreshResponse = await deps.models.refresh();
            return c.json(body);
        } catch (error) {
            return c.json(error_body(describe_error(error)), 503);
        }
    });

    app.get("/jobs", (c) => {
        const body: JobsResponse = { jobs: deps.jobs.recent() };
        return c.json(body);
    });

    app.get("/jobs/:id", (c) => {
        const job = deps.jobs.get(c.req.param("id"));
        if (job === null) {
            return c.json(error_body(`no job ${c.req.param("id")}`), 404);
        }
        const body: JobResponse = { job };
        return c.json(body);
    });

    // engine: pr, threads, post, land
    mount_pipeline_routes(app, deps);
    mount_repo_update_routes(app, {
        home: deps.home,
        cwd: deps.ctx.cwd,
        git: deps.ctx.writer?.git ?? git_runner,
        agents: deps.agents,
        jobs: deps.jobs,
        updating: deps.updating ?? new Set<string>(),
        base_fetch: deps.base_fetch ?? new BaseFetchState(),
        view: deps.view,
        refresh: deps.refresh,
        now: deps.now ?? (() => new Date()),
        log: deps.log,
    });
    if (plugins !== undefined) {
        mount_plugin_routes(app, { ...deps, plugins });
    }
    if (deps.approvals !== undefined) {
        mount_approval_routes(app, deps.approvals);
    }
    mount_subagent_routes(app, deps.home);
    if (deps.writer !== undefined && deps.deliverer !== undefined) {
        // ext: mission section, inbox, context
        mount_agent_routes(app, {
            ...deps,
            writer: deps.writer,
            deliverer: deps.deliverer,
            ...(deps.wakes === undefined ? {} : { wakes: deps.wakes }),
            skills_read: (dir, agent) => deps.skill_usage?.skills_read(dir, agent) ?? [],
        });
    }
    // s054: attachments and preview comments, delivered to the agents
    mount_comment_routes(app, {
        home: deps.home,
        agents: deps.agents,
        bus: deps.bus,
        refresh: deps.refresh,
        log: deps.log,
        cwd: deps.ctx.cwd,
        ...(deps.ctx.env === undefined ? {} : { env: deps.ctx.env }),
    });
    mount_file_routes(app, {
        home: deps.home,
        log: deps.log,
        files: deps.files,
        site_key: deps.site_key,
    });
    // The Library's `Code` root (2026-12-07): the session's worktrees, read-only, and the
    // same reader on a project's main checkout for the project's page.
    mount_code_routes(app, { home: deps.home, log: deps.log, code: deps.code });
    // The Library's `Project` root (2026-12-08): the project library, read-only, for a
    // session and for the project's page.
    mount_library_routes(app, {
        home: deps.home,
        cwd: deps.ctx.cwd,
        log: deps.log,
        files: deps.files,
        site_key: deps.site_key,
        agents: deps.agents,
        writer: actions.writer_of(deps.ctx),
        now: deps.now,
    });
    app.post("/sessions/:dir/setup/retry", (c) => {
        const dir = c.req.param("dir");
        if (find_session(deps.home, dir) === null) {
            return c.json(error_body(`no session ${dir}`), 404);
        }
        const retry = deps.retry_setup;
        if (retry === undefined) {
            return c.json(error_body("setup retry is not available"), 500);
        }
        try {
            const body: JobResponse = { job: retry(dir) };
            return c.json(body, 202);
        } catch (error) {
            return c.json(error_body(describe_error(error)), 409);
        }
    });

    mount_skill_routes(app, {
        home: deps.home,
        jobs: deps.jobs,
        bus: deps.bus,
        pi: deps.pi ?? (() => resolve_pi_binary()),
        places: deps.skill_places,
        usage: deps.skill_usage,
        user_home: deps.user_home,
        files: deps.files,
        settings_plugins: plugins?.settings_plugins,
    });
    mount_database_routes(app, deps.home);
    mount_terminal_routes(app, deps.terminals);
    mount_ui(app, deps.ui_dir);
    return app;
}

/** The agent of `:dir/:name`; `:dir` is a directory name or a session id. */
/**
 * `POST …/agents/:name/compact` (dogfood #45): starts pi's compaction in a hosted agent and
 * writes `compacted <agent> at NN %` as `spinner`, with the figure the board showed (`?`
 * while the window is unknown). A listed but stopped agent is a 409 with its state.
 */
async function compact_agent(c: Context, deps: AppDeps): Promise<Response> {
    const name = c.req.param("name") ?? "";
    const dir = c.req.param("dir") ?? "";
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        return c.json(error_body(`no session ${dir}`), 404);
    }
    const handle = deps.agents.get(summary.dir, name);
    if (handle === null) {
        const listed = summary.session.agents?.[name];
        if (listed === undefined) {
            return c.json(error_body(`agent ${name} is not in ${summary.dir}`), 404);
        }
        const body: AgentNotRunningResponse = {
            error: `agent ${name} is not running (${listed.process})`,
            process: listed.process,
        };
        return c.json(body, 409);
    }
    const pct = deps.view(summary).cost?.agents[name]?.context?.pct;
    let disposition: string;
    try {
        disposition = await handle.compact();
    } catch (error) {
        // pi refused (nothing to compact, already compacted): no Log line for it.
        return c.json(error_body(describe_error(error)), error instanceof PiRefusal ? 400 : 500);
    }
    await deps.writer?.write(summary.dir, {
        section: "log",
        mode: "append",
        author: SPEC_AUTHOR,
        text: `compacted ${name} at ${pct === undefined ? "?" : String(pct)} %`,
    });
    const body: AgentCommandResponse = { ok: true, disposition };
    return c.json(body);
}

/**
 * `POST …/agents/:name/model` and `…/thinking`: the hosted agent's pi takes the setting, then
 * `session.yaml` records it and the view refreshes. 400 with pi's error when pi refuses it; a
 * listed but stopped agent is a 409 with its state.
 */
async function apply_agent_setting(
    c: Context,
    deps: AppDeps,
    setting: { model: string } | { thinking: ThinkingLevel },
): Promise<Response> {
    const name = c.req.param("name") ?? "";
    const dir = c.req.param("dir") ?? "";
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        return c.json(error_body(`no session ${dir}`), 404);
    }
    const handle = deps.agents.get(summary.dir, name);
    if (handle === null) {
        const listed = summary.session.agents?.[name];
        if (listed === undefined) {
            return c.json(error_body(`agent ${name} is not in ${summary.dir}`), 404);
        }
        const body: AgentNotRunningResponse = {
            error: `agent ${name} is not running (${listed.process})`,
            process: listed.process,
        };
        return c.json(body, 409);
    }
    try {
        if ("model" in setting) {
            await handle.set_model(setting.model);
        } else {
            await handle.set_thinking(setting.thinking);
        }
    } catch (error) {
        return c.json(error_body(describe_error(error)), error instanceof PiRefusal ? 400 : 500);
    }
    deps.agents.record_setting(summary.dir, name, setting);
    await deps.refresh(summary.dir);
    const body: OkResponse = { ok: true };
    return c.json(body);
}

/**
 * A stopped agent has no log and no events to come: its page is the newest messages of its
 * transcript file, read for this request and not kept. `next` is 0, where the log of its
 * next pi starts.
 */
function agent_transcript(
    agents: AgentManager,
    summary: SessionSummary,
    name: string,
    since: number,
): AgentTranscriptResponse {
    const hosted = agents.transcript(summary.dir, name, since);
    if (hosted !== null) {
        return hosted;
    }
    const log = new TranscriptLog();
    log.seed(agent_history_tail(summary.path, name, TRANSCRIPT_EVENTS_MAX));
    // The file has no end for a call the process died in. Close it here, so a restart
    // does not replay the call as still running.
    log.close_interrupted();
    return log.page(0, null);
}

function running_agent(deps: AppDeps, dir: string, name: string): AgentHandle | null {
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        return null;
    }
    return deps.agents.get(summary.dir, name);
}

/**
 * A project as one file: export, the two calls of import, and the check with its fixes.
 * A refusal is answered with its status; any other failure of a spec is a 400 sentence.
 */
function mount_project_sharing(app: Hono, deps: AppDeps): void {
    const user_home = deps.user_home ?? homedir();
    const probes = deps.probes ?? machine_probes(deps.home, process.env);
    const { plugins } = deps;
    const plugin_checks = plugins === undefined ? undefined : plugins.project_checks.bind(plugins);
    const checker = new ProjectChecker(deps.home, probes, deps.log, plugin_checks);
    const import_deps: ImportDeps = {
        home: deps.home,
        user_home,
        log: deps.log,
        now: () => new Date(),
        check: (name) => checker.check(name),
    };
    const answered = async (c: Context, answer: () => Response | Promise<Response>) => {
        try {
            return await answer();
        } catch (error) {
            const status = error instanceof ProjectRefusal ? error.status : 400;
            return c.json(error_body(describe_error(error)), status);
        }
    };

    app.get("/projects/:name/export", (c) =>
        answered(c, () => {
            const name = c.req.param("name");
            const body: ProjectExportResponse =
                export_project(deps.home, name, user_home, deps.log);
            return c.json(body);
        }),
    );

    app.post("/projects/import/inspect", (c) =>
        answered(c, async () => {
            const input = await import_body(c);
            const text = (input as Record<string, unknown> | null | undefined)?.["text"];
            if (typeof text !== "string") {
                throw new ProjectRefusal("`text` is required: the project file as text", 400);
            }
            const body: ProjectInspectResponse = inspect_import(deps.home, text, user_home);
            return c.json(body);
        }),
    );

    app.post("/projects/import", (c) =>
        answered(c, async () => {
            const plan = plan_import(import_deps, import_request_of(await import_body(c)));
            return start_job(c, deps, "import", null, async (log) => {
                await run_import(import_deps, plan, log);
            });
        }),
    );

    app.get("/projects/:name/check", (c) =>
        answered(c, async () => {
            const body: ProjectCheckResponse = {
                lines: await checker.check(c.req.param("name")),
            };
            return c.json(body);
        }),
    );

    app.post("/projects/:name/check/:id/fix", (c) =>
        answered(c, () => {
            const work = checker.fix(c.req.param("name"), c.req.param("id"));
            return start_job(c, deps, "fix", null, work);
        }),
    );
    mount_account_routes(app, deps, answered);
}

/**
 * Tells every window of a rename that ran: the event the windows move by, the settings
 * when the default project followed, and the view of each session of the project.
 */
function publish_rename(deps: AppDeps, renamed: Renamed): void {
    const ts = new Date().toISOString();
    const { from, to, from_path, to_path, settings } = renamed;
    deps.bus.publish({ type: "project.renamed", ts, session: null, from, to, from_path, to_path });
    if (settings !== null) {
        deps.bus.publish({ type: "settings", ts, session: null, settings });
    }
    for (const summary of list_sessions(deps.home).sessions) {
        if (summary.session.project === to) {
            void deps.refresh(summary.dir);
        }
    }
}

/**
 * A project's accounts on this machine. No answer, sentence or log line of these routes
 * holds a value: they say which accounts the spec has and whether each is entered.
 */
function mount_account_routes(
    app: Hono,
    deps: AppDeps,
    answered: (c: Context, answer: () => Response | Promise<Response>) => Promise<Response>,
): void {
    const spec_of = (name: string): StackSpec =>
        load_spec(find_project(deps.home, name, deps.log).path).spec;
    const answer = (c: Context, spec: StackSpec): Response => {
        const body: ProjectAccountsResponse = { accounts: account_views(deps.home, spec) };
        return c.json(body);
    };
    // The session views say whether a service's account is entered; they follow a change.
    const changed = (spec: StackSpec, account: string, what: string): void => {
        deps.log(`projects: account ${account} of ${spec.name} ${what}`);
        for (const summary of list_sessions(deps.home).sessions) {
            if (summary.session.project === spec.name) {
                void deps.refresh(summary.dir);
            }
        }
    };
    const account_of = (spec: StackSpec, name: string) => {
        const account = spec.accounts?.[name];
        if (account === undefined) {
            throw new ProjectRefusal(`the project ${spec.name} has no account "${name}"`, 404);
        }
        return account;
    };

    app.get("/projects/:name/accounts", (c) =>
        answered(c, () => answer(c, spec_of(c.req.param("name")))),
    );

    app.put("/projects/:name/accounts/:account", (c) =>
        answered(c, async () => {
            const spec = spec_of(c.req.param("name"));
            const name = c.req.param("account");
            const values = parse_account_values(account_of(spec, name), await json_body(c));
            if (typeof values === "string") {
                throw new ProjectRefusal(values, 400);
            }
            write_account(deps.home, spec.name, name, values);
            changed(spec, name, "entered");
            return answer(c, spec);
        }),
    );

    app.delete("/projects/:name/accounts/:account", (c) =>
        answered(c, () => {
            const spec = spec_of(c.req.param("name"));
            const name = c.req.param("account");
            account_of(spec, name);
            delete_account(deps.home, spec.name, name);
            changed(spec, name, "removed");
            return answer(c, spec);
        }),
    );
}

/** The JSON body of an import call. A body past the bound is refused before it is parsed. */
async function import_body(c: Context): Promise<unknown> {
    const too_large = new ProjectRefusal(`the body is larger than ${IMPORT_BODY_MAX} bytes`, 400);
    if (Number(c.req.header("content-length") ?? "0") > IMPORT_BODY_MAX) {
        throw too_large;
    }
    const text = await c.req.text();
    if (text.length > IMPORT_BODY_MAX) {
        throw too_large;
    }
    return parse_json_text(text);
}

/** Starts the job and answers 202, or 409 when the session is busy. */
function start_job(
    c: Context,
    deps: AppDeps,
    action: JobAction,
    session: string | null,
    work: JobWork,
): Response {
    const refreshed: JobWork = async (log, set_session, add_secret) => {
        let dir = session;
        try {
            await work(log, (created) => {
                dir = created;
                set_session(created);
            }, add_secret);
        } finally {
            if (dir !== null) {
                await deps.refresh(dir);
            }
        }
    };
    try {
        const job = deps.jobs.start(action, session, refreshed);
        const body: JobResponse = { job };
        return c.json(body, 202);
    } catch (error) {
        return c.json(error_body(describe_error(error)), 409);
    }
}

/** A year: a file under `assets/` has a hash in its name and never changes under it. */
const UI_ASSET_MAX_AGE_S = 31_536_000;

/**
 * How long a client may keep a file of the UI build. The page itself is asked for again
 * on every load: with only `Last-Modified`, a browser keeps a page for a tenth of its age,
 * so the desktop app showed the page of the build before for about an hour after a daemon
 * restart (2026-12-04: "my ui has the old look still", twice, after a restart and after
 * the app was opened again). The hashed files may be kept, since a new build names new ones.
 */
export function ui_cache_control(path: string): string {
    if (path.includes("/assets/")) {
        return `public, max-age=${UI_ASSET_MAX_AGE_S}, immutable`;
    }
    return "no-cache";
}

/** The built UI at `/`. Without a build, `/` says what to run; the API stays up. */
function mount_ui(app: Hono, ui_dir: string | null): void {
    const index = ui_dir === null ? null : join(ui_dir, "index.html");
    if (index !== null && existsSync(index)) {
        app.use("/*", serveStatic({
            root: ui_dir ?? "",
            onFound: (path, c) => {
                c.header("cache-control", ui_cache_control(path));
            },
        }));
        app.get("/", (c) => {
            c.header("cache-control", ui_cache_control("/index.html"));
            return c.html(readFileSync(index, "utf8"));
        });
        return;
    }
    app.get("/", (c) =>
        c.text(
            [
                "spinnerd is running, but the UI is not built.",
                "Run `pnpm --filter @spinner/ui build` in the Spinner checkout, then reload.",
                ui_dir === null ? "" : `Looked for ${index ?? ""}.`,
                "Set SPINNER_UI_DIR to serve a build from another directory.",
            ].join("\n"),
            503,
        ),
    );
}

/** Starts the HTTP server, the WebSocket endpoint, the watcher, the observer and the poller. */
export async function start_daemon(options: DaemonOptions): Promise<Daemon> {
    const port = options.port ?? DAEMON_PORT;
    const host = options.host ?? DAEMON_HOST;
    const log = options.log ?? ((line) => console.error(line));
    assert.ok(port >= 0 && port <= 65535, `port ${port} out of range`);
    const home = options.home;
    const cwd = options.cwd ?? process.cwd();
    const started = new Date().toISOString();
    const bus = new EventBus();
    options.on_bus?.(bus);
    const jobs = new JobRunner(bus);
    const plugins = new PluginHost(
        { home, cwd, log, env: options.plugin_env ?? process.env },
        options.plugins?.plugins ?? [],
        options.plugins?.failures,
    );
    // The open `/events` sockets of the desktop app; the notifier asks it on every call.
    const desktop: DesktopClients = { count: 0 };
    const raw_notify = event_notifier({
        publish: (event) => bus.publish(event),
        desktop_clients: () => desktop.count,
        fallback: options.notify ?? macos_notifier,
    });
    // One banner per session per minute for the poller, land and the operator notices.
    // `notify` on the returned daemon stays unbounded so a test can drive the banner choice.
    const notify = bound_notifier(raw_notify);
    const stop_notices = watch_operator_notices(bus, notify);
    const ctx: ActionContext = {
        home,
        cwd,
        gh: options.gh ?? gh_runner,
        ...(options.writer === undefined ? {} : { writer: options.writer }),
        notify,
        ...(options.land_poll_ms === undefined ? {} : { land_poll_ms: options.land_poll_ms }),
        daemon_port: () => bound_port,
    };

    const pi = (): string => options.pi ?? resolve_pi_binary();
    let bound_port = port;
    const harness_options = {
        pi,
        on_stderr: (agent: string, line: string) => log(`pi ${agent}: ${line}`),
        daemon_url: () => `http://${host}:${bound_port}`,
        github_access: () => github_access_of(home),
        subagent_defaults: () => subagent_defaults_of(home),
        plugin_env: plugins.agent_env.bind(plugins),
        ...(options.extension === undefined ? {} : { extension: options.extension }),
        ...(options.default_model === undefined ? {} : { default_model: options.default_model }),
    };
    const clock = options.now ?? (() => new Date());
    // The daemon's own browser takes the pictures unless a test passes an engine. It starts
    // at the first picture, so a daemon that takes none starts no browser.
    let browser: BrowserShots | null = null;
    let shot_engine = options.shots;
    if (shot_engine === undefined) {
        browser = new BrowserShots({
            home,
            log,
            idle_ms: options.browser_idle_ms ?? BROWSER_IDLE_MS_DEFAULT,
        });
        shot_engine = browser;
    }
    const agents = new AgentManager(
        home,
        new PiRpcHarness(harness_options),
        bus,
        {
            log,
            now: clock,
            ...(options.agents_running_max === undefined
                ? {}
                : { running_max: options.agents_running_max }),
            ...(options.model_silence_ms === undefined
                ? {}
                : { silence_ms: options.model_silence_ms }),
            ...(options.watch_ms === undefined ? {} : { watch_ms: options.watch_ms }),
            ...(options.step_minute_ms === undefined
                ? {}
                : { step_minute_ms: options.step_minute_ms }),
            ...(options.retry_minute_ms === undefined
                ? {}
                : { retry_minute_ms: options.retry_minute_ms }),
        },
    );
    const writer = new MissionWriter(home, bus);
    const deliverer = new Deliverer(home, agents, writer, bus, {
        log,
        now: clock,
        ...(options.inbox_window_ms === undefined
            ? {}
            : { wake_window_ms: options.inbox_window_ms }),
    });

    let observer: StackObserver | null = null;
    let usage: UsageSampler | null = null;
    let costs: LedgerLoop | null = null;
    let skill_usage: UsageLoop | null = null;
    let spend: SpendGate | null = null;
    let spend_timer: ReturnType<typeof setInterval> | null = null;
    let unspend: (() => void) | null = null;
    let wakes: WakeChecker | null = null;
    let waits: OperatorWait | null = null;
    // The model list gives each agent's context window (#45); once it loads, every session
    // republishes so the chips show the figure without waiting for the next event.
    const catalog = new ModelCatalog(() => fetch_models(pi(), home.root), {
        log,
        now: () => (options.now ?? (() => new Date()))().getTime(),
        update: () => update_pi_models(pi(), home.root, options.models_update_ms),
        on_loaded: () => {
            for (const summary of list_sessions(home).sessions) {
                publish_view(summary.dir);
            }
        },
    });
    const site_key = load_site_key(home.root);
    const view_ctx: ViewContext = {
        home,
        cwd,
        site_key,
        observation: (dir) => observer?.get(dir) ?? null,
        usage: (dir) => usage?.get(dir) ?? null,
        cost: (dir) =>
            costs?.ledger.session_cost(dir, (model) => catalog.window_of(model)) ?? {
                usd: 0,
                tokens_in: 0,
                tokens_out: 0,
                agents: {},
            },
        agents_running: (dir) => agents.running(dir),
        spend_limit: (summary) => spend?.limit_of(summary.session) ?? null,
        subagents: (summary) =>
            subagent_views(
                summary.path,
                agents.is_busy(summary.dir, LEAD_NAME),
                costs?.ledger.session_cost(summary.dir, (model) => catalog.window_of(model))
                    .children ?? {},
            ),
        now: options.now ?? (() => new Date()),
        log,
        activity: (dir) => session_activity(agents, wakes, dir),
        waiting_on_operator: (dir) => waits?.get(dir) ?? null,
        plugins: (summary) => plugins.session_slices(summary),
        agent_seam: (summary) => plugins.agent_seam(summary),
        approvals: (dir) => approvals.shown_of(dir),
    };
    const view: ViewBuilder = (summary) => build_session_view(view_ctx, summary);
    const publish_view = (dir: string): void => {
        const read = read_session(home, dir);
        if (read.ok) {
            const ts = new Date().toISOString();
            bus.publish({ type: "session.updated", ts, session: dir, data: view(read.summary) });
        }
    };
    const approvals = new ApprovalStore({
        home,
        bus,
        log,
        now: clock,
        deliver: (approval) => plugins.deliver_approval(approval),
        refresh: publish_view,
    });
    plugins.bind({
        jobs,
        approvals,
        notify_agents: (dir, text) => agents.notify_all(dir, text),
        log_line: (dir, text) => {
            const read = read_session(home, dir);
            const path = read.ok ? join(read.summary.path, "MISSION.md") : "";
            if (path !== "" && existsSync(path)) {
                const mission = readFileSync(path, "utf8");
                writeFileSync(path, append_log_line(mission, clock_text(clock()), "spinner", text));
            }
        },
    });
    const sessions_with_specs = (): { summary: SessionSummary; spec: StackSpec | null }[] =>
        list_sessions(home).sessions.map((summary) => ({
            summary,
            spec: session_spec_or_null(summary),
        }));
    observer = start_stack_observer(
        {
            sessions: sessions_with_specs,
            on_change: (dir) => {
                usage?.wake();
                publish_view(dir);
            },
            on_error: (dir, error) => {
                const reason = error instanceof Error ? error.message : String(error);
                log(`stack observer ${dir}: ${reason.split("\n")[0]}`);
            },
        },
        options.observe_interval_ms ?? OBSERVE_INTERVAL_MS,
    );
    usage = start_usage_sampler(
        { sessions: sessions_with_specs, bus, log },
        options.usage_interval_ms ?? USAGE_INTERVAL_MS,
    );
    const sampler = usage;
    costs = start_cost_ledger(
        { home, bus, log, on_session_changed: (dir) => publish_view(dir) },
        options.costs_refold_ms ?? COSTS_REFOLD_INTERVAL_MS,
    );
    skill_usage = start_skill_usage(
        {
            home,
            bus,
            log,
            places: () => skill_places(home, process.env, options.user_home ?? homedir()),
            cwd_of: (dir, agent) => agents.cwd(dir, agent),
        },
        options.costs_refold_ms ?? COSTS_REFOLD_INTERVAL_MS,
    );
    const skill_ledger = skill_usage.ledger;
    spend = new SpendGate({
        home,
        ledger: costs.ledger,
        agents,
        notify,
        log,
        publish: publish_view,
        settings: () => {
            try {
                return read_settings(home).settings;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                log(`settings: ${message}; spending limit stays off`);
                return { theme: "system" };
            }
        },
    });
    const updating = new Set<string>();
    const base_fetch = new BaseFetchState();
    agents.set_turn_gate((dir, name, text) => {
        if (updating.has(dir)) {
            agents.queue_for_next_prompt(dir, name, text);
            return "updating";
        }
        return spend?.hold_prompt(dir, name, text) ?? null;
    });
    unspend = costs.ledger.on_change((changed) => {
        for (const key of changed) {
            if (key !== null) {
                spend?.on_cost(key);
            }
        }
    });
    // The ledger's own timer is a minute. While someone is spending, read again at
    // SPEND_REFRESH_MS so the pause is at most one interval late.
    const spend_gate = spend;
    spend_timer = setInterval(() => {
        if (spend_gate.should_refresh()) {
            costs?.refold();
        }
    }, options.spend_refresh_ms ?? SPEND_REFRESH_MS);
    const refresh = async (dir: string): Promise<void> => {
        await observer?.round();
        sampler.wake();
        publish_view(dir);
    };
    // The lead's subagents write status files the daemon polls; a change republishes the view.
    const goldfish = new GoldfishWatcher({
        home,
        agents,
        bus,
        log,
        on_change: (dir) => {
            publish_view(dir);
            return Promise.resolve();
        },
    });

    const build = options.build ?? { version: "0.0.0", commit: null, built: null };
    // The poller starts after the port opens; `POST /poll` asks it for a round through this
    // closure, or runs one round itself when polling is off.
    let poller: Poller | null = null;
    let syncer: Syncer | null = null;
    const poll_options: PollOptions = {
        ...poll_options_for(ctx, notify, log),
        plugins,
        autopilot: {
            enabled: () => github_access_of(home) === "full",
            tell: (dir, text) => {
                // False leaves the facts untold, so the next round delivers them in order.
                if (updating.has(dir) || spend?.blocks_wake(dir)) {
                    return Promise.resolve(false);
                }
                return tell_lead(agents, dir, text, log);
            },
        },
    };
    const poll = async (): Promise<void> => {
        if (poller !== null) {
            await poller.round();
            return;
        }
        await poll_once(home, poll_options);
    };
    agents.set_blocks_wake((dir) => updating.has(dir) || (spend?.blocks_wake(dir) ?? false));
    agents.set_notifier((title, message, session) => {
        void notify(title, message, session).catch((error: unknown) => {
            log(`stall notice: ${error instanceof Error ? error.message : String(error)}`);
        });
    });
    agents.set_on_activity((dir) => publish_view(dir));
    agents.set_on_consumed((dir, texts) => deliverer.note_consumed(dir, texts));
    wakes = new WakeChecker({
        home,
        agents,
        now: clock,
        log,
        blocked: (dir) => updating.has(dir) || (spend?.blocks_wake(dir) ?? false),
        deliver: (dir, name, text) => deliver_wake(agents, spend, dir, name, text),
        on_change: (dir) => publish_view(dir),
        ...(options.wake_tick_ms === undefined ? {} : { tick_ms: options.wake_tick_ms }),
        ...(options.wake_kill_ms === undefined ? {} : { kill_ms: options.wake_kill_ms }),
    });
    waits = new OperatorWait({
        home,
        now: clock,
        log,
        notify: (title, message, session) => {
            void notify(title, message, session).catch((error: unknown) => {
                log(`waiting notice: ${error instanceof Error ? error.message : String(error)}`);
            });
        },
        title: (dir) => {
            const read = read_session(home, dir);
            return read.ok ? read.summary.session.title : dir;
        },
        busy: (dir) => agents.busy_in(dir).length > 0 || (wakes?.pending(dir) ?? false),
        on_change: (dir) => publish_view(dir),
        ...(options.waiting_notify_ms === undefined
            ? {}
            : { notify_ms: options.waiting_notify_ms }),
    });
    agents.set_on_settled((dir, name, aborted) => {
        if (name === LEAD_NAME) {
            waits?.consider(dir, name, agents.ask_facts(dir, name), aborted);
        }
        void deliverer.catch_up(dir);
        void wakes?.on_settled(dir, name);
    });
    const ui_source = options.ui_dir === undefined ? default_ui_dir() : options.ui_dir;
    const ui = ui_source === null ? null : snapshot_ui(home, ui_source, build.commit, log);
    const setup_host = new SetupHost({
        home,
        jobs,
        agents,
        now: clock,
        log,
        publish: publish_view,
    });
    ctx.begin_setup = (summary) => setup_host.begin(summary);
    // A crash leaves `setup.state: running` with no process. Mark it before anyone reads.
    const interrupted = interrupt_setups(home, clock());
    const listening = { port: 0 };
    const ui_origins = extra_origins(process.env);
    const refusals = new RefusalLog();
    const terminals = new TerminalHost({
        home,
        log,
        build: build.commit,
        ...(options.terminal_host_command === undefined
            ? {}
            : { host_command: options.terminal_host_command }),
        ...(options.terminal_host_idle_ms === undefined
            ? {}
            : { host_idle_ms: options.terminal_host_idle_ms }),
        ...(options.terminal_shell === undefined ? {} : { shell: options.terminal_shell }),
        ...(options.terminal_args === undefined ? {} : { shell_args: options.terminal_args }),
    });
    bind_terminals(terminals);
    // A host that a former daemon left is found before the first request can arrive.
    await terminals.adopt();
    const app = create_app({
        terminals,
        listen_port: () => listening.port,
        home,
        started,
        build,
        log,
        ctx,
        jobs,
        view,
        refresh,
        ui_dir: ui === null ? ui_source : ui.dir,
        ui_commit: ui === null ? null : ui.commit,
        agents,
        retry_setup: (dir) => setup_host.retry(dir),
        usage: () => sampler.response(),
        cost_rows: () => costs?.ledger.rows() ?? [],
        refold_costs: () => {
            costs?.ledger.refold();
        },
        models: catalog,
        bus,
        writer,
        deliverer,
        poll,
        files: options.files,
        code: options.code,
        spend: spend ?? undefined,
        wakes: wakes ?? undefined,
        waits: waits ?? undefined,
        ...(options.archive_walk_max === undefined
            ? {}
            : { archive_walk_max: options.archive_walk_max }),
        plugins,
        approvals,
        ui_origins,
        refusals,
        site_key,
        user_home: options.user_home,
        skill_usage: skill_ledger,
        updating,
        base_fetch,
        now: clock,
        probes: options.probes,
        login_tokens: new LoginTokens(() => clock().getTime()),
        login_proxy: options.login_proxy,
        shots: { engine: shot_engine, now: clock },
        pi,
        on_settings: () => {
            // A new default can put a running session over the limit. Idle ones wait.
            // Refold only notices transcripts that changed, so a limit saved after the
            // cost was already folded would never warn or pause until the next write.
            costs?.refold();
            spend?.review();
            const sessions = list_sessions(home).sessions;
            for (const summary of sessions) {
                publish_view(summary.dir);
            }
            // A running lead's next subagent takes a changed subagent model at once.
            refresh_pi_overlays(
                sessions.map((summary) => summary.path),
                subagent_defaults_of(home),
            );
        },
    });
    // The watchers come up before the port opens: a client that sees `/health` answer must
    // find the daemon whole, so a session it creates at once is watched, and `main.ts`
    // writes `daemon.pid` right after this returns (the CLI's `daemon start` reads it).
    const unwatch_stack_jobs = watch_stack_jobs({ home, bus, agents, log });
    const watcher = watch_sessions(home, bus, view, { on_error: log });
    await watcher.ready;
    deliverer.prime(list_sessions(home).sessions.map((summary) => summary.dir));
    const files = watch_session_files(home, {
        on_mission: (dir) => deliverer.on_mission_change(dir),
        on_notes: (dir, agent) => deliverer.on_notes_change(dir, agent),
        on_inbox: (dir, file) => void deliverer.deliver_inbox(dir, file),
        on_error: log,
    });
    await files.ready;

    const server = await listen(app, host, port);
    const address = server.address();
    assert.ok(address !== null && typeof address === "object", "server must have a TCP address");
    bound_port = address.port;
    listening.port = bound_port;
    const sockets = attach_events_socket(server, bus, desktop, log, {
        terminals,
        port: () => listening.port,
        ui_origins,
        refusals,
    });
    poller = start_github_poller(options, poll_options, log);
    syncer = start_worktree_syncer(
        options,
        cwd,
        options.writer?.git ?? git_runner,
        base_fetch,
        updating,
        clock,
        log,
    );
    log(`spinnerd listening on http://${host}:${bound_port}, home ${home.root}`);
    approvals.start();
    for (const resumed of await agents.adopt_all()) {
        log(`adopt: resumed agent ${resumed} on its transcript`);
    }
    await setup_host.note_interrupted(interrupted);
    const dirs = list_sessions(home).sessions.map((summary) => summary.dir);
    await deliverer.adopt(dirs);
    await wakes?.adopt();
    rederive_design_sessions(home, cwd, log);

    return {
        port: bound_port,
        home,
        bus,
        jobs,
        agents,
        wakes: must_wakes(wakes),
        waits: must_waits(waits),
        watcher,
        notify: raw_notify,
        skill_usage: skill_ledger,
        app,
        close: async () => {
            setup_host.close();
            approvals.stop();
            stop_notices();
            agents.close_watch();
            wakes?.close();
            waits?.close();
            unwatch_stack_jobs();
            goldfish.close();
            await agents.stop_all();
            poller?.stop();
            syncer?.stop();
            observer?.stop();
            sampler.stop();
            if (spend_timer !== null) {
                clearInterval(spend_timer);
            }
            unspend?.();
            costs?.stop();
            skill_usage?.stop();
            deliverer.close();
            await files.close();
            await watcher.close();
            bind_terminals(null);
            // The shells live in the terminal host and outlive this daemon.
            terminals.close();
            for (const socket of sockets.clients) {
                socket.terminate();
            }
            sockets.close();
            sockets.terminal_sockets.close();
            await browser?.close();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
                // Keep-alive connections from fetch would hold `close` for their idle timeout.
                server.closeAllConnections();
            });
        },
    };
}

/**
 * The GitHub poller as a daemon loop. A transition writes `session.yaml`, which the watcher
 * turns into `session.updated`; the notifier publishes `notify`. `poll_seconds: 0` is
 * off, for tests and for a machine without `gh`.
 */
/** What `start_lead_session` needs of the daemon. */
function lead_deps_of(deps: AppDeps): LeadStartDeps {
    return {
        home: deps.home,
        ctx: deps.ctx,
        agents: deps.agents,
    };
}

/**
 * The autopilot's message to a session's lead (docs/designs/talk-change-ship.md, 1.5): a
 * stopped lead is resumed for it. False when the session has no lead or pi does not start;
 * the poller then tells the same facts at its next round.
 */
async function tell_lead(
    agents: AgentManager,
    dir: string,
    text: string,
    log: (line: string) => void,
): Promise<boolean> {
    try {
        await agents.ensure_running(dir, LEAD_NAME);
    } catch (error) {
        log(`autopilot ${dir}: the lead was not reached: ${describe_error(error)}`);
        return false;
    }
    const delivered = await agents.deliver_message(dir, LEAD_NAME, text, []);
    log(`autopilot ${dir}: told the lead (${delivered})`);
    return true;
}

/**
 * A new session that names no project takes `settings.default_project`. A named project
 * wins. A settings file that does not load leaves the request as the caller sent it.
 */
function with_default_project(
    home: SpinnerHome,
    request: NewSessionRequest,
    log: (line: string) => void,
): NewSessionRequest {
    if (request.project !== undefined) {
        return request;
    }
    try {
        const project = read_settings(home).settings.default_project;
        if (project === undefined || project === "") {
            return request;
        }
        return { ...request, project };
    } catch (error) {
        log(`settings: ${describe_error(error)}; no default project`);
        return request;
    }
}

/** `settings.subagent_model` and `subagent_thinking`; none when the file does not parse. */
function subagent_defaults_of(home: SpinnerHome): SubagentDefaults {
    try {
        const { subagent_model, subagent_thinking } = read_settings(home).settings;
        return {
            ...(subagent_model === undefined ? {} : { model: subagent_model }),
            ...(subagent_thinking === undefined ? {} : { thinking: subagent_thinking }),
        };
    } catch {
        return {};
    }
}

/** `settings.agents.github`; `guarded` when absent or when the file does not parse. */
function github_access_of(home: SpinnerHome): GithubAccess {
    try {
        return read_settings(home).settings.agents?.github ?? "guarded";
    } catch {
        return "guarded";
    }
}

/**
 * The worktree sync (`pipeline/sync.ts`): pushes each session branch that has a remote and
 * records what is not on the remote. Off with `sync_seconds: 0`, and off, like the GitHub
 * poller, when `poll_seconds` is 0 (tests, a machine without a remote).
 */
function start_worktree_syncer(
    options: DaemonOptions,
    cwd: string,
    git: GitRunner,
    base_fetch: BaseFetchState,
    updating: ReadonlySet<string>,
    now: () => Date,
    log: (line: string) => void,
): Syncer | null {
    const seconds = options.sync_seconds ?? SYNC_SECONDS_DEFAULT;
    const explicit_base_fetch = options.base_fetch_ms !== undefined;
    if (seconds === 0 || (options.poll_seconds === 0 && !explicit_base_fetch)) {
        return null;
    }
    const interval_ms = explicit_base_fetch && options.sync_seconds === undefined
        ? Math.min(seconds * 1000, Math.max(1000, options.base_fetch_ms ?? seconds * 1000))
        : seconds * 1000;
    const sync_options: SyncOptions = {
        git,
        push: true,
        cwd,
        now,
        log,
        base_fetch,
        skip_session: (dir) => updating.has(dir),
    };
    if (options.base_fetch_ms !== undefined) {
        sync_options.base_fetch_ms = options.base_fetch_ms;
    }
    return start_syncer(options.home, sync_options, interval_ms, () => {});
}

function start_github_poller(
    options: DaemonOptions,
    poll_options: PollOptions,
    log: (line: string) => void,
): Poller | null {
    const seconds = options.poll_seconds ?? POLL_SECONDS_DEFAULT;
    if (seconds === 0) {
        return null;
    }
    return start_poller(
        options.home,
        poll_options,
        seconds * 1000,
        (report) => {
            for (const failure of report.errors) {
                log(`poll ${failure.dir}: ${failure.error}`);
            }
            for (const { dir, transition } of report.transitions) {
                log(`poll ${dir}: ${transition.from} → ${transition.to}`);
            }
        },
    );
}

/** What one poll round needs: the read-only `gh`, the notifier and the Slack client. */
function poll_options_for(
    ctx: ActionContext,
    notify: Notifier,
    log: (line: string) => void,
): PollOptions {
    return {
        gh: ctx.gh,
        notify,
        cwd: ctx.cwd,
        log,
        slack: (summary) => actions.slack_of(ctx, summary),
        found: new_found_state(),
    };
}

function listen(app: Hono, hostname: string, port: number): Promise<Server> {
    return new Promise((resolve) => {
        const server = serve({ fetch: app.fetch, hostname, port }, () => {
            resolve(server as Server);
        });
    });
}

/** The count of open `/events` sockets that the desktop app's main process holds. */
interface DesktopClients {
    count: number;
}

/** Upper bound on the bytes that wait for one `/events` client to read them. */
const SOCKET_BUFFER_BYTES_MAX = 32 * 1024 * 1024;

/**
 * Upgrades requests for `EVENTS_PATH` and the terminal sockets. Both use `gate_request`.
 * A refused upgrade is `HTTP/1.1 403` and the sentence, then the socket closes. A socket
 * opened with `?client=desktop` counts in `desktop` until it closes, so a notification
 * skips the `osascript` banner meanwhile. Any other path is a 404.
 */
interface TerminalUpgrade {
    terminals: TerminalHost;
    port: () => number;
    ui_origins: readonly string[];
    refusals: RefusalLog;
}

interface EventSockets extends WebSocketServer {
    terminal_sockets: WebSocketServer;
}

function attach_events_socket(
    server: Server,
    bus: EventBus,
    desktop: DesktopClients,
    log: (line: string) => void,
    terminal: TerminalUpgrade,
): EventSockets {
    const sockets = new WebSocketServer({ noServer: true });
    const terminal_sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
        const path = new URL(request.url ?? "/", "http://localhost").pathname;
        const gate = gate_request({
            method: "GET",
            path,
            origin: header_one(request.headers["origin"]),
            host: header_one(request.headers["host"]),
            referer: header_one(request.headers["referer"]),
            content_type: undefined,
            sec_fetch_site: header_one(request.headers["sec-fetch-site"]),
            port: terminal.port(),
            extra_origins: terminal.ui_origins,
            require_json: false,
        });
        if (!gate.ok) {
            log_refusal(log, terminal.refusals, gate.log_key, gate.error);
            refuse_upgrade(socket, gate.error);
            return;
        }
        const shell = terminal_socket_path(path);
        if (shell !== null) {
            upgrade_terminal(request, socket, head, shell, terminal, terminal_sockets);
            return;
        }
        if (path !== EVENTS_PATH) {
            socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
            socket.destroy();
            return;
        }
        sockets.handleUpgrade(request, socket, head, (client) => {
            sockets.emit("connection", client, request);
        });
    });
    sockets.on("connection", (client: WebSocket, request: IncomingMessage) => {
        const unsubscribe = bus.subscribe((event) => {
            // An agent event without a number is not for the chat (`AgentEventEvent`).
            if (event.type === "agent.event" && event.seq === undefined) {
                return;
            }
            if (client.readyState !== client.OPEN) {
                return;
            }
            if (client.bufferedAmount > SOCKET_BUFFER_BYTES_MAX) {
                // A client that does not read would grow the daemon's memory without bound.
                // Closed, it reconnects and takes the transcript again.
                log(`ws client is ${client.bufferedAmount} bytes behind; closing it`);
                client.close(1013, "too far behind");
                return;
            }
            client.send(JSON.stringify(event));
        });
        const query = new URL(request.url ?? "/", "http://localhost").searchParams;
        const is_desktop = query.get(EVENTS_CLIENT_PARAM) === EVENTS_CLIENT_DESKTOP;
        if (is_desktop) {
            desktop.count += 1;
        }
        client.on("close", () => {
            unsubscribe();
            if (is_desktop) {
                desktop.count -= 1;
                assert.ok(desktop.count >= 0, "desktop client count went negative");
            }
        });
        client.on("error", (error) => log(`ws client error: ${error.message}`));
    });
    return Object.assign(sockets, { terminal_sockets });
}

function header_one(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/** Echoes a named page origin. Never `*`, and never credentials. */
function cors_headers(c: Context, origin: string | undefined): void {
    if (origin === undefined) {
        return;
    }
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
    c.header("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
}

function log_refusal(
    log: (line: string) => void,
    refusals: RefusalLog,
    key: string | undefined,
    sentence: string,
): void {
    if (key === undefined) {
        return;
    }
    const line = refusals.note(key, sentence);
    if (line !== null) {
        log(line);
    }
}

/** `HTTP/1.1 403` and the sentence, then the socket closes. The body is not a request. */
function refuse_upgrade(socket: Duplex, sentence: string): void {
    const body = Buffer.from(sentence);
    const head = [
        "HTTP/1.1 403 Forbidden",
        "Content-Type: text/plain; charset=utf-8",
        `Content-Length: ${body.length}`,
        "Connection: close",
        "",
        "",
    ].join("\r\n");
    socket.write(head);
    socket.write(body);
    socket.destroy();
}

/** The gate already ran. A missing id is a 404; the pty is not touched before that. */
function upgrade_terminal(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    shell: { dir: string; id: string },
    terminal: TerminalUpgrade,
    sockets: WebSocketServer,
): void {
    if (!terminal.terminals.has(shell.dir, shell.id)) {
        const missing = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\n\r\n";
        socket.write(`${missing}No terminal with that id.`);
        socket.destroy();
        return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
        terminal.terminals.attach(shell.dir, shell.id, client);
    });
}

/** The session's title from `session.yaml`, live or archived; the directory name without one. */
function session_title(home: SpinnerHome, dir: string): string {
    const live = read_session(home, dir);
    if (live.ok) {
        return live.summary.session.title;
    }
    const archived = join(home.archive, dir, "session.yaml");
    if (existsSync(archived)) {
        try {
            const parsed = parse(readFileSync(archived, "utf8")) as { title?: unknown };
            if (typeof parsed.title === "string" && parsed.title.length > 0) {
                return parsed.title;
            }
        } catch {
            // An unreadable archived file: the directory name stands in.
        }
    }
    return dir;
}

/** `?lines=` of the stack logs route: 1 to `STACK_LOGS_LINES_MAX`, default 100. */
function parse_lines(text: string | undefined): number | string {
    if (text === undefined || text === "") {
        return STACK_LOGS_LINES_DEFAULT;
    }
    const value = Number(text);
    if (!Number.isInteger(value) || value < 1 || value > STACK_LOGS_LINES_MAX) {
        return `\`lines\` must be an integer from 1 to ${STACK_LOGS_LINES_MAX}`;
    }
    return value;
}

/** The parsed JSON body, `undefined` for an empty body, or `null` for unparsable text. */
async function json_body(c: Context): Promise<unknown> {
    return parse_json_text(await c.req.text());
}

/** The parsed JSON, `undefined` for an empty body, null for one that does not parse. */
function parse_json_text(text: string): unknown {
    if (text.trim().length === 0) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

/** Sets the session's own limit and, when that lifts a pause, resumes deliveries. */
async function spend_limit(c: Context, deps: AppDeps): Promise<Response> {
    if (deps.spend === undefined) {
        return c.json(error_body("the spending limit is not available"), 503);
    }
    const parsed = parse_spend_limit(await json_body(c));
    if (typeof parsed === "string") {
        return c.json(error_body(parsed), 400);
    }
    const dir = c.req.param("dir");
    if (dir === undefined || dir.length === 0) {
        return c.json(error_body("missing session"), 400);
    }
    const result = deps.spend.set_limit(dir, parsed.limit_usd);
    if (typeof result === "string") {
        const status = result.startsWith("no session") ? 404 : 400;
        return c.json(error_body(result), status);
    }
    const body: SessionResponse = { session: deps.view(result) };
    return c.json(body);
}

function must_wakes(wakes: WakeChecker | null): WakeChecker {
    assert.ok(wakes !== null, "wakes are started with the daemon");
    return wakes;
}

function must_waits(waits: OperatorWait | null): OperatorWait {
    assert.ok(waits !== null, "the operator-wait watch is started with the daemon");
    return waits;
}

function session_activity(
    agents: AgentManager,
    wakes: WakeChecker | null,
    dir: string,
): Record<string, AgentActivity> {
    const live = agents.activity(dir);
    const next = wakes?.next_of(dir) ?? {};
    for (const [name, wake] of Object.entries(next)) {
        if (live[name] === undefined) {
            live[name] = {
                kind: "waiting",
                since: wake.at,
                wake_note: wake.note,
                wake_at: wake.at,
            };
        }
    }
    return live;
}

async function deliver_wake(
    agents: AgentManager,
    spend: SpendGate | null,
    dir: string,
    name: string,
    text: string,
): Promise<"turn" | "queued" | "held"> {
    if (spend?.blocks_wake(dir)) {
        return "held";
    }
    if (agents.is_busy(dir, name)) {
        return "queued";
    }
    const how = await agents.deliver_notice(dir, name, text);
    return how === "queued" ? "held" : "turn";
}

function error_body(error: string): ErrorResponse {
    return { error };
}

function describe_error(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export type { SessionView };
