// Goal: `spinner project export|import|check|fix` through the public `run_cli` entry.
// Method: a temporary SPINNER_HOME and a temporary home directory (`HOME`); the repo is a
// clone of a bare repository made beside it; `docker` is a script on PATH that answers as a
// running Docker does, so no test asks the machine's own.
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run_cli, type CliIo } from "../cli.js";

// Each test runs several `git` commands; beside the whole suite that can pass five seconds.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let home: string;
let person: string;
let origin: string;
let api: string;
let out: string[];
let err: string[];
let io: CliIo;

function git(cwd: string, ...args: string[]): void {
    execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

function spec(path: string): string {
    return [
        "# The acme API.",
        "name: acme",
        "base: main",
        "repos:",
        `  api: { path: ${path} }`,
        "services:",
        "  api:",
        "    repo: api",
        "    runtime: host",
        `    command: ${path}/bin/serve --port \${PORT}`,
        "    host: api",
        "requires:",
        "  - { name: the marker, check: test -f marker, fix: touch marker, repo: api }",
        "",
    ].join("\n");
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "spinner-cli-project-")));
    home = join(root, "spinner");
    person = join(root, "person");
    const seed = join(root, "seed");
    mkdirSync(seed);
    git(seed, "init", "--quiet", "--initial-branch=main");
    writeFileSync(join(seed, "README.md"), "api\n");
    git(seed, "add", ".");
    git(seed, "-c", "user.name=t", "-c", "user.email=t@acme.example", "commit", "-qm", "first");
    origin = join(root, "origin.git");
    git(root, "clone", "--quiet", "--bare", seed, origin);
    api = join(person, "code", "api");
    mkdirSync(dirname(api), { recursive: true });
    git(root, "clone", "--quiet", origin, api);
    mkdirSync(join(home, "projects", "acme"), { recursive: true });
    writeFileSync(join(home, "projects", "acme", "spinner.yaml"), spec(api));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const answers = 'case "$1" in info) echo 27.0.0 ;; inspect) echo true ;; *) exit 1 ;; esac';
    writeFileSync(join(bin, "docker"), `#!/bin/sh\n${answers}\n`);
    chmodSync(join(bin, "docker"), 0o755);
    out = [];
    err = [];
    io = {
        env: { SPINNER_HOME: home, HOME: person, PATH: `${bin}:/usr/bin:/bin` },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
    };
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

/** The exported acme file, saved beside the homes; the output of the export is dropped. */
async function exported(): Promise<string> {
    const file = join(root, "acme.spinner.yaml");
    expect(await run_cli(["project", "export", "acme", "--out", file], io)).toBe(0);
    out = [];
    err = [];
    return file;
}

/** A second machine: another Spinner home and another home directory, both empty. */
function second_machine(): { home: string; person: string } {
    const other = { home: join(root, "spinner-b"), person: join(root, "person-b") };
    mkdirSync(other.person);
    io.env = { ...io.env, SPINNER_HOME: other.home, HOME: other.person };
    return other;
}

describe("spinner project export", () => {
    it("prints the file on stdout and the warnings on stderr", async () => {
        expect(await run_cli(["project", "export", "acme"], io)).toBe(0);
        const text = out.join("\n");
        expect(text).toContain("# The acme API.");
        expect(text).toContain(`api: { path: ~/code/api, url: ${origin} }`);
        expect(text).toContain("command: ${REPO_API}/bin/serve --port ${PORT}");
        expect(err).toHaveLength(1);
        expect(err[0]).toMatch(/^warning: line 5: repos\.api\.url names .*origin, a path of this/);
    });

    it("writes --out and says where; fails for an unknown project", async () => {
        const file = join(root, "out.yaml");
        expect(await run_cli(["project", "export", "acme", "--out", file], io)).toBe(0);
        expect(out).toEqual([]);
        expect(readFileSync(file, "utf8")).toContain("name: acme");
        expect(err.at(-1)).toBe(`wrote ${file}`);
        expect(await run_cli(["project", "export", "nope"], io)).toBe(1);
        expect(err.at(-1)).toBe('spinner project: no project "nope"');
        expect(await run_cli(["project"], io)).toBe(1);
        expect(err.at(-1)).toMatch(/^spinner project: usage: spinner project export <name>/);
    });
});

describe("spinner project import", () => {
    it("prints what the file holds and its commands, and asks before it imports", async () => {
        const file = await exported();
        const other = second_machine();
        const clone = join(other.person, "work", "api");
        mkdirSync(dirname(clone), { recursive: true });
        git(root, "clone", "--quiet", origin, clone);
        // The test has no terminal, so the question is answered no.
        expect(await run_cli(["project", "import", file], io)).toBe(1);
        expect(out).toEqual([
            "project acme",
            `repo api: ${origin} (${clone})`,
            `  use ${clone}`,
            "service api: on the host, repo api, " +
                "runs ${REPO_API}/bin/serve --port ${PORT}, preview api",
            "commands this file can run on this machine (3):",
            "  requires[0].check: test -f marker",
            "  requires[0].fix: touch marker",
            "  services.api.command: ${REPO_API}/bin/serve --port ${PORT}",
        ]);
        expect(err).toEqual([
            "stdin is not a terminal; pass --yes to confirm",
            "spinner project import: not imported",
        ]);
        expect(existsSync(join(other.home, "projects"))).toBe(false);
    });

    it("--yes imports with the single clone found and prints the check", async () => {
        const file = await exported();
        const other = second_machine();
        const clone = join(other.person, "work", "api");
        mkdirSync(dirname(clone), { recursive: true });
        git(root, "clone", "--quiet", origin, clone);
        expect(await run_cli(["project", "import", file, "--yes"], io)).toBe(1);
        const written = readFileSync(join(other.home, "projects", "acme", "spinner.yaml"), "utf8");
        expect(written).toContain(`api: { path: ${clone}, url: ${origin} }`);
        const check = out.slice(out.indexOf("step 3 of 3: checking this machine") + 1);
        expect(check.filter((line) => /^(ok|missing|unknown) /.test(line))).toEqual([
            `ok       repo api               ${clone}, origin ${origin}`,
            "ok       Docker answers         Docker 27.0.0",
            "ok       port 80 for the proxy  spinner-proxy runs",
            "missing  the marker             exit code 1",
        ]);
        expect(check).toContain(
            "         fix: spinner project fix acme requires.0  (Run: touch marker)",
        );
        expect(check.at(-1)).toBe("1 missing: the marker");
    });

    it("stops when a repo has no clone or several, and says which flag to give", async () => {
        const file = await exported();
        const other = second_machine();
        expect(await run_cli(["project", "import", file, "--yes"], io)).toBe(1);
        expect(err.at(-1)).toBe(
            `spinner project import: found no clone of api (${origin}); ` +
                "pass --repo api=<path>, or --clone-into <dir> to clone it",
        );
        for (const name of ["one", "two"]) {
            mkdirSync(join(other.person, name));
            git(root, "clone", "--quiet", origin, join(other.person, name, "api"));
        }
        expect(await run_cli(["project", "import", file, "--yes"], io)).toBe(1);
        expect(err.at(-1)).toMatch(/found 2 clones of api .*pass --repo api=<path>/);
        expect(existsSync(join(other.home, "projects"))).toBe(false);
        const chosen = join(other.person, "two", "api");
        writeFileSync(join(chosen, "marker"), "");
        const args = ["project", "import", file, "--yes", "--repo", `api=${chosen}`];
        expect(await run_cli(args, io)).toBe(0);
        expect(await run_cli(args, io)).toBe(1);
        expect(err.at(-1)).toMatch(/a project "acme" exists at .*pass replace: true/);
        expect(await run_cli([...args, "--replace"], io)).toBe(0);
    });

    it("--clone-into clones a repo without a clone here into <dir>/<key>", async () => {
        const file = await exported();
        const other = second_machine();
        const into = join(other.person, "clones");
        const args = ["project", "import", file, "--yes", "--clone-into", into];
        expect(await run_cli(args, io)).toBe(1);
        expect(out).toContain(`step 1 of 3: repo api: git clone ${origin} ${join(into, "api")}`);
        expect(readFileSync(join(into, "api", "README.md"), "utf8")).toBe("api\n");
    });

    it("--clone-into uses a clone that was found and does not clone again", async () => {
        const file = await exported();
        const other = second_machine();
        const clone = join(other.person, "work", "api");
        mkdirSync(dirname(clone), { recursive: true });
        git(root, "clone", "--quiet", origin, clone);
        const into = join(other.person, "clones");
        const args = ["project", "import", file, "--yes", "--clone-into", into];
        expect(await run_cli(args, io)).toBe(1);
        const written = readFileSync(join(other.home, "projects", "acme", "spinner.yaml"), "utf8");
        expect(written).toContain(`api: { path: ${clone}, url: ${origin} }`);
        expect(existsSync(join(into, "api"))).toBe(false);
    });

    it("prints the problems of a file that does not load", async () => {
        const file = join(root, "bad.yaml");
        writeFileSync(file, `${spec(api)}files:\n  ../x: y\n`);
        expect(await run_cli(["project", "import", file, "--yes"], io)).toBe(1);
        expect(err).toEqual([
            `spinner project import: ${file} does not load:`,
            '  line 15: files "../x": the path must not hold `..`, `.` or an empty part.',
        ]);
    });
});

describe("spinner project check and fix", () => {
    it("exits 1 while a line is missing and 0 after its fix", async () => {
        expect(await run_cli(["project", "check", "acme"], io)).toBe(1);
        expect(out.at(-1)).toBe("1 missing: the marker");
        out = [];
        expect(await run_cli(["project", "fix", "acme", "requires.0"], io)).toBe(0);
        expect(out).toEqual([`running touch marker (in ${api})`]);
        out = [];
        expect(await run_cli(["project", "check", "acme"], io)).toBe(0);
        expect(out).toEqual([
            `ok       repo api               ${api} (the file names no url to compare)`,
            "ok       Docker answers         Docker 27.0.0",
            "ok       port 80 for the proxy  spinner-proxy runs",
            "ok       the marker",
        ]);
    });

    it("fails for an unknown project, an unknown line and a line without a fix", async () => {
        expect(await run_cli(["project", "check", "nope"], io)).toBe(1);
        expect(err.at(-1)).toBe('spinner project: no project "nope"');
        expect(await run_cli(["project", "fix", "acme", "requires.7"], io)).toBe(1);
        expect(err.at(-1)).toBe('spinner project: the check of acme has no line "requires.7"');
        expect(await run_cli(["project", "fix", "acme", "docker"], io)).toBe(1);
        expect(err.at(-1)).toMatch(/has no fix/);
    });
});
