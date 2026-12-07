// Goal: the Library's `Code` root shows a session's worktrees read-only, lists what git
// would commit and never a file that can hold a secret, refuses every way out of a worktree,
// and takes a comment on lines that reaches the agent with the repo, the path, the lines and
// the version they are of. Method: a daemon on a temporary home with the fake pi; the
// session's repos are real git repositories this test makes under `worktrees/`; every step
// goes through the HTTP routes, and the stand-in `code` records what it was started with.
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    CODE_DIFF_LINES_MAX,
    CODE_DIR_ENTRIES_MAX,
    CODE_FILE_BYTES_MAX,
    CODE_FILE_LINES_MAX,
    code_anchor_place,
    comment_where,
    type CodeAnchor,
    type CodeChangedResponse,
    type CodeDiffResponse,
    type CodeFileResponse,
    type CodeReposResponse,
    type CodeResolveResponse,
    type CodeTreeResponse,
    type CommentResponse,
    type CommentsResponse,
    type ErrorResponse,
    type SessionSummary,
    type SpinnerEvent,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, read_session, write_session } from "../store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
/** A 1×1 PNG. */
const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQ" +
        "AAAABJRU5ErkJggg==",
    "base64",
);
/** Tracked on purpose: the list holds whether git tracks the file or not. */
const SECRET_NAMES = [
    ".env", ".env.local", ".npmrc", ".netrc", "server.pem", "tls.key", "store.p12",
    "id_rsa", "id_rsa.pub", "id_ed25519", "credentials.json", "credentials-prod.json",
];
const TILE = Array.from({ length: 30 }, (_, index) => `export const tile${index + 1} = 1;`);

let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let summary: SessionSummary;
let bin: string;
let events: SpinnerEvent[];

function repo_dir(repo: string): string {
    return join(summary.path, "worktrees", repo);
}

function git(repo: string, ...args: string[]): string {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@acme.example"];
    return execFileSync("git", [...identity, ...args], { cwd: repo_dir(repo), encoding: "utf8" });
}

function put(repo: string, path: string, content: string | Buffer): void {
    const absolute = join(repo_dir(repo), path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
}

/** A repository on `main` with one commit, then on the session's branch. */
function make_repo(repo: string, files: Record<string, string | Buffer>): void {
    mkdirSync(repo_dir(repo), { recursive: true });
    git(repo, "init", "--quiet", "--initial-branch=main");
    for (const [path, content] of Object.entries(files)) {
        put(repo, path, content);
    }
    git(repo, "add", "--all", "--force");
    git(repo, "commit", "--quiet", "-m", "base");
    git(repo, "checkout", "--quiet", "-b", "spin/code");
}

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-code-")) });
    bin = mkdtempSync(join(tmpdir(), "spinner-code-bin-"));
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
        // The editor is looked for here only: the real VS Code is never started.
        code: { path: bin, app_dirs: [] },
    });
    base = `http://127.0.0.1:${daemon.port}`;
    events = [];
    daemon.bus.subscribe((event) => events.push(event));
    summary = create_session(home, { title: "Arena" });
    const tracked: Record<string, string | Buffer> = {
        ".gitignore": "node_modules/\ndist/\n*.log\n",
        "README.md": "# arena\n",
        "src/domain/world/tile.ts": `${TILE.join("\n")}\n`,
        "src/domain/world/old-name.ts": "export const kept = 1;\n",
        "src/application/move.ts": "export function move() {}\n",
        "src/infrastructure/store.ts": "export const store = {};\n",
        "src/presentation/page.html": "<script>window.ran = true</script>\n",
        "assets/logo.png": PNG,
        "assets/blob.bin": Buffer.from([1, 2, 0, 3, 4]),
        "config/local.settings": "token = from-the-primary-checkout\n",
        ".env.example": "API_KEY=\n",
    };
    for (const name of SECRET_NAMES) {
        tracked[name] = "secret-value\n";
        tracked[`src/${name}`] = "secret-value\n";
    }
    make_repo("server", tracked);
    make_repo("web", { "src/App.tsx": "export const App = 1;\n", "only-web.md": "# web\n" });
    summary.session.base = "main";
    summary.session.repos = {
        server: { path: join(home.root, "server"), worktree: "worktrees/server", changed: false },
        web: { path: join(home.root, "web"), worktree: "worktrees/web", changed: false },
        notes: { path: join(home.root, "notes"), changed: false },
    };
    write_session(summary);
    mkdirSync(join(summary.path, "stack"), { recursive: true });
    writeFileSync(join(summary.path, "stack", "spinner.yaml"), [
        "name: arena", "base: main", "repos:",
        `  server: { path: ${join(home.root, "server")}, seed_files: [config/local.settings] }`,
        `  web: { path: ${join(home.root, "web")} }`,
        "services: {}", "",
    ].join("\n"));
});

afterEach(async () => {
    await daemon.close();
    rmSync(home.root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
});

function code_url(rest: string): string {
    return `${base}/sessions/${summary.dir}/code${rest}`;
}

function file_url(repo: string, path: string, route = "file"): string {
    return code_url(`/${repo}/${route}?path=${encodeURIComponent(path)}`);
}

async function tree(repo: string, path: string): Promise<CodeTreeResponse> {
    const response = await fetch(file_url(repo, path, "tree"));
    expect(response.status).toBe(200);
    return (await response.json()) as CodeTreeResponse;
}

async function read(repo: string, path: string): Promise<CodeFileResponse> {
    const response = await fetch(file_url(repo, path));
    expect([path, response.status]).toEqual([path, 200]);
    return (await response.json()) as CodeFileResponse;
}

/** A refusal: the status, and the sentence, which must be the whole body. */
async function refused(url: string): Promise<[number, string]> {
    const response = await fetch(url);
    const body = (await response.json()) as ErrorResponse;
    expect(Object.keys(body)).toEqual(["error"]);
    return [response.status, body.error];
}

function post(path: string, body?: unknown): Promise<Response> {
    return fetch(`${base}/sessions/${summary.dir}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function resolved(candidates: string[]): Promise<CodeResolveResponse["found"]> {
    const response = await post("/code/resolve", { candidates });
    expect(response.status).toBe(200);
    return ((await response.json()) as CodeResolveResponse).found;
}

/** Polls `check` until it is true, at most 3 s. */
async function until(check: () => boolean): Promise<void> {
    for (let poll = 0; poll < 150; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error("condition not met in time");
}

/** The fake pi's `echo: …` texts, in order. */
function echoes(): string[] {
    const texts: string[] = [];
    for (const event of events) {
        if (event.type !== "agent.event" || event.event.type !== "message_end") {
            continue;
        }
        const first = event.event.message.content[0];
        if (event.event.message.role === "assistant" && first?.type === "text") {
            texts.push(first.text);
        }
    }
    return texts;
}

describe("the Code root", () => {
    it("names the repos that have a worktree, and no other", async () => {
        const response = await fetch(code_url(""));
        const body = (await response.json()) as CodeReposResponse;
        expect(body.repos).toEqual([
            { key: "server", worktree: "worktrees/server" },
            { key: "web", worktree: "worktrees/web" },
        ]);
        expect(body.vscode).toBe(false);
        expect(await refused(file_url("notes", "", "tree"))).toEqual(
            [404, `${summary.dir} has no worktree of a repo notes`]);
        const bare = create_session(home, { title: "Bare" });
        const none = await fetch(`${base}/sessions/${bare.dir}/code`);
        expect(((await none.json()) as CodeReposResponse).repos).toEqual([]);
    });
});

describe("the tree of a directory", () => {
    it("lists what git would commit, one directory at a time", async () => {
        put("server", "src/domain/world/fresh.ts", "export const fresh = 1;\n");
        put("server", "node_modules/left-pad/index.js", "module.exports = 1;\n");
        put("server", "dist/out.js", "built\n");
        put("server", "debug.log", "noise\n");
        rmSync(join(repo_dir("server"), "src/application/move.ts"));
        symlinkSync("/etc/hosts", join(repo_dir("server"), "hosts-link"));

        const root = await tree("server", "");
        expect(root.entries.map((entry) => `${entry.kind} ${entry.name}`)).toEqual([
            "dir assets", "dir src", "file .env.example", "file .gitignore", "file README.md",
        ]);
        expect(root.more).toBe(0);
        const src = await tree("server", "src");
        expect(src.entries.map((entry) => entry.path)).toEqual([
            "src/domain", "src/infrastructure", "src/presentation",
        ]);
        const world = await tree("server", "src/domain/world");
        expect(world.entries).toEqual([
            { name: "fresh.ts", path: "src/domain/world/fresh.ts", kind: "file", bytes: 24 },
            { name: "old-name.ts", path: "src/domain/world/old-name.ts", kind: "file", bytes: 23 },
            {
                name: "tile.ts", path: "src/domain/world/tile.ts", kind: "file",
                bytes: TILE.join("\n").length + 1,
            },
        ]);
    });

    it("never lists a name that can hold a secret, a seed file or .git", async () => {
        const names = new Set<string>();
        for (const dir of ["", "src", "config"]) {
            const response = await fetch(file_url("server", dir, "tree"));
            const listing = response.status === 200
                ? ((await response.json()) as CodeTreeResponse).entries
                : [];
            for (const entry of listing) {
                names.add(entry.name);
            }
        }
        for (const hidden of [...SECRET_NAMES, ".git", "config", "local.settings"]) {
            expect([hidden, names.has(hidden)]).toEqual([hidden, false]);
        }
        expect(names.has(".env.example")).toBe(true);
        for (const name of SECRET_NAMES) {
            expect(await refused(file_url("server", name))).toEqual([
                403, `${name} is not shown: its name is on the list of files that can hold secrets`,
            ]);
        }
        expect((await refused(file_url("server", "config/local.settings")))[1]).toBe(
            "config/local.settings is not shown: the project copies it in from the primary " +
                "checkout (seed_files)",
        );
        expect(await refused(file_url("server", ".git", "tree"))).toEqual(
            [403, ".git is not shown: it is inside .git"]);
    });

    it("cuts a directory at its bound and counts the rest", async () => {
        mkdirSync(join(repo_dir("web"), "many"));
        for (let index = 0; index <= CODE_DIR_ENTRIES_MAX; index += 1) {
            writeFileSync(join(repo_dir("web"), "many", `f${index}.txt`), "");
        }
        const many = await tree("web", "many");
        expect(many.entries).toHaveLength(CODE_DIR_ENTRIES_MAX);
        expect(many.more).toBe(1);
        expect(many.entries[0]?.name).toBe("f0.txt");
    });
});

describe("a file", () => {
    it("is read as its source, with the version it is of", async () => {
        const commit = git("server", "rev-parse", "HEAD").trim();
        const tile = await read("server", "src/domain/world/tile.ts");
        expect(tile).toMatchObject({
            repo: "server", kind: "text", cut: false, commit, dirty: false,
            text: `${TILE.join("\n")}\n`,
        });
        expect(tile.absolute.endsWith("/worktrees/server/src/domain/world/tile.ts")).toBe(true);
        put("server", "src/domain/world/tile.ts", "export const tile1 = 2;\n");
        expect((await read("server", "src/domain/world/tile.ts")).dirty).toBe(true);
        // A page of the repo is its source, as JSON: nothing of it is served as a page.
        const page = await fetch(file_url("server", "src/presentation/page.html"));
        expect(page.headers.get("content-type")).toContain("application/json");
        expect(((await page.json()) as CodeFileResponse).text).toContain("<script>");
        expect((await refused(file_url("server", "src/presentation/page.html", "image")))[0])
            .toBe(415);
    });

    it("is cut at the byte bound and at the line bound, and says so", async () => {
        const line = `${"x".repeat(99)}\n`;
        put("web", "big.txt", line.repeat(Math.ceil(CODE_FILE_BYTES_MAX / 100) + 10));
        const big = await read("web", "big.txt");
        expect(big.cut).toBe(true);
        expect(big.bytes).toBeGreaterThan(CODE_FILE_BYTES_MAX);
        expect(big.text.length).toBeLessThanOrEqual(CODE_FILE_BYTES_MAX);
        expect(big.text.endsWith("x\n")).toBe(true);
        put("web", "long.txt", "a\n".repeat(CODE_FILE_LINES_MAX + 5));
        const long = await read("web", "long.txt");
        expect(long.cut).toBe(true);
        expect(long.text.split("\n")).toHaveLength(CODE_FILE_LINES_MAX + 1);
    });

    it("shows a binary file and an image without their bytes as text", async () => {
        expect(await read("server", "assets/blob.bin")).toMatchObject(
            { kind: "binary", text: "", bytes: 5 });
        expect(await read("server", "assets/logo.png")).toMatchObject(
            { kind: "image", text: "", bytes: PNG.length });
        const image = await fetch(file_url("server", "assets/logo.png", "image"));
        expect(image.headers.get("content-type")).toBe("image/png");
        expect(image.headers.get("x-content-type-options")).toBe("nosniff");
        expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
    });

    it("refuses every way out of the worktree with a sentence and no content", async () => {
        const server = repo_dir("server");
        writeFileSync(join(summary.path, "outside.txt"), "outside\n");
        symlinkSync("/etc/hosts", join(server, "hosts-link"));
        symlinkSync(join(server, ".env"), join(server, "env-link"));
        symlinkSync(join(summary.path, "outside.txt"), join(server, "src", "out-link.ts"));
        put("server", "node_modules/left-pad/index.js", "module.exports = 1;\n");
        rmSync(join(server, "src/application/move.ts"));
        const cases: [string, number, string][] = [
            ["../outside.txt", 400, "../outside.txt leaves the worktree of server"],
            ["src/../../outside.txt", 400, "src/../../outside.txt leaves the worktree of server"],
            ["/etc/hosts", 400, "/etc/hosts must be a path relative to the repo server"],
            ["hosts-link", 400, "hosts-link is a link that leaves the worktree of server"],
            [
                "src/out-link.ts", 400,
                "src/out-link.ts is a link that leaves the worktree of server",
            ],
            [
                "env-link", 403,
                "env-link is not shown: its name is on the list of files that can hold secrets",
            ],
            [".git/config", 403, ".git/config is not shown: it is inside .git"],
            ["src/.git/x", 403, "src/.git/x is not shown: it is inside .git"],
            [
                "node_modules/left-pad/index.js", 404,
                "node_modules/left-pad/index.js is not shown: git ignores it",
            ],
            ["src/application/move.ts", 404, "no file src/application/move.ts in server"],
            ["src", 400, "src is not a file"],
        ];
        for (const [path, status, sentence] of cases) {
            for (const route of ["file", "image"]) {
                const [got, said] = await refused(file_url("server", path, route));
                // The image route refuses a name that is not an image before it looks.
                expect([path, route, got === status || (route === "image" && got === 415)])
                    .toEqual([path, route, true]);
                if (route === "file") {
                    expect(said).toBe(sentence);
                }
            }
        }
        expect((await refused(file_url("server", "../web", "tree")))[0]).toBe(400);
        expect(await refused(file_url("server", "node_modules", "tree"))).toEqual(
            [404, "node_modules is not shown: git lists no file in it"]);
    });
});

describe("what the session changed", () => {
    it("lists added, modified, uncommitted and renamed files against the base", async () => {
        put("server", "src/domain/world/tile.ts", `// changed\n${TILE.join("\n")}\n`);
        put("server", "src/domain/unit.ts", "export const unit = 1;\n");
        git("server", "add", "--all");
        git("server", "commit", "--quiet", "-m", "work");
        // Uncommitted on top of the commit: one edit, one new file, one rename, one secret.
        put("server", "README.md", "# arena, edited\n");
        put("server", "src/application/fresh.ts", "export const fresh = 1;\n");
        put("server", "src/.env.local", "changed-secret\n");
        renameSync(
            join(repo_dir("server"), "src/domain/world/old-name.ts"),
            join(repo_dir("server"), "src/domain/world/new-name.ts"),
        );
        rmSync(join(repo_dir("server"), "src/infrastructure/store.ts"));
        const response = await fetch(code_url("/server/changed"));
        const body = (await response.json()) as CodeChangedResponse;
        expect(body.base).toBe(git("server", "rev-parse", "main").trim());
        expect(body.truncated).toBe(false);
        expect(body.files).toEqual([
            { path: "README.md", change: "modified" },
            { path: "src/application/fresh.ts", change: "added" },
            { path: "src/domain/unit.ts", change: "added" },
            { path: "src/domain/world/new-name.ts", change: "added" },
            { path: "src/domain/world/old-name.ts", change: "deleted" },
            { path: "src/domain/world/tile.ts", change: "modified" },
            { path: "src/infrastructure/store.ts", change: "deleted" },
        ]);
        const web = await fetch(code_url("/web/changed"));
        expect(((await web.json()) as CodeChangedResponse).files).toEqual([]);
    });
});

describe("the diff of a changed file", () => {
    async function diff(repo: string, path: string): Promise<CodeDiffResponse> {
        const response = await fetch(file_url(repo, path, "diff"));
        expect([path, response.status]).toEqual([path, 200]);
        return (await response.json()) as CodeDiffResponse;
    }
    const shape = (body: CodeDiffResponse) =>
        body.lines.map((line) => `${line.kind} ${line.line ?? "-"} ${line.text}`);

    it("compares a modified file with the session's base, uncommitted work included", async () => {
        // One line changed in a commit on the session's branch, one more left uncommitted.
        const committed = TILE.map((line, index) =>
            (index === 4 ? "export const five = 5;" : line));
        put("server", "src/domain/world/tile.ts", `${committed.join("\n")}\n`);
        git("server", "commit", "--quiet", "-am", "work");
        put("server", "src/domain/world/tile.ts", `${committed.join("\n")}\n// the end\n`);
        const body = await diff("server", "src/domain/world/tile.ts");
        expect([body.repo, body.path, body.binary, body.truncated])
            .toEqual(["server", "src/domain/world/tile.ts", false, false]);
        expect(body.base).toBe(git("server", "rev-parse", "main").trim());
        expect(shape(body)).toEqual([
            "hunk - @@ -2,7 +2,7 @@ export const tile1 = 1;",
            "context 2 export const tile2 = 1;",
            "context 3 export const tile3 = 1;",
            "context 4 export const tile4 = 1;",
            "removed - export const tile5 = 1;",
            "added 5 export const five = 5;",
            "context 6 export const tile6 = 1;",
            "context 7 export const tile7 = 1;",
            "context 8 export const tile8 = 1;",
            "hunk - @@ -28,3 +28,4 @@ export const tile27 = 1;",
            "context 28 export const tile28 = 1;",
            "context 29 export const tile29 = 1;",
            "context 30 export const tile30 = 1;",
            "added 31 // the end",
        ]);
    });

    it("shows a new untracked file as added lines, and an unchanged file as none", async () => {
        const fog = "export const FOG = true;\nexport const MIST = 0;\n";
        put("server", "src/domain/world/fog.ts", fog);
        expect(shape(await diff("server", "src/domain/world/fog.ts"))).toEqual([
            "hunk - @@ -0,0 +1,2 @@",
            "added 1 export const FOG = true;",
            "added 2 export const MIST = 0;",
        ]);
        const same = await diff("server", "README.md");
        expect([same.lines, same.binary, same.truncated]).toEqual([[], false, false]);
    });

    it("says a changed binary file is one, and stops at its bound", async () => {
        put("server", "assets/blob.bin", Buffer.from([9, 9, 0, 9]));
        const binary = await diff("server", "assets/blob.bin");
        expect([binary.lines, binary.binary]).toEqual([[], true]);
        const long = Array.from({ length: CODE_DIFF_LINES_MAX + 50 }, (_, at) => `line ${at}`);
        put("server", "src/long.ts", `${long.join("\n")}\n`);
        const cut = await diff("server", "src/long.ts");
        expect([cut.lines.length, cut.truncated]).toEqual([CODE_DIFF_LINES_MAX, true]);
    });

    it("refuses what a read of the file refuses", async () => {
        put("server", ".env", "changed-secret\n");
        expect((await refused(file_url("server", ".env", "diff")))[0]).toBe(403);
        expect((await refused(file_url("server", "config/local.settings", "diff")))[0]).toBe(403);
        expect((await refused(file_url("server", "../web/only-web.md", "diff")))[0]).toBe(400);
        expect((await refused(file_url("server", "src/ghost.ts", "diff")))[0]).toBe(404);
        expect((await refused(file_url("ghost", "README.md", "diff")))[0]).toBe(404);
    });
});

describe("the resolve request", () => {
    it("says which strings name a file or a directory, in which repo, at which lines", async () => {
        put("server", "node_modules/left-pad/index.js", "module.exports = 1;\n");
        const absolute = `${summary.path}/worktrees/web/src/App.tsx`;
        const found = await resolved([
            "src/domain",
            "src/domain/world/tile.ts",
            "src/domain/world/tile.ts:12-20",
            "src/domain/world/tile.ts#L7",
            "src/App.tsx",
            "web:only-web.md:1",
            "worktrees/web/src",
            "server:src/App.tsx",
            absolute,
            "not a path at all",
            "src/domain/missing.ts",
            "and/or",
            ".env",
            "src/.npmrc",
            "config/local.settings",
            "node_modules/left-pad/index.js",
            ".git/config",
            "../outside.txt",
            "/etc/hosts",
        ]);
        const place = (repo: string, path: string, kind: "file" | "dir", lines?: number[]) => ({
            repo, path, kind, first: lines?.[0] ?? null, last: lines?.[1] ?? null,
        });
        expect(found).toEqual([
            { candidate: "src/domain", ...place("server", "src/domain", "dir") },
            {
                candidate: "src/domain/world/tile.ts",
                ...place("server", "src/domain/world/tile.ts", "file"),
            },
            {
                candidate: "src/domain/world/tile.ts:12-20",
                ...place("server", "src/domain/world/tile.ts", "file", [12, 20]),
            },
            {
                candidate: "src/domain/world/tile.ts#L7",
                ...place("server", "src/domain/world/tile.ts", "file", [7, 7]),
            },
            // A bare path is the first repo that has it: `server` has no `src/App.tsx`.
            { candidate: "src/App.tsx", ...place("web", "src/App.tsx", "file") },
            { candidate: "web:only-web.md:1", ...place("web", "only-web.md", "file", [1, 1]) },
            { candidate: "worktrees/web/src", ...place("web", "src", "dir") },
            { candidate: absolute, ...place("web", "src/App.tsx", "file") },
        ]);
    });

    it("refuses more candidates than its bound", async () => {
        const many = Array.from({ length: 201 }, (_, index) => `src/f${index}.ts`);
        const response = await post("/code/resolve", { candidates: many });
        expect(response.status).toBe(400);
        expect(((await response.json()) as ErrorResponse).error).toBe(
            "`candidates` holds more than 200 strings");
    });
});

describe("a comment on lines of code", () => {
    async function comment_on(first: number, last: number): Promise<Response> {
        return post("/comments", {
            agent: "lead",
            text: "Name the unit of these.",
            // The page's quote, commit and flag are not trusted: the daemon reads them.
            anchor: {
                kind: "code", repo: "server", path: "src/domain/world/tile.ts", first, last,
                quote: "made up", commit: "made up", dirty: false,
            },
        });
    }

    it("goes to the agent with its place, is answered, and is resolved by him", async () => {
        expect((await post("/agents", { name: "lead", message: "ready" })).status).toBe(201);
        await until(() => echoes().length === 1);
        const commit = git("server", "rev-parse", "HEAD").trim();
        put("server", "src/domain/world/tile.ts", `${TILE.join("\n")}\n// uncommitted\n`);

        const created = await comment_on(12, 14);
        expect(created.status).toBe(201);
        const { comment, delivered } = (await created.json()) as CommentResponse;
        const anchor: CodeAnchor = {
            kind: "code",
            repo: "server",
            path: "src/domain/world/tile.ts",
            first: 12,
            last: 14,
            quote: TILE.slice(11, 14).join("\n"),
            commit,
            dirty: true,
        };
        expect(comment.anchor).toEqual(anchor);
        expect(delivered).toBeDefined();
        const stored = join(summary.path, "artifacts", "comments", "c1.json");
        expect(JSON.parse(readFileSync(stored, "utf8"))).toMatchObject({ id: "c1", anchor });

        // What the agent is told: the repo, the file it can open, the lines and their version.
        await until(() => echoes().length === 2);
        const prompt = echoes()[1] ?? "";
        expect(prompt).toContain(
            "Code comment c1 from operator on server src/domain/world/tile.ts:12-14:");
        expect(prompt).toContain("- repo: server");
        expect(prompt).toContain("/worktrees/server/src/domain/world/tile.ts\n");
        expect(prompt).toContain(
            `- lines: src/domain/world/tile.ts:12-14 (as of commit ${commit}, and the file ` +
                "had uncommitted changes)");
        expect(prompt).toContain("export const tile12 = 1;");

        // What `comments_list` reads is this route; the agent's tools answer on the others.
        const listed = await fetch(`${base}/sessions/${summary.dir}/comments`);
        const { comments } = (await listed.json()) as CommentsResponse;
        expect(comments.map((item) => [item.id, comment_where(item.anchor), item.agent]))
            .toEqual([["c1", "server src/domain/world/tile.ts:12-14", "lead"]]);
        const reply = await post("/comments/c1/reply", { author: "lead", text: "A tile is 1 m." });
        expect(reply.status).toBe(200);
        const suggested = await post("/comments/c1/suggest-resolve", {
            author: "lead", text: "Named it in the type.",
        });
        expect(((await suggested.json()) as CommentResponse).comment).toMatchObject(
            { state: "suggested", waiting_on: "operator" });
        const session = read_session(home, summary.dir);
        expect(session.ok && session.summary.session.needs_human).toBe(
            "answer code comment c1 on server src/domain/world/tile.ts:12-14");
        const done = await post("/comments/c1/resolve");
        expect(((await done.json()) as CommentResponse).comment.state).toBe("resolved");
    });

    it("refuses lines that are not there and a file that is never shown", async () => {
        expect((await post("/agents", { name: "lead", message: "ready" })).status).toBe(201);
        const past = await comment_on(29, 31);
        expect(past.status).toBe(400);
        expect(((await past.json()) as ErrorResponse).error).toBe(
            "src/domain/world/tile.ts:29-31 is past the file: it has 30 lines");
        for (const [repo, path, status] of [
            ["server", ".env", 400],
            ["server", "../web/src/App.tsx", 400],
            ["server", "assets/blob.bin", 400],
            ["server", "src/missing.ts", 404],
            ["nowhere", "src/a.ts", 404],
        ] as const) {
            const anchor = { kind: "code", repo, path, first: 1, last: 1 };
            const response = await post("/comments", { agent: "lead", text: "x", anchor });
            expect([path, response.status]).toEqual([path, status]);
        }
        const backwards = { kind: "code", repo: "server", path: "README.md", first: 3, last: 1 };
        const response = await post("/comments", { agent: "lead", text: "x", anchor: backwards });
        expect(response.status).toBe(400);
    });

    it("stays at its lines after a change above them, within the rule and not beyond", async () => {
        expect((await post("/agents", { name: "lead", message: "ready" })).status).toBe(201);
        const { comment } = (await (await comment_on(12, 14)).json()) as CommentResponse;
        const anchor = comment.anchor as CodeAnchor;
        const lines_now = async (): Promise<string[]> =>
            (await read("server", "src/domain/world/tile.ts")).text.split("\n").slice(0, -1);
        expect(code_anchor_place(await lines_now(), anchor)).toEqual({ first: 12, last: 14 });
        const above = (count: number): string =>
            `${[...Array.from({ length: count }, () => "// new"), ...TILE].join("\n")}\n`;
        put("server", "src/domain/world/tile.ts", above(5));
        expect(code_anchor_place(await lines_now(), anchor)).toEqual({ first: 17, last: 19 });
        put("server", "src/domain/world/tile.ts", above(40));
        expect(code_anchor_place(await lines_now(), anchor)).toEqual({ first: 52, last: 54 });
        put("server", "src/domain/world/tile.ts", above(41));
        expect(code_anchor_place(await lines_now(), anchor)).toBeNull();
        put("server", "src/domain/world/tile.ts", "export const rewritten = 1;\n");
        expect(code_anchor_place(await lines_now(), anchor)).toBeNull();
    });

    it("loads the comment files of both older kinds unchanged", async () => {
        const dir = join(summary.path, "artifacts", "comments");
        mkdirSync(dir, { recursive: true });
        const thread = {
            agent: "lead",
            messages: [{ author: "operator", text: "old", created: "2026-11-20T10:00:00.000Z" }],
            state: "open",
            waiting_on: "agent",
            created: "2026-11-20T10:00:00.000Z",
            updated: "2026-11-20T10:00:00.000Z",
        };
        const doc = {
            id: "c1", ...thread,
            anchor: { kind: "doc", path: "egm/x.md", quote: "a", heading: "Overview", line: 4 },
        };
        const preview = {
            id: "c2", ...thread, created: "2026-11-21T10:00:00.000Z",
            anchor: {
                kind: "preview", service: "admin", url: "http://admin.s1.localhost/", selector: null,
                text: null, component: null, source: null, rect: null, screenshot: null,
                console_errors: [],
            },
        };
        writeFileSync(join(dir, "c1.json"), JSON.stringify(doc));
        writeFileSync(join(dir, "c2.json"), JSON.stringify(preview));
        const listed = await fetch(`${base}/sessions/${summary.dir}/comments`);
        expect(((await listed.json()) as CommentsResponse).comments).toEqual([preview, doc]);
        expect(JSON.parse(readFileSync(join(dir, "c1.json"), "utf8"))).toEqual(doc);
    });
});

describe("Open in VS Code", () => {
    it("starts the `code` on PATH at the file and the line, and at a repo's root", async () => {
        const record = join(bin, "calls.txt");
        writeFileSync(join(bin, "code"), `#!/bin/sh\necho "$@" >> '${record}'\n`);
        chmodSync(join(bin, "code"), 0o755);
        const repos = (await (await fetch(code_url(""))).json()) as CodeReposResponse;
        expect(repos.vscode).toBe(true);
        const file = { repo: "server", path: "src/domain/world/tile.ts", line: 12 };
        expect((await post("/code/open", file)).status).toBe(200);
        expect((await post("/code/open", { repo: "web", path: "" })).status).toBe(200);
        const server = (await read("server", "README.md")).absolute.slice(0, -"/README.md".length);
        const web = (await read("web", "only-web.md")).absolute.slice(0, -"/only-web.md".length);
        expect(readFileSync(record, "utf8").split("\n")).toEqual([
            `--goto ${server}/src/domain/world/tile.ts:12`, web, "",
        ]);
        // The editor is never started on a path the reader would not show.
        for (const path of [".env", "../web", "/etc/hosts", ".git/config"]) {
            const response = await post("/code/open", { repo: "server", path });
            expect([path, response.status >= 400]).toEqual([path, true]);
        }
        expect(readFileSync(record, "utf8").split("\n")).toHaveLength(3);
    });

    it("says so when the machine has neither the command nor the application", async () => {
        const response = await post("/code/open", { repo: "server", path: "README.md" });
        expect(response.status).toBe(409);
        expect(((await response.json()) as ErrorResponse).error).toBe(
            "VS Code is not on this machine: no `code` on PATH and no application");
    });
});
