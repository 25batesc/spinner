// A session's own stack spec: the stack spec of a session that has no project. It is a
// subset of `StackSpec` (docs/STACK_SPEC.md, "A session's own stack spec"): services that run
// from the session's `artifacts/` directory, and nothing a project owns. Pure, so the daemon
// checks a text with it and a tool can say the same sentences.
import {
    REQUIRE_COMMAND_CHARS_MAX,
    SPEC_FILE_BYTES_MAX,
    type SpecProblem,
} from "./stack-share.js";
import type { ServiceRuntime, StackService } from "./stack-spec.js";

/** Services of one session's own stack spec. A session's port range holds 50 host services. */
export const SESSION_SERVICES_MAX = 16;

/** Characters of a service's name and of its `host`: one DNS label. */
export const SESSION_SERVICE_NAME_CHARS_MAX = 63;

/** Characters of a service's `command`, as for a command of `requires`. */
export const SESSION_COMMAND_CHARS_MAX = REQUIRE_COMMAND_CHARS_MAX;

/** Characters of an `image` name. */
export const SESSION_IMAGE_CHARS_MAX = 200;

/** Characters of a `workdir`, and of one `env` value. */
export const SESSION_TEXT_CHARS_MAX = 2000;

/** Names under one service's `env`. */
export const SESSION_ENV_MAX = 64;

/** Bytes of the text sent to the daemon, as UTF-8: one small file. */
export const SESSION_STACK_SPEC_BYTES_MAX = SPEC_FILE_BYTES_MAX;

/** The folder of a session that its own stack's services run from. */
export const SESSION_FILES_DIR = "artifacts";

/** The keys of `StackService` a session's own stack spec may use. */
export type SessionStackService = Pick<
    StackService,
    | "runtime"
    | "image"
    | "command"
    | "workdir"
    | "port"
    | "host"
    | "env"
    | "healthcheck"
    | "depends_on"
>;

/** What an agent writes for a session with no project. The daemon adds the rest. */
export interface SessionStackSpec {
    /** 1 to 16 services. Each runs from `artifacts/`, or from `workdir` under it. */
    services: Record<string, SessionStackService>;
    /** The port the machine's proxy listens on, when it is not 80. */
    proxy?: { http_port: number };
}

type Mapping = Record<string, unknown>;

const RUNTIMES: readonly ServiceRuntime[] = ["node", "python", "host"];
const LABEL = /^[a-z0-9-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEALTHCHECK = /^GET\s+\/\S*$/;

/** Service keys only a project can mean. */
const PROJECT_SERVICE_KEYS = ["repo", "login"];

const SERVICE_KEYS = [
    "runtime",
    "image",
    "command",
    "workdir",
    "port",
    "host",
    "env",
    "healthcheck",
    "depends_on",
];

/**
 * Everything wrong with a parsed text as a session's own stack spec, one sentence each.
 * Empty for a spec the daemon accepts.
 */
export function session_stack_spec_problems(value: unknown): SpecProblem[] {
    if (!is_mapping(value)) {
        return [{ path: [], message: "A session's own stack spec is a YAML mapping." }];
    }
    const problems: SpecProblem[] = [];
    for (const key of Object.keys(value)) {
        const message = top_key_problem(key);
        if (message !== null) {
            problems.push({ path: [key], message });
        }
    }
    problems.push(...proxy_problems(value["proxy"]));
    const services = value["services"];
    if (!is_mapping(services) || Object.keys(services).length === 0) {
        const message = "`services` needs at least one service.";
        return [...problems, { path: ["services"], message }];
    }
    const names = Object.keys(services);
    if (names.length > SESSION_SERVICES_MAX) {
        const message =
            `services has ${names.length} services; at most ${SESSION_SERVICES_MAX}.`;
        return [...problems, { path: ["services"], message }];
    }
    for (const name of names) {
        problems.push(...service_problems(name, services[name], names));
    }
    return problems;
}

function top_key_problem(key: string): string | null {
    if (key === "services" || key === "proxy") {
        return null;
    }
    if (key === "name") {
        return "`name` is set by Spinner from the session; leave it out.";
    }
    if (key === "database") {
        return (
            "`database` is not in a session's own stack spec: a session's database is a " +
            "copy of a project's template. A project is the way to a database."
        );
    }
    // Every other top-level key of a `spinner.yaml` is a project's: the base's (`repos`,
    // `accounts`, `requires`, `pipeline`, ...) or the block of a plugin.
    return belongs_to_project(key);
}

function belongs_to_project(key: string): string {
    const last = key.split(".").at(-1) ?? key;
    return `\`${key}\` belongs to a project; a session's own stack spec has no \`${last}\`.`;
}

function not_a_key(key: string): string {
    return `\`${key}\` is not a key of a session's own stack spec.`;
}

function proxy_problems(proxy: unknown): SpecProblem[] {
    if (proxy === undefined) {
        return [];
    }
    if (!is_mapping(proxy)) {
        return [{ path: ["proxy"], message: "`proxy` is a mapping with `http_port`." }];
    }
    const problems: SpecProblem[] = [];
    for (const key of Object.keys(proxy)) {
        if (key !== "http_port") {
            problems.push({ path: ["proxy", key], message: not_a_key(`proxy.${key}`) });
        }
    }
    if (!is_port(proxy["http_port"])) {
        const message = "proxy.http_port must be a port, 1 to 65535.";
        problems.push({ path: ["proxy", "http_port"], message });
    }
    return problems;
}

type Say = (key: string, message: string) => void;

function service_problems(name: string, service: unknown, names: string[]): SpecProblem[] {
    const at = `services.${name}`;
    const path = ["services", name];
    if (!LABEL.test(name) || name.length > SESSION_SERVICE_NAME_CHARS_MAX) {
        const message =
            `${at}: a name is lower-case letters, digits and dashes, at most ` +
            `${SESSION_SERVICE_NAME_CHARS_MAX} characters.`;
        return [{ path, message }];
    }
    if (!is_mapping(service)) {
        return [{ path, message: `${at} must be a mapping.` }];
    }
    const problems: SpecProblem[] = [];
    const say: Say = (key, message) => {
        problems.push({ path: [...path, key], message });
    };
    for (const key of Object.keys(service)) {
        if (PROJECT_SERVICE_KEYS.includes(key)) {
            say(key, belongs_to_project(`${at}.${key}`));
        } else if (!SERVICE_KEYS.includes(key)) {
            say(key, not_a_key(`${at}.${key}`));
        }
    }
    const runtime = service["runtime"];
    if (runtime !== undefined && !RUNTIMES.some((known) => known === runtime)) {
        say("runtime", `${at}.runtime must be node, python or host.`);
    }
    const on_host = runtime === "host";
    process_problems(at, service, on_host, say);
    address_problems(at, service, on_host, say);
    problems.push(...env_problems(at, path, service["env"]));
    problems.push(...depends_problems(at, path, service["depends_on"], names));
    return problems;
}

/** What runs and where: `image`, `command` and `workdir`. */
function process_problems(at: string, service: Mapping, on_host: boolean, say: Say): void {
    const { image, command, workdir } = service;
    if (on_host && image !== undefined) {
        say("image", `${at}.image: a host service has no image; leave it out.`);
    } else if (!on_host && !bounded_text(image, SESSION_IMAGE_CHARS_MAX)) {
        say(
            "image",
            `${at} needs an \`image\` of at most ${SESSION_IMAGE_CHARS_MAX} characters, ` +
                "or `runtime: host`.",
        );
    }
    if (command === undefined) {
        if (on_host) {
            say("command", `${at}: runtime host needs a \`command\`.`);
        }
    } else if (!bounded_text(command, SESSION_COMMAND_CHARS_MAX)) {
        say(
            "command",
            `${at}.command must be text of at most ${SESSION_COMMAND_CHARS_MAX} characters.`,
        );
    }
    if (workdir !== undefined) {
        const message = workdir_problem(workdir);
        if (message !== null) {
            say("workdir", `${at}.workdir ${message}`);
        }
    }
}

/** How the service is reached: `port`, `host` and `healthcheck`. */
function address_problems(at: string, service: Mapping, on_host: boolean, say: Say): void {
    const { port, host, healthcheck } = service;
    if (on_host && port !== undefined) {
        say(
            "port",
            `${at}.port: a host service listens on \${PORT}, the port Spinner gives it; ` +
                "leave `port` out.",
        );
    } else if (port !== undefined && !is_port(port)) {
        say("port", `${at}.port must be a port, 1 to 65535.`);
    }
    if (host !== undefined) {
        if (!bounded_text(host, SESSION_SERVICE_NAME_CHARS_MAX) || !LABEL.test(host)) {
            say(
                "host",
                `${at}.host is lower-case letters, digits and dashes, at most ` +
                    `${SESSION_SERVICE_NAME_CHARS_MAX} characters.`,
            );
        } else if (!on_host && port === undefined) {
            say("host", `${at} has a host but no port.`);
        }
    }
    if (healthcheck !== undefined) {
        if (typeof healthcheck !== "string" || !HEALTHCHECK.test(healthcheck.trim())) {
            say("healthcheck", `${at}.healthcheck must be \`GET /path\`.`);
        } else if (!on_host && port === undefined) {
            say("healthcheck", `${at}.healthcheck needs a \`port\`.`);
        }
    }
}

/** Why `workdir` is not a folder under `artifacts/`, or null. */
function workdir_problem(workdir: unknown): string | null {
    if (!bounded_text(workdir, SESSION_TEXT_CHARS_MAX)) {
        return `must be a folder under \`${SESSION_FILES_DIR}/\`, as text.`;
    }
    const parts = workdir.split("/");
    const leaves =
        workdir.startsWith("/") ||
        workdir.startsWith("~") ||
        workdir.includes("\\") ||
        parts.includes("..");
    return leaves
        ? `leaves \`${SESSION_FILES_DIR}/\`: a service of a session's own stack runs from ` +
            `\`${SESSION_FILES_DIR}/\` or a folder under it.`
        : null;
}

function env_problems(at: string, path: string[], env: unknown): SpecProblem[] {
    if (env === undefined) {
        return [];
    }
    const where = [...path, "env"];
    if (!is_mapping(env)) {
        return [{ path: where, message: `${at}.env must be a mapping of names to values.` }];
    }
    const entries = Object.entries(env);
    if (entries.length > SESSION_ENV_MAX) {
        const message = `${at}.env has ${entries.length} names; at most ${SESSION_ENV_MAX}.`;
        return [{ path: where, message }];
    }
    const problems: SpecProblem[] = [];
    for (const [key, value] of entries) {
        if (!ENV_NAME.test(key)) {
            const message = `${at}.env.${key} is not a variable name.`;
            problems.push({ path: [...where, key], message });
        } else if (!is_env_value(value)) {
            const message =
                `${at}.env.${key} must be text, a number or true or false, at most ` +
                `${SESSION_TEXT_CHARS_MAX} characters.`;
            problems.push({ path: [...where, key], message });
        }
    }
    return problems;
}

function depends_problems(
    at: string,
    path: string[],
    depends_on: unknown,
    names: string[],
): SpecProblem[] {
    if (depends_on === undefined) {
        return [];
    }
    const where = [...path, "depends_on"];
    if (!Array.isArray(depends_on)) {
        return [{ path: where, message: `${at}.depends_on must be a list.` }];
    }
    const missing: unknown = depends_on.find(
        (other: unknown) => typeof other !== "string" || !names.includes(other),
    );
    if (missing === undefined) {
        return [];
    }
    const message = `${at}.depends_on "${String(missing)}" is not a service of this spec.`;
    return [{ path: where, message }];
}

function is_mapping(value: unknown): value is Mapping {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function is_port(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function bounded_text(value: unknown, chars_max: number): value is string {
    return typeof value === "string" && value.trim().length > 0 && value.length <= chars_max;
}

function is_env_value(value: unknown): boolean {
    if (typeof value === "number" || typeof value === "boolean") {
        return true;
    }
    return typeof value === "string" && value.length <= SESSION_TEXT_CHARS_MAX;
}
