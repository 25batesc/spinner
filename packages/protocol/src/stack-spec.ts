// Types for `spinner.yaml`, the stack spec of a project. The shape follows docs/STACK_SPEC.md.
// The JSON schema in `schema/stack-spec.json` is generated from this file; run
// `pnpm --filter @spinner/protocol schema` after an edit. The stack runner in the daemon
// renders one of these, plus a session, into `stack/compose.yaml` and `stack/.env`.

/**
 * Where the service runs. `node` and `python` run in a container and pick the healthcheck
 * probe and the kind of dependency volume. `host` runs the command on the host, in the
 * worktree, for a service whose dependencies have no wheel for the container platform;
 * Spinner assigns it a port and routes its hostname to it.
 */
export type ServiceRuntime = "node" | "python" | "host";

/**
 * The kind of dependency volume a service mounts. The volume name is keyed by the hash of the
 * repo's lockfile, so sessions with the same lockfile share one install.
 */
export type DepsVolume = "pnpm-store" | "npm-cache" | "yarn-cache" | "venv";

/**
 * How the UI embeds the service's preview. `frame` (the default) is an iframe. `top-level`
 * marks an app that needs its own top-level page, for example one whose login cookie is
 * `SameSite=Lax`: the desktop app shows it in a `WebContentsView`, and the browser UI keeps
 * the iframe but tells the operator to open it in a tab.
 */
export type PreviewMode = "frame" | "top-level";

export interface StackRepo {
    /** Path of the repo on this machine. May start with `~`, or be relative to the spec file. */
    path: string;
    /**
     * The git URL of the repo. Export fills it from the primary checkout's `origin`; import
     * finds a clone by it, or clones from it. `path` then is a hint for the next machine.
     */
    url?: string;
    /** Branch the worktree starts from and the PR targets. Overrides the top-level `base`. */
    base?: string;
    /**
     * Untracked files (`.npmrc`, `.env.local`) that `spinner new` copies from the primary
     * checkout into the worktree when they are absent there. Paths relative to the repo.
     */
    seed_files?: string[];
    /**
     * Local directories (`.venv`, `node_modules`) that the worktree symlinks to the primary
     * checkout's copy instead of installing again, as a team's worktree tool does. Paths
     * relative to the repo. The link is excluded from git through `info/exclude`.
     */
    seed_links?: string[];
}

export interface StackService {
    /** Name under `repos`. When set, the session's worktree is bind-mounted at `/app`. */
    repo?: string;
    /**
     * Image name. Built from `dockerfile` when set, else from the repo's `Dockerfile.dev`
     * (next to `workdir`, then at the repo root) when one exists, else pulled. Required
     * unless `runtime` is `host`.
     */
    image?: string;
    /**
     * A dev Dockerfile outside the repo, relative to the spec file; its directory is the
     * build context. For private multi-repo setups whose repos must stay untouched.
     */
    dockerfile?: string;
    runtime?: ServiceRuntime;
    /** Command prefix run before `command`, for a secrets injector. Relative to the worktree. */
    wrapper?: string;
    /** Directory inside the worktree where `command` runs. */
    workdir?: string;
    command?: string;
    /**
     * For `runtime: host`: a command run in `workdir`, through `wrapper` and with the same
     * environment, before the service starts. A non-zero exit fails `up` at once with the
     * command's last lines, for an import error a dev server would only log.
     */
    preflight?: string;
    /** The port the process listens on inside the container. A host service gets one assigned. */
    port?: number;
    /**
     * Hostname label: the service's address is `<host>.<short name>.<project>.localhost`,
     * and `<host>.<session id>.localhost` reaches it too. Services without one are internal
     * only.
     */
    host?: string;
    /**
     * Environment for the process. Values may use `${SESSION_HOST}`, `${SESSION_ID}` and the
     * other variables.
     */
    env?: Record<string, string>;
    /**
     * Path inside the worktree where the runner writes `env` before start, for frontends that
     * read their environment at build time from a dotenv file.
     */
    env_file?: string;
    /** `GET /path`: polled through the service port until it answers 2xx. */
    healthcheck?: string;
    depends_on?: string[];
    deps_volume?: DepsVolume;
    /**
     * The install command for the dependency volume, run once in the lockfile's directory,
     * instead of the one the lockfile implies (`npm ci`, `pnpm install --frozen-lockfile`).
     * For a repo that needs `npm install --legacy-peer-deps`.
     */
    install?: string;
    /** Extra compose volumes, `name:/path` or `/host:/path`. */
    volumes?: string[];
    /**
     * Path prefix on this service's hostname to an outside URL, proxied by Traefik with the
     * prefix stripped: `/upstream/legacy: https://api.acme.example` makes
     * `http://<host>.${SESSION_HOST}/upstream/legacy/x` fetch `https://api.acme.example/x` from the
     * page's own origin, for an API whose CORS allows only fixed origins.
     */
    upstreams?: Record<string, string>;
    /**
     * Container ports a `runtime: host` service must reach, published on loopback at a
     * per-session port. `env` may refer to it as `${<SERVICE>_<PORT>_HOST_PORT}`, for
     * example `${TEMPORAL_7233_HOST_PORT}`.
     */
    publish?: number[];
    /** How the UI embeds the preview. Defaults to `frame`. */
    preview?: PreviewMode;
    /**
     * How Spinner signs in to this service before a preview shows it. Needs a `host`. The
     * values come from the account a person entered on his machine; the spec holds none.
     */
    login?: ServiceLogin;
}

/**
 * An account a person enters once per project on his machine: what it is called where he
 * enters it, and the names of its fields. The values never enter the spec.
 */
export interface StackAccount {
    /** One line, shown where the person enters the account. */
    label: string;
    /** 1 to 6 field names. A field named `password` is masked and never shown back. */
    fields: string[];
}

/** One field of the account and the CSS selector of the input it goes into. */
export interface LoginFill {
    field: string;
    into: string;
}

/** How a service's own login form is filled (docs/STACK_SPEC.md, "Signing in to previews"). */
export interface ServiceLogin {
    /** A key of `accounts`. */
    account: string;
    /** A path on the service's host that shows the login form, for example `/auth/signIn`. */
    page: string;
    /** 1 to 6 entries: which field goes into which input. */
    fill: LoginFill[];
    /** The CSS selector of the control that is pressed after the fields are filled. */
    submit: string;
    /**
     * A path prefix: the app is signed in when the page's path no longer starts with it.
     * Defaults to `page`.
     */
    left?: string;
}

export type DatabaseMode = "template" | "per-session";

/** `spinner-postgres` is a container Spinner starts; `external` is a server it never manages. */
export type DatabaseServer = "spinner-postgres" | "external";

export interface ExternalDatabase {
    host: string;
    port: number;
    user: string;
    /** Password, when the server needs one. Defaults to the user name, as local stacks do. */
    password?: string;
    /**
     * A superuser for the steps `user` may not do, such as clearing the template flag of
     * an invalid database on Supabase. Defaults to `supabase_admin`, same password.
     */
    admin_user?: string;
}

export interface DatabaseSeed {
    /** A SQL file or a gzip-compressed SQL file, relative to the spec file. */
    dump?: string;
    /**
     * Host command that applies migrations. Runs in the primary checkout of `repo` with
     * `DATABASE_URL` set to a fresh, empty template database, unless `source` is set.
     */
    migrate?: string;
    /** Host command that loads fixtures, after `migrate`, in the same environment. */
    fixtures?: string;
    /** Repo whose primary checkout the commands run in. Defaults to the first repo. */
    repo?: string;
    /**
     * Name of the database the commands fill when they ignore `DATABASE_URL`, for example
     * `postgres` for a Supabase stack. It is copied into the template afterwards.
     */
    source?: string;
    /**
     * SQL statements run on the template after it is built, for grants a snapshot lacks.
     */
    after?: string[];
}

export interface StackDatabase {
    mode: DatabaseMode;
    server?: DatabaseServer;
    external?: ExternalDatabase;
    /** Postgres major version for the `spinner-postgres` container. */
    version?: string;
    /** Name of the template database. Defaults to `<name>_seed`. */
    template?: string;
    seed?: DatabaseSeed;
}

export interface StackProxy {
    /** Host port Traefik listens on. */
    http_port?: number;
    /** Services whose responses lose `X-Frame-Options` and `frame-ancestors`, to embed them. */
    strip_frame_headers?: string[];
}

export interface HarnessConfig {
    default?: "pi";
    pi?: { trust_projects?: boolean };
}

/**
 * One thing a machine needs before the project runs there, which no other key says: a tool,
 * a login, a file. `spinner project check` runs each `check` and offers `fix` for a miss.
 */
export interface StackRequirement {
    /** What the line is called in the check list. */
    name: string;
    /** A shell command; exit 0 means the machine has it. */
    check: string;
    /** A shell command Spinner runs when the person asks for the fix. */
    fix?: string;
    /** One sentence for the person, shown when the check fails. */
    help?: string;
    /**
     * A key of `repos`: the commands run in that repo's primary checkout. Without it they run
     * in the project directory.
     */
    repo?: string;
}

/**
 * Where a project's library is (docs/STACK_SPEC.md, "The project library"): a folder of one
 * repo of the project, or `private`, a folder in Spinner's home for a project whose repo
 * is not the person's to put notes in.
 */
export type StackLibrary = { repo: string; path: string } | "private";

/** The whole of `spinner.yaml`. `pipeline` is typed by the board's `pipeline.ts`. */
export interface StackSpec {
    name: string;
    /** The branch PRs land in, unless a repo overrides it. */
    base: string;
    repos: Record<string, StackRepo>;
    services: Record<string, StackService>;
    database?: StackDatabase;
    proxy?: StackProxy;
    /**
     * The accounts a service's `login` can name, by a short name. At most 8. Each person
     * enters the values on his own machine; a shared file carries the names only.
     */
    accounts?: Record<string, StackAccount>;
    /** Host environment variables copied into every service. */
    pass_env?: string[];
    harness?: HarnessConfig;
    pipeline?: Record<string, unknown>;
    /** What a machine needs for this project, checked in order. At most 32 lines. */
    requires?: StackRequirement[];
    /**
     * Small text files a shared project file carries: relative path to content. Import writes
     * them beside the spec; export fills them from the files the spec names beside itself
     * (a `dockerfile`). At most 16 files of 64 KB.
     */
    files?: Record<string, string>;
    /**
     * The project library: the folder that holds what outlives a session (design,
     * decisions, how the project runs). A spec without the key has no project library.
     */
    library?: StackLibrary;
    /**
     * Where a design doc went while Spinner ran EGM as a lifecycle (removed on 2026-11-23).
     * A `spinner.yaml` written before that can carry the block; nothing reads it.
     */
    designs?: unknown;
}
