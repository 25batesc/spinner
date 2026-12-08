// Goal: a session's own stack spec is the subset the docs name: services that run from
// `artifacts/`, bounded, and every key of a project refused with a sentence that says so.
// Method: the pure check on small parsed specs.
import { describe, expect, it } from "vitest";
import {
    SESSION_COMMAND_CHARS_MAX,
    SESSION_ENV_MAX,
    SESSION_SERVICES_MAX,
    session_stack_spec_problems,
    type SessionStackSpec,
} from "./session-stack-spec.js";

function demo(): SessionStackSpec {
    return {
        services: {
            web: {
                runtime: "host",
                command: "python3 -m http.server $PORT",
                workdir: "demo",
                host: "web",
                healthcheck: "GET /",
            },
        },
    };
}

function sentences(value: unknown): string[] {
    return session_stack_spec_problems(value).map((problem) => problem.message);
}

function with_service(service: Record<string, unknown>): unknown {
    return { services: { web: { ...demo().services["web"], ...service } } };
}

describe("a session's own stack spec", () => {
    it("has no problem as a host service, a container, and with the proxy's port", () => {
        expect(sentences(demo())).toEqual([]);
        const api = { image: "node:22", command: "node server.js", port: 3000, host: "api" };
        const both = {
            services: {
                ...demo().services,
                api: { ...api, env: { DEBUG: true, N: 1 }, healthcheck: "GET /health" },
                cache: { image: "redis:7", depends_on: ["api"] },
            },
            proxy: { http_port: 8080 },
        };
        expect(sentences(both)).toEqual([]);
    });

    it("refuses every key of a project with the sentence that says so", () => {
        // The base's keys of a project, and `hosting`, which stands for a plugin's block.
        const keys = [
            "repos", "base", "accounts", "requires", "pipeline", "files", "harness",
            "pass_env", "designs", "library", "hosting",
        ];
        for (const key of keys) {
            expect(sentences({ ...demo(), [key]: {} })).toEqual([
                `\`${key}\` belongs to a project; a session's own stack spec has no \`${key}\`.`,
            ]);
        }
        expect(sentences(with_service({ repo: "app" }))).toEqual([
            "`services.web.repo` belongs to a project; a session's own stack spec has no " +
                "`repo`.",
        ]);
        expect(sentences(with_service({ login: { account: "dev" } }))).toEqual([
            "`services.web.login` belongs to a project; a session's own stack spec has no " +
                "`login`.",
        ]);
    });

    it("refuses a name, a database and a key the subset does not have", () => {
        expect(sentences({ ...demo(), name: "demo" })).toEqual([
            "`name` is set by Spinner from the session; leave it out.",
        ]);
        expect(sentences({ ...demo(), database: { mode: "template" } })[0]).toMatch(
            /^`database` is not in a session's own stack spec: .* A project is the way/,
        );
        for (const key of ["volumes", "wrapper", "dockerfile", "env_file", "deps_volume"]) {
            expect(sentences(with_service({ [key]: "x" }))).toEqual([
                `\`services.web.${key}\` is not a key of a session's own stack spec.`,
            ]);
        }
        expect(sentences({ ...demo(), proxy: { http_port: 80, strip_frame_headers: [] } }))
            .toEqual(["`proxy.strip_frame_headers` is not a key of a session's own stack spec."]);
        expect(sentences({ ...demo(), proxy: { http_port: 0 } })).toEqual([
            "proxy.http_port must be a port, 1 to 65535.",
        ]);
    });

    it("refuses a workdir that leaves artifacts/", () => {
        for (const workdir of ["../x", "demo/../../x", "/etc", "~/code", "a\\..\\b"]) {
            expect(sentences(with_service({ workdir }))).toEqual([
                "services.web.workdir leaves `artifacts/`: a service of a session's own " +
                    "stack runs from `artifacts/` or a folder under it.",
            ]);
        }
        expect(sentences(with_service({ workdir: "demo/site" }))).toEqual([]);
        expect(sentences(with_service({ workdir: 3 }))).toEqual([
            "services.web.workdir must be a folder under `artifacts/`, as text.",
        ]);
    });

    it("holds the counts and the lengths", () => {
        expect(sentences({ services: {} })).toEqual(["`services` needs at least one service."]);
        expect(sentences({})).toEqual(["`services` needs at least one service."]);
        expect(sentences([])).toEqual(["A session's own stack spec is a YAML mapping."]);
        const many: Record<string, unknown> = {};
        for (let index = 0; index <= SESSION_SERVICES_MAX; index += 1) {
            many[`s${index}`] = { image: "x" };
        }
        expect(sentences({ services: many })).toEqual([
            `services has ${SESSION_SERVICES_MAX + 1} services; at most ${SESSION_SERVICES_MAX}.`,
        ]);
        expect(sentences(with_service({ command: "x".repeat(SESSION_COMMAND_CHARS_MAX + 1) })))
            .toEqual([
                `services.web.command must be text of at most ${SESSION_COMMAND_CHARS_MAX} ` +
                    "characters.",
            ]);
        const env: Record<string, string> = {};
        for (let index = 0; index <= SESSION_ENV_MAX; index += 1) {
            env[`K${index}`] = "v";
        }
        expect(sentences(with_service({ env }))).toEqual([
            `services.web.env has ${SESSION_ENV_MAX + 1} names; at most ${SESSION_ENV_MAX}.`,
        ]);
        expect(sentences(with_service({ env: { "a-b": "v", OK: ["x"] } }))).toEqual([
            "services.web.env.a-b is not a variable name.",
            "services.web.env.OK must be text, a number or true or false, at most 2000 " +
                "characters.",
        ]);
        expect(sentences({ services: { Web: { image: "x" } } })).toEqual([
            "services.Web: a name is lower-case letters, digits and dashes, at most 63 " +
                "characters.",
        ]);
    });

    it("says what a service needs for its runtime", () => {
        expect(sentences({ services: { web: { runtime: "host" } } })).toEqual([
            "services.web: runtime host needs a `command`.",
        ]);
        expect(sentences(with_service({ port: 8000 }))).toEqual([
            "services.web.port: a host service listens on ${PORT}, the port Spinner gives " +
                "it; leave `port` out.",
        ]);
        expect(sentences(with_service({ image: "node:22" }))).toEqual([
            "services.web.image: a host service has no image; leave it out.",
        ]);
        expect(sentences({ services: { api: { command: "node x.js" } } })).toEqual([
            "services.api needs an `image` of at most 200 characters, or `runtime: host`.",
        ]);
        expect(sentences({ services: { api: { image: "x", host: "api" } } })).toEqual([
            "services.api has a host but no port.",
        ]);
        expect(sentences({ services: { api: { image: "x", healthcheck: "GET /" } } })).toEqual([
            "services.api.healthcheck needs a `port`.",
        ]);
        expect(sentences(with_service({ healthcheck: "/health" }))).toEqual([
            "services.web.healthcheck must be `GET /path`.",
        ]);
        expect(sentences(with_service({ runtime: "deno" }))[0]).toBe(
            "services.web.runtime must be node, python or host.",
        );
        expect(sentences(with_service({ host: "Web.App" }))).toEqual([
            "services.web.host is lower-case letters, digits and dashes, at most 63 characters.",
        ]);
        expect(sentences(with_service({ depends_on: ["db"] }))).toEqual([
            'services.web.depends_on "db" is not a service of this spec.',
        ]);
    });
});
