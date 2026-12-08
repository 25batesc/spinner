// Canned data for the fixture server. It uses the real protocol types, so a change to
// `@spinner/protocol` that breaks the fixture also breaks `pnpm --filter ui typecheck`.
import {
    ID_ADDRESS_TEXT,
    session_hosts,
    short_name_from_title,
    shown_address,
    type BoardView,
    type ChangeView,
    type MachineUsage,
    type PrFacts,
    type ProjectDetailResponse,
    type ProjectSummary,
    type ProjectView,
    type ServiceStatus,
    type ServiceUsage,
    type ServiceView,
    type Session,
    type SessionLibrary,
    type SessionSetup,
    type SessionView,
    type StackUsage,
    type StackView,
} from "@spinner/protocol";

import { WAITING_QUESTION } from "./chat.ts";
import { sessionCost } from "./costs.ts";
import { FIXTURE_SITE_TOKEN } from "./files.ts";
import {
    crowdGoldfish,
    fixtureGoldfish,
    SUBAGENTS_SESSION_DIR,
    subagentsDemoGoldfish,
} from "./goldfish.ts";
import { fixturePort } from "./port.ts";

export const FIXTURE_PORT = fixturePort(process.env);

const SAMPLE: ProjectView = {
    name: "sample-stack",
    path: "/home/fixture/spinner/examples/sample-stack/spinner.yaml",
    source: "examples",
    repos: ["web", "api"],
    services: ["web", "api"],
    repo_bases: [{ key: "web", base: "main" }, { key: "api", base: "main" }],
    preview_services: ["web", "api"],
};

const WEBSHOP: ProjectView = {
    name: "webshop",
    path: "/home/fixture/.spinner/projects/webshop/spinner.yaml",
    source: "home",
    repos: ["web", "api"],
    services: ["web", "api"],
    repo_bases: [{ key: "web", base: "main" }, { key: "api", base: "develop" }],
    preview_services: ["web", "api"],
};

const ARCADE: ProjectView = {
    name: "arcade",
    path: "/home/fixture/.spinner/projects/arcade/spinner.yaml",
    source: "home",
    repos: ["game"],
    services: ["web"],
    repo_bases: [{ key: "game", base: "main" }],
    preview_services: ["web"],
};

const ATLAS: ProjectView = {
    name: "atlas",
    path: "/home/fixture/.spinner/projects/atlas/spinner.yaml",
    source: "home",
    repos: ["web", "api", "worker"],
    services: ["web", "api", "worker"],
    repo_bases: [
        { key: "web", base: "main" },
        { key: "api", base: "develop" },
        { key: "worker", base: "main" },
    ],
    preview_services: ["web"],
};

const NOTES: ProjectView = {
    name: "notes",
    path: "/home/fixture/.spinner/projects/notes/spinner.yaml",
    source: "home",
    repos: ["notes"],
    services: [],
    repo_bases: [{ key: "notes", base: "main" }],
    preview_services: [],
};

const RELAY: ProjectView = {
    name: "relay",
    path: "/home/fixture/.spinner/projects/relay/spinner.yaml",
    source: "local",
    repos: ["relay"],
    services: ["relay"],
    repo_bases: [{ key: "relay", base: "main" }],
    preview_services: [],
};

export const PROJECTS: ProjectView[] = [SAMPLE, WEBSHOP, ARCADE, ATLAS, NOTES, RELAY];

/** A project of the fixture: its `GET /projects/:name` without the sessions, which are live. */
export type FixtureProject = Omit<ProjectDetailResponse, "sessions">;

/** The `GET /projects/help` example, as the daemon's `PROJECT_EXAMPLE` starts. */
export const PROJECT_EXAMPLE_TEXT = [
    "name: my-game",
    "base: main",
    "",
    "repos:",
    "  game:",
    "    path: ~/code/my-game",
    "    base: main",
    "",
    "services:",
    "  web:",
    "    repo: game",
    "    runtime: host",
    "    command: python3 -m http.server ${PORT}",
    "    host: web",
    "    healthcheck: GET /",
    "",
].join("\n");

const NO_PIPELINE: ProjectSummary["pipeline"] = {
    write_repos: [], bot_logins: [], merge_queue: "none", approval_check: null,
    slack_channel: null, slack_post: "confirm",
};

/** A host service on `repo` with a preview at `host`, as most fixture specs have. */
function hostService(name: string, repo: string, command: string) {
    return {
        name, runtime: "host" as const, repo, command, image: null, host: name, port: null,
        healthcheck: "GET /", preview: "frame" as const, depends_on: [],
    };
}

/** A container service on `repo`, reachable at `host` = its name. */
function containerService(name: string, repo: string, image: string, port: number) {
    return {
        name, runtime: "container" as const, repo, command: null, image, host: name, port,
        healthcheck: "GET /health", preview: "frame" as const, depends_on: [],
    };
}

/** What `create_project` would make of a spec text in the fixture: one repo, no service. */
export function fixtureProject(view: ProjectView, spec: string): FixtureProject {
    return {
        project: view, spec, writable: true, linked: false,
        summary: { base: "main", repos: [], services: [], database: null, pipeline: NO_PIPELINE },
    };
}

/** The three projects: an example (read-only), a linked one, and one the daemon holds. */
export function initialProjects(): FixtureProject[] {
    return [
        {
            project: SAMPLE,
            spec: "name: sample-stack\nbase: main\nrepos:\n  web: { path: ../.. }\n",
            writable: false,
            linked: false,
            summary: {
                base: "main",
                repos: [
                    { key: "web", path: "../..", absolute: "/home/fixture/spinner", base: "main",
                      git: true },
                    { key: "api", path: "../..", absolute: "/home/fixture/spinner", base: "main",
                      git: true },
                ],
                services: [
                    containerService("web", "web", "spinner/sample-web-dev", 3000),
                    containerService("api", "api", "spinner/sample-api-dev", 3000),
                ],
                database: { mode: "template", server: "spinner-postgres", template: "sample_seed" },
                pipeline: NO_PIPELINE,
            },
        },
        {
            project: WEBSHOP,
            spec: [
                "name: webshop", "base: main", "repos:", "  web: { path: ~/code/web }",
                "  api: { path: ~/code/api }", "services:", "  web:", "    repo: web",
                "    runtime: host", "    command: pnpm dev --port ${PORT}", "    host: web",
                "  api:", "    repo: api", "    runtime: host",
                "    command: uvicorn app:app --port ${PORT}", "    host: api",
                "pipeline:", "  github: { write_repos: [acme/web, acme/api], merge_queue: github }",
                "library: { repo: web, path: docs }",
                "",
            ].join("\n"),
            writable: true,
            linked: true,
            summary: {
                base: "main",
                repos: [
                    { key: "web", path: "~/code/web", absolute: "/home/fixture/code/web",
                      base: "main", git: true },
                    { key: "api", path: "~/code/api", absolute: "/home/fixture/code/api",
                      base: "main", git: false },
                ],
                services: [
                    hostService("web", "web", "pnpm dev --port ${PORT}"),
                    hostService("api", "api", "uvicorn app:app --port ${PORT}"),
                ],
                database: null,
                pipeline: {
                    ...NO_PIPELINE, write_repos: ["acme/web", "acme/api"],
                    merge_queue: "github", slack_channel: "#webshop",
                },
                library: { repo: "web", path: "docs" },
            },
        },
        {
            ...fixtureProject(ARCADE, PROJECT_EXAMPLE_TEXT.replace("my-game", "arcade")),
            summary: {
                base: "main",
                repos: [{ key: "game", path: "~/code/arcade",
                          absolute: "/home/fixture/code/arcade", base: "main", git: true }],
                services: [hostService("web", "game", "python3 -m http.server ${PORT}")],
                database: null,
                pipeline: NO_PIPELINE,
            },
        },
        {
            project: ATLAS,
            spec: "name: atlas\nbase: main\nlibrary: private\n",
            writable: true,
            linked: false,
            summary: {
                base: "main",
                repos: [
                    {
                        key: "web", path: "~/code/atlas-web",
                        absolute: "/home/fixture/code/atlas-web", base: "main", git: true,
                    },
                    {
                        key: "api", path: "~/code/atlas-api",
                        absolute: "/home/fixture/code/atlas-api", base: "develop", git: true,
                    },
                    { key: "worker", path: "~/code/atlas-worker",
                      absolute: "/home/fixture/code/atlas-worker", base: "main", git: true },
                ],
                services: [
                    hostService("web", "web", "pnpm dev"),
                    containerService("api", "api", "spinner/atlas-api", 4000),
                    {
                        name: "worker", runtime: "container", repo: "worker", command: null,
                        image: "spinner/atlas-worker", host: null, port: null,
                        healthcheck: null, preview: "frame", depends_on: ["api"],
                    },
                ],
                database: null,
                pipeline: { ...NO_PIPELINE, slack_channel: "#atlas" },
                library: { repo: null, path: "" },
            },
        },
        {
            project: NOTES,
            spec: [
                "name: notes", "base: main", "repos:", "  notes:",
                "    path: ~/code/notes", "services: {}", "",
            ].join("\n"),
            writable: true,
            linked: false,
            summary: {
                base: "main",
                repos: [{
                    key: "notes", path: "~/code/notes",
                    absolute: "/home/fixture/code/notes", base: "main", git: true,
                }],
                services: [],
                database: null,
                pipeline: NO_PIPELINE,
            },
        },
        {
            project: RELAY,
            spec: "name: relay\nbase: main\n",
            writable: true,
            linked: true,
            summary: {
                base: "main",
                repos: [{ key: "relay", path: "~/code/relay", absolute: "/home/fixture/code/relay",
                         base: "main", git: true }],
                services: [{
                    name: "relay", runtime: "container", repo: "relay", command: null,
                    image: "spinner/relay", host: null, port: 8080, healthcheck: null,
                    preview: "frame", depends_on: [],
                }],
                database: null,
                pipeline: NO_PIPELINE,
            },
        },
    ];
}

export function session(
    partial: Partial<Session> & Pick<Session, "id" | "slug" | "title">,
): Session {
    return {
        version: 1,
        created: "2026-10-26T17:15:00Z",
        stage: "building",
        needs_human: null,
        branch: `spinner/${partial.id}`,
        base: "main",
        repos: {},
        stack: { state: "none" },
        agents: {},
        pipeline: { slack_post: null },
        ...partial,
    };
}

export function pr(number: number, repo: string, partial: Partial<PrFacts> = {}): PrFacts {
    return {
        repo,
        number,
        url: `https://github.com/example/${repo}/pull/${number}`,
        author: "operator",
        state: "open",
        head: "a1b2c3d",
        checks: "green",
        approval_check: "pending",
        approvals: { required: ["peer"], peer: [], owner: false },
        threads: { bots_open: 0, humans_open: 2, resolved: 1 },
        review: "none",
        bot_reviewed_head: null,
        queue: "none",
        last_activity: "2026-10-26T17:40:00Z",
        ...partial,
    };
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** Made-up samples: a host process, a container with a limit, a container without one. */
export function serviceUsages(status: ServiceStatus): Record<string, ServiceUsage | null> {
    if (status !== "healthy") {
        return { web: null, api: null, db: null };
    }
    return {
        web: { cpu_pct: 3.2, mem_bytes: 180 * MB, pid: 44823 },
        api: {
            cpu_pct: 14.4, mem_bytes: 412 * MB, mem_limit_bytes: 2 * GB,
            net_rx_bytes: 12 * 1024, net_tx_bytes: 3.4 * MB, block_read_bytes: 0,
            block_write_bytes: 1.2 * MB, container: "9f3c2a1b7d6e4f5a",
        },
        db: {
            cpu_pct: 1.1, mem_bytes: 640 * MB, net_rx_bytes: 800 * 1024, net_tx_bytes: 2 * MB,
            block_read_bytes: 40 * MB, block_write_bytes: 96 * MB, container: "c1d2e3f4a5b6c7d8",
        },
    };
}

/** The stack's sum over `serviceUsages`, or null when the stack is not up. */
export function stackUsage(status: ServiceStatus): StackUsage | null {
    if (status !== "healthy") {
        return null;
    }
    const usages = Object.values(serviceUsages(status)).filter((u) => u !== null);
    return {
        cpu_pct: usages.reduce((sum, u) => sum + u.cpu_pct, 0),
        mem_bytes: usages.reduce((sum, u) => sum + u.mem_bytes, 0),
        sampled: new Date().toISOString(),
    };
}

/** The fixture machine: 32 GB with 22.2 GB free, so the context bar is not red. */
export function machineUsage(stacksUp: number, sessionsBytes: number): MachineUsage {
    return {
        mem_total_bytes: 32 * GB, mem_free_bytes: 22.2 * GB, cpu_count: 10, load_1m: 2.3,
        stacks_up: stacksUp, mem_sessions_bytes: sessionsBytes,
    };
}

export function serviceViews(id: string, status: ServiceStatus): ServiceView[] {
    const url = (host: string) => `http://${host}.${id}.localhost:${FIXTURE_PORT}`;
    const usage = serviceUsages(status);
    // `web` keeps its login in cookies (`preview: top-level`), the case the desktop app exists for.
    return [
        { name: "web", where: "host", status, host: `web.${id}.localhost`, url: url("web"),
          process: null, preview: "top-level", usage: usage["web"] ?? null },
        { name: "api", where: "container", status, host: `api.${id}.localhost`, url: url("api"),
          process: null, preview: "frame", usage: usage["api"] ?? null },
        { name: "db", where: "container", status, host: null, url: null, process: null,
          preview: "frame", usage: usage["db"] ?? null },
    ];
}

const STACK_STATUS = { up: "healthy", starting: "starting", down: "stopped" } as const;

export function stackView(id: string, state: "none" | keyof typeof STACK_STATUS): StackView {
    if (state === "none") {
        return {
            state, project: null, database: null, services: [], observed: null, last_job: null,
        };
    }
    return {
        state,
        project: `spinner-${id}`,
        database: `spinner_${id}`,
        services: serviceViews(id, STACK_STATUS[state]),
        observed: new Date().toISOString(),
        last_job: null,
        usage: stackUsage(STACK_STATUS[state]),
    };
}

/** The fixture's project whose stack spec writes `${SESSION_ID}.localhost`, until its fix. */
export const ID_ADDRESS_PROJECT = "arcade";

/**
 * The session and its stack with the addresses the daemon gives: a session with a stack has
 * a short name from its title, and its services show the address with it. A stack that
 * comes with `shown_address: "id"` is one whose stack spec writes the id: it keeps that.
 */
function withAddresses(base: Session, stack: StackView): { base: Session; stack: StackView } {
    if (stack.services.length === 0) {
        return { base, stack };
    }
    const short_name = base.short_name
        ?? short_name_from_title(base.title, base.project, base.id);
    const named: Session = { ...base, short_name };
    const env = stack.shown_address === "id" ? { API_URL: `http://api.${ID_ADDRESS_TEXT}` } : {};
    const spec = { services: { web: { env } } };
    const parts = session_hosts(named, spec);
    const services = stack.services.map((service) => {
        if (service.host === null || service.url === null) {
            return service;
        }
        const label = service.host.split(".")[0] ?? service.name;
        const [host = service.host, ...other_hosts] = parts.map((part) => `${label}.${part}`);
        return { ...service, host, other_hosts, url: service.url.replace(service.host, host) };
    });
    return {
        base: named,
        stack: { ...stack, services, shown_address: shown_address(named, spec) },
    };
}

function fixtureSessionLibrary(base: Session): SessionLibrary | undefined {
    if (base.project === "webshop") {
        const worktree = base.repos?.["web"]?.worktree;
        return worktree !== undefined
            ? { repo: "web", path: "docs", source: "worktree", agent_path: `${worktree}/docs` }
            : { repo: "web", path: "docs", source: "main", agent_path: null };
    }
    if (base.project === "atlas") {
        return {
            repo: null,
            path: "",
            source: "private",
            agent_path: "/home/fixture/.spinner/library/atlas",
        };
    }
    return undefined;
}

export function view(
    dir: string,
    session_: Session,
    stack_: StackView,
    prs: PrFacts[] = [],
    agentsRunning: string[] = [],
): SessionView {
    const { base, stack } = withAddresses(session_, stack_);
    const board: BoardView | null =
        prs.length === 0
            ? null
            : { stage: base.stage, needs_human: base.needs_human, stale: false, prs };
    const library = fixtureSessionLibrary(base);
    return {
        summary: { dir, path: `/home/fixture/.spinner/sessions/${dir}`, session: base },
        board,
        stack,
        agents_running: agentsRunning,
        cost: sessionCost(base),
        changes: fixtureChanges(base, prs),
        files_site_token: FIXTURE_SITE_TOKEN,
        ...(library === undefined ? {} : { library }),
    };
}

/**
 * The changes of a fixture session (docs/designs/talk-change-ship.md, 2.8): its one current
 * change from its PRs; for the session with several open PRs, a closed and a merged change,
 * a change whose CI is red, one in review and one without a pull request before it, so the
 * PR table, the PR chip, the card's `+n` and the PRs view have every kind of row to show.
 */
export function fixtureChanges(base: Session, prs: PrFacts[]): ChangeView[] {
    const open = prs.filter((pr) => pr.state === "open" || pr.state === "draft");
    let state: ChangeView["state"] = "empty";
    if (prs.length > 0 && open.length === 0) {
        state = "merged";
    } else if (open.some((pr) => pr.checks === "red")) {
        state = "fixing CI";
    } else if (open.some((pr) => pr.threads.bots_open + pr.threads.humans_open > 0)) {
        state = "answering review";
    } else if (open.length > 0) {
        state = base.stage === "approving" ? "ready to merge" : "PR open";
    } else if (Object.values(base.repos ?? {}).some((repo) => repo.changed)) {
        state = "building";
    }
    const current: ChangeView = {
        id: open.length > 1 ? "c3" : "c1", title: base.title, branch: base.branch,
        current: true, state, stage: base.stage, needs_human: base.needs_human, prs,
        on: null, started: base.created, ended: null,
        posted: base.pipeline?.slack_post ?? null,
    };
    if (open.length <= 1) {
        return [current];
    }
    // Open rows read as recent; the finished ones stay in September so the fold is older.
    const fresh = [
        FIXTURE_PARKED_CHANGE, FIXTURE_REVIEW_CHANGE, FIXTURE_VERIFY_CHANGE,
        FIXTURE_DRAFT_CHANGE, current,
    ].map((change, index) => ({
        ...change,
        prs: change.prs.map((pr) => ({
            ...pr,
            last_activity: new Date(Date.now() - (index + 1) * 17 * 60_000).toISOString(),
        })),
    }));
    return [
        FIXTURE_CLOSED_CHANGE, FIXTURE_MERGED_CHANGE, ...finishedFixtures(), ...fresh,
    ];
}

/** Finished changes past the ten the fold shows first, so `show all` has a rest. */
function finishedFixtures(): ChangeView[] {
    return Array.from({ length: 12 }, (_, index) => {
        const day = String(20 - index).padStart(2, "0");
        const closed = index % 4 === 0;
        const repo = index % 2 === 0 ? "api" : "web";
        return {
            id: `f${index}`,
            title: `Earlier refund change ${index + 1}: the quiet finished line`,
            branch: `feat/old-${index}`,
            current: false,
            state: closed ? "closed" : "merged",
            stage: "merged",
            needs_human: null,
            on: null,
            started: `2026-09-${day}T09:00:00Z`,
            ended: `2026-09-${day}T18:00:00Z`,
            posted: null,
            prs: [{
                repo, number: 40 + index,
                url: `https://github.com/example/${repo}/pull/${40 + index}`,
                state: closed ? "closed" : "merged",
                title: `Earlier refund change ${index + 1}: the quiet finished line`,
                last_activity: `2026-09-${day}T18:00:00Z`,
                diff: { files: 1, additions: 10 + index, deletions: index },
            }],
        };
    });
}

/** A change that needs the operator to try it, so the row's button is `test locally`. */
const FIXTURE_VERIFY_CHANGE: ChangeView = {
    id: "c6", title: "Check the refund form on the stack",
    branch: "feat/refund-form-check", current: false, state: "PR open", stage: "verifying",
    needs_human: "verify locally (web#90)", on: null,
    started: "2026-10-25T09:00:00Z", ended: null, posted: null,
    prs: [{
        repo: "web", number: 90, url: "https://github.com/example/web/pull/90", state: "open",
        title: "Check the refund form on the stack", author: "operator", head: "aabbccd",
        checks: "green", review: "none",
        approvals: { required: ["peer"], peer: [], owner: false },
        threads: { bots_open: 0, humans_open: 0, resolved: 0 },
        last_activity: "2026-10-26T17:45:00Z",
        diff: { files: 2, additions: 40, deletions: 3 },
    }],
};

/** A finished change: its one pull request closed unmerged. */
export const FIXTURE_CLOSED_CHANGE: ChangeView = {
    id: "c0", title: "Refund by bank transfer", branch: "feat/refund-transfer",
    current: false, state: "closed", stage: "merged", needs_human: null, on: null,
    started: "2026-10-08T09:00:00Z", ended: "2026-10-10T11:00:00Z", posted: null,
    prs: [{
        repo: "api", number: 58, url: "https://github.com/example/api/pull/58", state: "closed",
        title: "Refund by bank transfer", author: "operator", head: "1a2b3c4d5e6f7a8b",
        checks: "green", review: "none", queue: "none",
        threads: { bots_open: 0, humans_open: 0, resolved: 1 },
        last_activity: "2026-10-10T11:00:00Z",
        diff: { files: 5, additions: 140, deletions: 22 },
    }],
};

/** A finished change: its one pull request merged. */
export const FIXTURE_MERGED_CHANGE: ChangeView = {
    id: "c1", title: "Refund reasons list", branch: "feat/refund-reasons",
    current: false, state: "merged", stage: "merged", needs_human: null, on: null,
    started: "2026-10-12T09:00:00Z", ended: "2026-10-14T16:30:00Z",
    posted: "https://slack.example/archives/C0FIXTURE/p0",
    prs: [{
        repo: "api", number: 64, url: "https://github.com/example/api/pull/64", state: "merged",
        title: "Refund reasons list", author: "operator", head: "9e8d7c6b5a4f3e2d",
        checks: "green", review: "approved", queue: "none",
        approvals: { required: ["peer"], peer: ["sam"], owner: false },
        threads: { bots_open: 0, humans_open: 0, resolved: 4 },
        last_activity: "2026-10-14T16:30:00Z",
        diff: { files: 3, additions: 58, deletions: 9 },
    }],
};

/** A change that is not checked out: one open pull request whose CI is red. */
export const FIXTURE_PARKED_CHANGE: ChangeView = {
    id: "c2", title: "Export button label", branch: "feat/export-button-label",
    current: false, state: "fixing CI", stage: "fixing", needs_human: null, on: null,
    started: "2026-10-19T09:00:00Z", ended: null, posted: null,
    prs: [{
        repo: "web", number: 77, url: "https://github.com/example/web/pull/77", state: "open",
        title: "Export button label", author: "operator", head: "4f5e6d7c8b9a0b1c",
        checks: "red", checks_failing: ["e2e (chromium)", "lint"], review: "none",
        approvals: { required: ["peer"], peer: [], owner: false }, approval_check: "pending",
        bot_reviewed_head: "4f5e6d7c8b9a0b1c", queue: "none",
        threads: { bots_open: 0, humans_open: 0, resolved: 2 },
        last_activity: "2026-10-26T17:20:00Z",
        diff: { files: 2, additions: 12, deletions: 4 },
    }],
};

/** A change that is not checked out, in review: one open pull request, CI still running. */
export const FIXTURE_REVIEW_CHANGE: ChangeView = {
    id: "c4", title: "Show the refund reason on the order history page and in the receipt email",
    branch: "feat/refund-reason-history", current: false, state: "in review",
    stage: "peer-review", needs_human: null, on: "c1",
    started: "2026-10-21T09:00:00Z", ended: null,
    posted: "https://slack.example/archives/C0FIXTURE/p1",
    prs: [{
        repo: "web", number: 81, url: "https://github.com/example/web/pull/81", state: "open",
        title: "Show the refund reason on the order history page and in the receipt email",
        author: "operator", head: "7c6b5a4f3e2d1c0b", checks: "pending", review: "none",
        approvals: { required: ["peer"], peer: [], owner: false }, approval_check: "pending",
        bot_reviewed_head: null, queue: "none",
        threads: { bots_open: 0, humans_open: 0, resolved: 0 },
        last_activity: "2026-10-26T17:30:00Z",
        diff: { files: 23, additions: 1984, deletions: 290 },
    }],
};

/** A change that is not checked out, with commits and no pull request yet. */
export const FIXTURE_DRAFT_CHANGE: ChangeView = {
    id: "c5", title: "Refund audit log", branch: "feat/refund-audit-log", current: false,
    state: "building", stage: "building", needs_human: null, on: null,
    started: "2026-10-24T09:00:00Z", ended: null, posted: null, prs: [],
};

/** The window every fixture model has: 1M tokens, as the Opus and Sonnet models of pi. */
export const FIXTURE_CONTEXT_WINDOW = 1_000_000;

/**
 * The view with a context figure per agent (dogfood row 45), as the daemon reads it from the
 * agent's last assistant message: `pct` of the fixture window, or null for an unknown one.
 * An agent the record does not name keeps the figure it had.
 */
export function withContext(
    current: SessionView,
    figures: Readonly<Record<string, number | null>>,
): SessionView {
    const cost = current.cost;
    if (cost === undefined) {
        return current;
    }
    const agents = { ...cost.agents };
    for (const [name, pct] of Object.entries(figures)) {
        const agent = agents[name];
        if (agent === undefined) {
            continue;
        }
        const context = pct === null ? null : {
            tokens: Math.floor((FIXTURE_CONTEXT_WINDOW * pct) / 100),
            window: FIXTURE_CONTEXT_WINDOW,
            pct,
        };
        agents[name] = { ...agent, context };
    }
    return { ...current, cost: { ...cost, agents } };
}

/** Extra sessions so the card list, the filter and the sort can be judged. */
export function chromeSessions(): SessionView[] {
    const ago = (iso: string, title: string, id: string, slug: string) =>
        session({
            id, slug, title, created: iso, last_interaction: iso,
            branch: `feat/${slug}`, stage: "planned",
        });
    const rows: SessionView[] = [
        view("s220-maze", ago("2026-11-30T11:57:00Z", "Maze robot RL demo", "s220", "maze"),
            stackView("s220", "up")),
        view("s221-platform", session({
            id: "s221", slug: "platform", title: "Platformer game kit",
            created: "2026-11-30T07:00:00Z", last_interaction: "2026-11-30T07:00:00Z",
            branch: "feat/platform", stage: "peer-review",
            needs_human: "verify locally (game#1)",
            agents: { lead: { harness: "rpc", model: "m", process: "running" } },
        }), stackView("s221", "up"), [pr(1, "game", { title: "Game kit" })]),
        view("s222-rates", session({
            id: "s222", slug: "rates", title: "Shipping rates: the carrier maximum",
            created: "2026-11-30T06:00:00Z", last_interaction: "2026-11-30T06:00:00Z",
            branch: "feat/rates-carrier-max",
            needs_human: "verify locally (backend#6198)",
            repos: { backend: { path: "~/code/backend", changed: true } },
        }), stackView("s222", "down"), [
            pr(6198, "backend", { title: "Carrier maximum", checks: "red" }),
        ]),
        view(
            "s223-apps",
            ago("2026-11-22T12:00:00Z", "Search into apps/api", "s223", "apps"),
            stackView("s223", "down"),
        ),
        view(
            "s224-voxel",
            ago("2026-11-16T12:00:00Z", "Voxel terrain demo", "s224", "voxel"),
            stackView("s224", "none"),
        ),
        view(
            "s225-agents",
            ago("2026-11-12T12:00:00Z", "Agents view redesign", "s225", "agents"),
            stackView("s225", "none"),
        ),
        view(
            "s226-preview",
            ago("2026-11-10T12:00:00Z", "Preview comments", "s226", "preview"),
            stackView("s226", "down"),
        ),
        view(
            "s227-research",
            session({
                id: "s227",
                slug: "research",
                title: "Payment provider APIs",
                project: "atlas",
                created: "2026-11-02T12:00:00Z",
                last_interaction: "2026-11-02T12:00:00Z",
                branch: "feat/research",
                stage: "planned",
                agents: {
                    lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
                },
            }),
            stackView("s227", "none"),
            [],
            ["lead"],
        ),
        view("s228-memo", session({
            id: "s228", slug: "memo", title: "Parallel memo and deck generation",
            created: "2026-11-01T12:00:00Z", last_interaction: "2026-11-01T12:00:00Z",
            branch: "feat/memo", stage: "planned",
        }), { ...stackView("s228", "down"), state: "failed" }),
        view("s229-dogfood", session({
            id: "s229", slug: "dogfood", title: "Spinner dogfood fixes",
            created: "2026-10-20T12:00:00Z", last_interaction: "2026-10-20T12:00:00Z",
            branch: "feat/dogfood", stage: "merged",
        }), stackView("s229", "down"), [pr(4, "web", { state: "merged", title: "Dogfood" })]),
    ];
    return rows.map((item, index) => ({
        ...item,
        cost: {
            usd: [22.32, 8.92, 2032.31, 12.22, 33.84, 28.56, 20.52, 1.45, 12.91, 390.71][index]
                ?? 0,
            tokens_in: 1000, tokens_out: 100, agents: {},
        },
    }));
}

export function initialSessions(): SessionView[] {
    const refund = session({
        id: "s17",
        slug: "refund-flow",
        title: "Refund flow",
        project: "webshop",
        stage: "peer-review",
        needs_human: "Approve the refund copy in PR #412",
        branch: "feat/eng-2688-refund",
        pipeline: { slack_post: "https://slack.example/archives/C0FIXTURE/p1" },
        repos: {
            web: {
                path: "~/code/web",
                worktree: "repos/web",
                changed: true,
                sync: {
                    dirty: 0,
                    ahead: 0,
                    behind: 0,
                    upstream: true,
                    commits: 2,
                    error: null,
                    base: "main",
                    base_behind: 3,
                    library_behind: 2,
                    base_fetched: "2026-12-08T10:00:00Z",
                },
            },
            api: {
                path: "~/code/api",
                worktree: "repos/api",
                changed: false,
                sync: {
                    dirty: 0,
                    ahead: 0,
                    behind: 0,
                    upstream: false,
                    commits: 0,
                    error: null,
                    base: "develop",
                    base_behind: 2,
                    library_behind: 0,
                    base_fetched: "2026-12-08T10:00:00Z",
                },
            },
        },
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-fable-5-1", process: "idle" },
            backend: { harness: "tty", model: "anthropic/claude-sonnet-5-5", process: "running" },
            frontend: { harness: "rpc", model: "anthropic/claude-fable-5-1", process: "idle" },
            worker: {
                harness: "rpc", model: "anthropic/claude-sonnet-5-5", process: "running",
                repo: "api",
            },
        },
    });
    const boot = session({
        id: "s001",
        slug: "bootstrap",
        title: "Bootstrap: Spinner builds Spinner",
        created: "2026-10-27T09:00:00Z",
        project: "arcade",
    });
    // web#412 waits on the operator's approval; api#87 already has both. The open-thread
    // and red-CI rows live on the other changes of this session.
    const refundPrs = [
        pr(412, "web", {
            title: "Refund button and form", author: "sam", review: "none",
            approvals: { required: ["owner"], peer: [], owner: false },
            threads: { bots_open: 0, humans_open: 0, resolved: 1 },
            checks: "green",
            diff: { files: 7, additions: 184, deletions: 31 },
            head: "a1b2c3d4e5f67890",
        }),
        pr(87, "api", {
            title: "POST /refunds", review: "approved", approval_check: "pass",
            approvals: { required: ["peer", "owner"], peer: ["sam"], owner: true },
            threads: { bots_open: 0, humans_open: 0, resolved: 3 },
            diff: { files: 4, additions: 96, deletions: 12 },
        }),
    ];
    const refundView = view(
        "s17-refund-flow", refund, stackView("s17", "up"), refundPrs,
        ["lead", "backend", "worker"],
    );
    const grouped: SessionView = {
        ...refundView,
        waiting_on_operator: {
            since: new Date(Date.now() - 4 * 60_000).toISOString(),
            agent: "lead",
            excerpt: WAITING_QUESTION,
        },
        activity: {
            worker: {
                kind: "tool", since: new Date(Date.now() - 20_000).toISOString(),
                tool: "bash", summary: "pnpm --filter api test export",
            },
        },
        // The second group has one pull request: its merge takes the group out of the panel.
        groups: [
            { id: "g1", name: "Refund flow", purpose: "A buyer can ask for money back" },
            { id: "g2", name: "Export button", purpose: "The label says what it exports" },
        ],
        changes: (refundView.changes ?? []).map((change) =>
            change.state === "merged" || change.state === "closed"
                ? change
                : { ...change, group: change.title === "Export button label" ? "g2" : "g1" },
        ),
    };
    return [
        // Its project's stack spec writes the id, so its addresses keep the id.
        view("s001-bootstrap", boot, { ...stackView("s001", "down"), shown_address: "id" }),
        // The hosted backend's figure shows plain; the stopped frontend's is unknown.
        withContext(grouped, { lead: 38, backend: 45, frontend: null, worker: 12 }),
    ];
}

/** The session whose agents are in every state, with the lead's subagents. */
export const SEEDED_DIR = "s213-csv-seeded";

/**
 * The MISSION.md of the seeded session: a Plan with free items and items linked to the
 * entries of a plan document by the `[n.n]` token; `engine` is on item 5 through its Roster
 * cell, `ui` is blocked.
 */
export const SEEDED_MISSION = [
    "# s213 \u00b7 CSV export \u00b7 seeded", "",
    "## Goal", "A streamed CSV export of the list page.", "",
    "## Done when", "- [ ] Every Plan item is ticked and the pull request is merged.", "",
    "## Plan",
    "- [x] 1. pin the row cap (lead, 10:05)",
    "- [ ] 2. write the e2e row (lead)",
    "- [x] 3. [1.1] `api/src/exports.ts` (engine, 10:20)",
    "- [x] 4. [1.2] `api/src/exports.test.ts` (engine, 10:30)",
    "- [ ] 5. [1.3] `api/src/filters.ts` (engine)",
    "- [ ] 6. [2.1] `web/src/ExportButton.tsx` (ui)",
    "- [ ] 7. [2.2] `web/src/list-old.ts` (ui)",
    "- [ ] 8. [3.1] `docs/exports.md`",
    "- [ ] 9. [3.2] `CHANGELOG.md`",
    "",
    "## Roster", "| Agent | Owns | Doing | Blocked? | Updated |",
    "|-------|------|-------|----------|---------|",
    "| lead | docs/** | coordinating | no | 10:00 |",
    "| engine | api/** | #5 filters.ts | no | 10:31 |",
    "| ui | web/** | #6 ExportButton.tsx | yes: waiting for 1.3 | 10:32 |", "",
    "## Contracts & decisions", "- 10:00 lead: the row cap is 50,000", "",
    "## Open questions", "- ui: does the button show on an empty list?", "",
    "## Log", "- 10:00 operator: session created",
    "- 10:20 engine: 1.1 done", "",
].join("\n");

/** The MISSION.md of each session that has its own; the others take the default. */
export const SESSION_MISSIONS: Record<string, string> = { [SEEDED_DIR]: SEEDED_MISSION };

/**
 * The sessions of the fixture besides the Refund flow: one with nothing started, and one
 * whose agents are in every state. They were created before the Refund flow, so the cards
 * that the older flows read first stay first.
 */
export function initialWorkSessions(nowMs = Date.now()): SessionView[] {
    const third = session({
        id: "s210", slug: "csv-export", title: "CSV export",
        created: "2026-10-18T12:00:00Z", stage: "planned", branch: "feat/csv-export",
    });
    return [
        view("s210-csv-export", third, stackView("s210", "none")),
        seededView(),
        subagentsDemoView(nowMs),
        soloView(),
        ownStackView(),
        crowdView(),
        pausedSpendView(),
        warmSpendView(),
        ...stallViews(),
    ];
}

/**
 * The lead delegates work to subagents: one builder running for 4 min, two finished today
 * (one failed, one done), and eight older ones. The lead itself is idle waiting on the
 * running builder.
 */
export function subagentsDemoView(nowMs = Date.now()): SessionView {
    const recent = new Date(nowMs - 4 * 60_000).toISOString();
    const base = session({
        id: "s246",
        slug: "subagents",
        title: "Payment retries",
        project: "webshop",
        created: new Date(nowMs - 3 * 24 * 3600_000).toISOString(),
        last_interaction: recent,
        stage: "building",
        branch: "feat/payment-retries",
        repos: { api: { path: "~/code/api", worktree: "repos/api", changed: true } },
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
    });
    const built = view(SUBAGENTS_SESSION_DIR, base, stackView("s246", "none"), [], ["lead"]);
    return {
        ...built,
        cost: {
            usd: 6.26,
            tokens_in: 180_000,
            tokens_out: 42_000,
            agents: {
                lead: {
                    usd: 1.44,
                    tokens_in: 54_000,
                    tokens_out: 11_000,
                    model: "anthropic/claude-opus-5-5",
                    context: { tokens: 240_000, window: FIXTURE_CONTEXT_WINDOW, pct: 24 },
                },
            },
        },
        subagents: subagentsDemoGoldfish(nowMs),
    };
}

/** One card for each activity line, plus `s239-live` which the fixture rotates. */
export function stallViews(): SessionView[] {
    const agent = (process: "running" | "idle") => ({
        lead: { harness: "rpc" as const, model: "m", process },
    });
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const toolSince = ago(12);
    const modelSince = ago(4);
    const wakeAt = new Date(Date.now() + 40 * 60_000).toISOString();
    return [
        {
            ...view("s230-tool", session({
                id: "s230", slug: "tool", title: "Invoice PDF export",
                created: toolSince, branch: "feat/tool", stage: "building",
                agents: agent("running"),
            }), stackView("s230", "none"), [], ["lead"]),
            activity: {
                lead: { kind: "tool", since: toolSince, tool: "bash", summary: "pytest -q" },
            },
        },
        {
            ...view("s231-model", session({
                id: "s231", slug: "model", title: "Password reset emails",
                created: modelSince, branch: "feat/model", stage: "building",
                agents: agent("running"),
            }), stackView("s231", "none"), [], ["lead"]),
            activity: { lead: { kind: "model", since: modelSince } },
        },
        {
            ...view("s232-wake", session({
                id: "s232", slug: "wake", title: "Order replay job",
                created: toolSince, branch: "feat/wake", stage: "building",
                agents: agent("idle"),
            }), stackView("s232", "none"), [], ["lead"]),
            activity: {
                lead: {
                    kind: "waiting",
                    since: toolSince,
                    wake_note: "replay done",
                    wake_at: wakeAt,
                },
            },
        },
        {
            ...view("s233-you", session({
                id: "s233", slug: "you", title: "Nightly status report",
                created: toolSince, branch: "feat/you", stage: "building",
                agents: agent("idle"),
            }), stackView("s233", "none"), [], ["lead"]),
            waiting_on_operator: {
                since: toolSince,
                agent: "lead",
                excerpt: "send me status after 22:50 UTC",
            },
        },
        {
            ...view("s234-stalled", session({
                id: "s234", slug: "stalled", title: "Search index rebuild",
                created: toolSince, branch: "feat/stalled", stage: "building",
                agents: agent("running"),
            }), stackView("s234", "none"), [], ["lead"]),
            activity: { lead: { kind: "stalled", since: toolSince } },
        },
        {
            ...view("s235-edit", session({
                id: "s235", slug: "edit", title: "Refund API validation",
                created: ago(0.2), branch: "feat/edit", stage: "building",
                agents: agent("running"),
            }), stackView("s235", "none"), [], ["lead"]),
            activity: {
                lead: {
                    kind: "tool", since: ago(0.2), tool: "edit",
                    summary: "packages/api/src/refunds.ts",
                },
            },
        },
        {
            ...view("s236-think", session({
                id: "s236", slug: "think", title: "Cart rounding bug",
                created: ago(0.3), branch: "feat/think", stage: "building",
                agents: agent("running"),
            }), stackView("s236", "none"), [], ["lead"]),
            activity: { lead: { kind: "model", since: ago(0.3) } },
        },
        {
            ...view("s237-workers", session({
                id: "s237", slug: "workers", title: "Checkout tests and UI",
                created: ago(2), branch: "feat/workers", stage: "building",
                agents: {
                    lead: { harness: "rpc", model: "m", process: "idle" },
                    bot: { harness: "rpc", model: "m", process: "running" },
                    bot2: { harness: "rpc", model: "m", process: "running" },
                },
            }), stackView("s237", "none"), [], ["lead", "bot", "bot2"]),
            activity: {
                bot: { kind: "tool", since: ago(2), tool: "bash", summary: "the tests" },
                bot2: { kind: "tool", since: ago(1), tool: "edit", summary: "the UI" },
            },
        },
        {
            ...view("s238-needs", session({
                id: "s238", slug: "needs", title: "Admin panel roles",
                created: ago(5), branch: "feat/needs", stage: "peer-review",
                needs_human: "verify the admin panel",
                agents: agent("idle"),
            }), stackView("s238", "none"), [], ["lead"]),
        },
        {
            ...view("s239-live", session({
                id: "s239", slug: "live", title: "Refund webhooks",
                created: ago(1), branch: "feat/live", stage: "building",
                agents: agent("running"),
            }), stackView("s239", "none"), [], ["lead"]),
            activity: {
                lead: {
                    kind: "tool", since: ago(0.1), tool: "edit",
                    summary: "editing packages/api/src/refunds.ts",
                },
            },
        },
    ];
}

/** Over the limit and paused, so the card, the notice and the composer can be seen. */
function pausedSpendView(): SessionView {
    const base = session({
        id: "s215", slug: "paused-spend", title: "Recommendations model",
        created: "2026-11-30T10:00:00Z", stage: "building",
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
        spend_limit_usd: 10,
        paused: {
            reason: "spend",
            at: "2026-11-30T11:00:00Z",
            cost_usd: 12.4,
            limit_usd: 10,
        },
    });
    const built = view("s215-paused-spend", base, stackView("s215", "none"), [], ["lead"]);
    return {
        ...built,
        spend_limit_usd: 10,
        cost: { usd: 12.4, tokens_in: 1, tokens_out: 1, agents: {} },
    };
}

/** At 85% of its limit: the card shows the limit, and nothing else is paused. */
function warmSpendView(): SessionView {
    const base = session({
        id: "s216", slug: "near-spend", title: "Image upload resize",
        created: "2026-11-30T10:30:00Z", stage: "building",
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
        spend_limit_usd: 10,
    });
    const built = view("s216-near-spend", base, stackView("s216", "none"), [], ["lead"]);
    return {
        ...built,
        spend_limit_usd: 10,
        cost: { usd: 8.5, tokens_in: 1, tokens_out: 1, agents: {} },
    };
}

/** One agent, the common case: the menu is that line and `+ add agent`, and there is no strip. */
function soloView(): SessionView {
    const lead = session({
        id: "s211", slug: "solo-note", title: "Release notes",
        created: "2026-10-19T12:00:00Z", stage: "building",
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
    });
    return view("s211-solo-note", lead, stackView("s211", "none"), [], ["lead"]);
}

/** The session with no project whose stack runs from its own stack spec. */
export const OWN_STACK_DIR = "s244-order-demo";

/**
 * A session with no project and a stack spec of its own, up: one host service that runs
 * from `artifacts/`, so the row, the title bar, the Services panel and a preview show a
 * stack without a project.
 */
function ownStackView(): SessionView {
    const lead = session({
        id: "s244", slug: "order-demo", title: "Order page demo",
        created: "2026-10-20T12:00:00Z", stage: "building",
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
    });
    const web = serviceUsages("healthy")["web"] ?? null;
    const stack: StackView = {
        state: "up",
        project: "spinner-s244",
        database: null,
        services: [{
            name: "web", where: "host", status: "healthy", host: "web.s244.localhost",
            url: `http://web.s244.localhost:${FIXTURE_PORT}`, process: null, preview: "frame",
            usage: web,
        }],
        observed: new Date().toISOString(),
        last_job: null,
        usage: web === null
            ? null
            : { cpu_pct: web.cpu_pct, mem_bytes: web.mem_bytes, sampled: new Date().toISOString() },
    };
    return view(OWN_STACK_DIR, lead, stack, [], ["lead"]);
}

/** Thirty subagents, so the menu has to scroll inside itself. */
function crowdView(): SessionView {
    const lead = session({
        id: "s214", slug: "many-scouts", title: "Dependency audit",
        created: "2026-10-21T12:00:00Z", stage: "building",
        agents: {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
    });
    return {
        ...view("s214-many-scouts", lead, stackView("s214", "none"), [], ["lead"]),
        subagents: crowdGoldfish(30),
    };
}

/**
 * The session of the Agents view's rows: the lead and `engine` in a turn, `ui` idle, `docs`
 * stopped by the operator, `api` done, `ops` failed, and the lead's
 * subagents of two runs.
 */
function seededView(): SessionView {
    const model = "anthropic/claude-opus-5-5";
    const ended = (code: number | null, by?: "operator") =>
        ({ code, ...(by === undefined ? {} : { by }), at: "2026-10-20T10:40:00Z" });
    const agents: Session["agents"] = {
        lead: { harness: "rpc", model, process: "running" },
        engine: { harness: "rpc", model, process: "running" },
        ui: { harness: "rpc", model, process: "idle" },
        docs: { harness: "rpc", model, process: "exited", ended: ended(null, "operator") },
        api: { harness: "rpc", model, process: "exited", ended: ended(0) },
        ops: { harness: "rpc", model, process: "exited", ended: ended(1) },
    };
    const base = session({
        id: "s213", slug: "csv-seeded", title: "Orders list: CSV export",
        created: "2026-10-20T10:11:00Z", stage: "building", agents,
        repos: { web: { path: "~/src/web", worktree: "web", changed: true } },
    });
    const hosted = view(SEEDED_DIR, base, stackView("s213", "none"), [], ["lead", "engine", "ui"]);
    // The three bands past the quiet one: lead hides its figure, engine amber, ui red.
    const plain = withContext(hosted, { lead: 30, engine: 52, ui: 81 });
    return { ...plain, subagents: fixtureGoldfish() };
}

function demoService(
    id: string,
    name: string,
    status: ServiceStatus,
): ServiceView {
    return {
        name, where: "host", status, host: `${name}.${id}.localhost`,
        url: `http://${name}.${id}.localhost`, process: null, preview: "frame",
    };
}

/** Sessions that show setup and a stack starting, without a daemon. */
export function setupDemoSessions(now = Date.now()): SessionView[] {
    const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
    const install: SessionSetup = {
        state: "running",
        started: ago(90),
        steps: [
            { repo: "api", what: "install", command: "uv sync", state: "done", seconds: 4 },
            {
                repo: "web", what: "install", command: "npm install --legacy-peer-deps",
                state: "running", started: ago(70),
            },
            { repo: "worker", what: "install", command: "npm install", state: "waiting" },
        ],
    };
    const failed: SessionSetup = {
        state: "failed",
        started: ago(400),
        finished: ago(20),
        steps: [{
            repo: "web", what: "install", command: "npm install --legacy-peer-deps",
            state: "failed", error: "npm ERR! peer dep",
        }],
    };
    const setupSession = (id: string, slug: string, title: string, setup: SessionSetup) => {
        const base = session({
            id, slug, title, project: "webshop",
            last_interaction: ago(5),
            created: ago(120),
            stack: { state: "down" },
            setup,
            repos: {
                web: { path: "~/web", worktree: "worktrees/web", changed: false },
                api: { path: "~/api", worktree: "worktrees/api", changed: false },
            },
        });
        return {
            ...view(`${id}-${slug}`, base, stackView(id, "down")),
            setup,
        };
    };
    const working = setupSession("s250", "setting-up", "Gift cards", install);
    const busy = setupSession("s251", "setup-lead", "Address autocomplete", install);
    busy.summary.session.agents = {
        lead: { harness: "rpc", model: "fixture", process: "running" },
    };
    busy.activity = {
        lead: { kind: "tool", since: ago(70), tool: "read", summary: "src/app.ts" },
    };
    busy.agents_running = ["lead"];
    const broken = setupSession("s252", "setup-failed", "Legacy theme upgrade", failed);
    const started = ago(40);
    const stackBase = session({
        id: "s253", slug: "stack-starting", title: "Stock sync worker",
        project: "webshop", last_interaction: ago(5), created: ago(80),
        stack: { state: "starting", started },
    });
    const services = [
        demoService("s253", "web", "healthy"),
        demoService("s253", "api", "starting"),
        demoService("s253", "worker", "stopped"),
        demoService("s253", "db", "unhealthy"),
        demoService("s253", "proxy", "healthy"),
    ];
    const starting = view("s253-stack-starting", stackBase, {
        state: "starting",
        project: "spinner-s253",
        database: "spinner_s253",
        services,
        observed: new Date(now).toISOString(),
        last_job: null,
    });
    return [working, busy, broken, starting];
}
