// Goal: the four sharing additions of `spinner.yaml` (`repos.<key>.url`, `requires`, `files`,
// `${REPO_<KEY>}`) are optional, bounded and checked, and a spec written before them has no
// problem and is not changed by the expansion. Method: the pure functions on small specs, and
// on the specs this repo ships.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { StackSpec } from "./stack-spec.js";
import {
    REQUIRES_MAX,
    REQUIRE_COMMAND_CHARS_MAX,
    SPEC_FILES_MAX,
    SPEC_FILE_BYTES_MAX,
    expand_repo_variables,
    repo_variable,
    share_problems,
    spec_commands,
    spec_path_text,
} from "./stack-share.js";

const repo_root = resolve(import.meta.dirname, "..", "..", "..");

function base(): StackSpec {
    return {
        name: "acme",
        base: "main",
        repos: { "acme-web": { path: "~/code/acme-web" }, api: { path: "~/code/api" } },
        services: {
            web: {
                repo: "acme-web",
                runtime: "host",
                wrapper: "${REPO_API}/bin/secrets.sh acme",
                install: "npm ci --prefix ${REPO_ACME_WEB}",
                preflight: "test -d ${REPO_ACME_WEB}/node_modules",
                command: "${REPO_ACME_WEB}/bin/dev --session ${SESSION_ID}",
                env: { API_DIR: "${REPO_API}", SESSION: "${SESSION_ID}" },
            },
        },
        database: {
            mode: "template",
            seed: {
                migrate: "cd ${REPO_API} && make migrate",
                fixtures: "make -C ${REPO_API} seed",
            },
        },
        requires: [
            { name: "node 22", check: "node --version | grep -q v22" },
            {
                name: "deps",
                check: "test -d ${REPO_API}/x",
                fix: "make -C ${REPO_API}",
                repo: "api",
            },
        ],
    };
}

function messages(spec: unknown): string[] {
    return share_problems(spec).map((problem) => problem.message);
}

describe("old specs", () => {
    it.each([
        ["examples/sample-stack/spinner.yaml", (text: string) => text],
        ["docs/STACK_SPEC.md", (text: string) => /```yaml\n([\s\S]*?)```/.exec(text)?.[1] ?? ""],
    ])("%s has no problem and expands to itself", (file, yaml_of) => {
        const spec = parse(yaml_of(readFileSync(resolve(repo_root, file), "utf8"))) as StackSpec;
        delete spec.requires;
        const before = JSON.stringify(spec);
        expect(share_problems(spec)).toEqual([]);
        expand_repo_variables(spec, { app: "/somewhere", backend: "/elsewhere" });
        expect(JSON.stringify(spec)).toBe(before);
    });
});

describe("${REPO_<KEY>}", () => {
    it("is the key in upper case with dashes as underscores", () => {
        expect(repo_variable("acme-web")).toBe("REPO_ACME_WEB");
        expect(repo_variable("api")).toBe("REPO_API");
    });

    it("expands in env, wrapper, install, preflight, command, requires and the seed", () => {
        const spec = base();
        expect(share_problems(spec)).toEqual([]);
        expand_repo_variables(spec, { "acme-web": "/w", api: "/a" });
        expect(spec.services["web"]).toMatchObject({
            wrapper: "/a/bin/secrets.sh acme",
            install: "npm ci --prefix /w",
            preflight: "test -d /w/node_modules",
            command: "/w/bin/dev --session ${SESSION_ID}",
            env: { API_DIR: "/a", SESSION: "${SESSION_ID}" },
        });
        expect(spec.database?.seed).toEqual({
            migrate: "cd /a && make migrate",
            fixtures: "make -C /a seed",
        });
        expect(spec.requires?.[1]).toMatchObject({ check: "test -d /a/x", fix: "make -C /a" });
    });

    it("an unknown key is a problem that names the place, unless pass_env owns the name", () => {
        const spec = base();
        const web = spec.services["web"];
        if (web === undefined) {
            throw new Error("no web");
        }
        web.command = "${REPO_NOPE}/bin/dev";
        web.env = { TOKEN: "${REPO_TOKEN}" };
        const problems = share_problems(spec);
        expect(problems.map((problem) => spec_path_text(problem.path))).toEqual([
            "services.web.command",
            "services.web.env.TOKEN",
        ]);
        expect(problems[0]?.message).toBe(
            "services.web.command uses ${REPO_NOPE}, which names no repo; " +
                "this file has ${REPO_ACME_WEB}, ${REPO_API}.",
        );
        expect(messages({ ...spec, pass_env: ["REPO_TOKEN"] })).toHaveLength(1);
    });

    it("two repos that make one variable are a problem", () => {
        const spec = { ...base(), repos: { "a-b": { path: "." }, a_b: { path: "." } } };
        expect(messages(spec).join(" ")).toMatch(/repos\.a_b and repos\.a-b are both/);
    });
});

describe("requires", () => {
    it("needs a name and a check, text for fix and help, and a repo of the spec", () => {
        const other_repo = { name: "y", check: "true", repo: "zz" };
        const requires = [{ name: "x" }, { check: "true" }, other_repo];
        const found = messages({ ...base(), requires });
        expect(found).toEqual([
            "requires[0] needs a `check`.",
            "requires[1] needs a `name`.",
            'requires[2].repo "zz" is not under repos.',
        ]);
        expect(messages({ ...base(), requires: "node" })).toEqual(["requires must be a list."]);
        const bad_fix = [{ name: "x", check: "true", fix: 3, help: "" }];
        expect(messages({ ...base(), requires: bad_fix })).toEqual([
            "requires[0].fix must be text.",
            "requires[0].help must be text.",
        ]);
    });

    it("is bounded: lines, and the characters of a command", () => {
        const line = { name: "x", check: "true" };
        const full = Array.from({ length: REQUIRES_MAX }, () => line);
        expect(messages({ ...base(), requires: full })).toEqual([]);
        expect(messages({ ...base(), requires: [...full, line] })).toEqual([
            `requires has ${REQUIRES_MAX + 1} lines; at most ${REQUIRES_MAX}.`,
        ]);
        const long = "x".repeat(REQUIRE_COMMAND_CHARS_MAX + 1);
        const at_bound = "x".repeat(REQUIRE_COMMAND_CHARS_MAX);
        expect(messages({ ...base(), requires: [{ name: "x", check: at_bound }] })).toEqual([]);
        const long_fix = [{ name: "x", check: "true", fix: long }];
        expect(messages({ ...base(), requires: long_fix })).toEqual([
            `requires[0].fix has ${long.length} characters; at most ${REQUIRE_COMMAND_CHARS_MAX}.`,
        ]);
    });
});

describe("files", () => {
    it("is bounded: entries, and the bytes of one", () => {
        const many = Object.fromEntries(
            Array.from({ length: SPEC_FILES_MAX + 1 }, (_item, index) => [`f${index}`, "x"]),
        );
        expect(messages({ ...base(), files: many })).toEqual([
            `files has ${SPEC_FILES_MAX + 1} entries; at most ${SPEC_FILES_MAX}.`,
        ]);
        const at_bound = { Dockerfile: "x".repeat(SPEC_FILE_BYTES_MAX) };
        expect(messages({ ...base(), files: at_bound })).toEqual([]);
        // Bytes, not characters: "é" is two.
        const over = { Dockerfile: "é".repeat(SPEC_FILE_BYTES_MAX / 2 + 1) };
        expect(messages({ ...base(), files: over })).toEqual([
            `files "Dockerfile" has ${SPEC_FILE_BYTES_MAX + 2} bytes; ` +
                `at most ${SPEC_FILE_BYTES_MAX}.`,
        ]);
        expect(messages({ ...base(), files: ["a"] })).toEqual([
            "files must be a mapping of path to text.",
        ]);
        expect(messages({ ...base(), files: { a: 1 } })).toEqual(['files "a" must be text.']);
    });

    it.each(["../x", "a/../../x", "/etc/passwd", "~/x", "a//b", "./a", "a\\b", "spinner.yaml"])(
        "refuses the path %s",
        (path) => {
            expect(messages({ ...base(), files: { [path]: "x" } })).toHaveLength(1);
        },
    );

    it("accepts a path inside the project directory", () => {
        const files = { "docker/web/Dockerfile.dev": "FROM node" };
        expect(messages({ ...base(), files })).toEqual([]);
    });
});

describe("repos.<key>.url", () => {
    it("must be text", () => {
        const spec = { ...base(), repos: { api: { path: ".", url: 3 } } };
        expect(messages(spec)).toContain("repos.api.url must be a git URL as text.");
    });
});

describe("spec_commands", () => {
    it("lists every command with the key it comes from, and no env value", () => {
        expect(spec_commands(base()).map((command) => command.source)).toEqual([
            "requires[0].check",
            "requires[1].check",
            "requires[1].fix",
            "database.seed.migrate",
            "database.seed.fixtures",
            "services.web.wrapper",
            "services.web.install",
            "services.web.preflight",
            "services.web.command",
        ]);
        expect(spec_commands(base())[0]?.command).toBe("node --version | grep -q v22");
    });
});
