// Goal: `POST /sessions/:dir/shots` takes exactly the picture that was asked for, keeps it
// under a name that sorts with one index line, and answers a sentence for everything it
// cannot do. Method: a daemon on a temp home with a clock the test sets and a fake engine
// that records what it was asked and answers a generated PNG; no browser runs here. A
// session's stack is "up" by its file, the seam the stack tests use.
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    SHOT_BYTES_MAX,
    SHOT_INDEX,
    SHOT_RUNNING_MAX,
    SHOT_WAITING_MAX,
    type ShotIndexLine,
    type ShotRequest,
    type ShotResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { SESSION_SPEC } from "../stack/runner.js";
import { create_session, write_session } from "../store/session-store.js";
import { ShotRefused, type ShootRequest, type ShootResult } from "./engine.js";
import { png_of } from "./png-fixture.js";

const PNG = png_of(4, 3, [10, 20, 30]);

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let logged: string[];
let asked: ShootRequest[];
/** What the fake engine does with the next calls; the default answers `PNG`. */
let shoot: (request: ShootRequest) => Promise<ShootResult>;

const answer = (request: ShootRequest, more: Partial<ShootResult> = {}): ShootResult => ({
    png: PNG,
    url: request.url,
    title: "A page",
    console_errors: [],
    notes: [],
    ...more,
});

function post(dir: string, body: ShotRequest | string, author = "lead"): Promise<Response> {
    return fetch(`${base}/sessions/${dir}/shots?author=${author}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

async function taken(dir: string, body: ShotRequest, author = "lead"): Promise<ShotResponse> {
    const response = await post(dir, body, author);
    expect(response.status).toBe(201);
    // SAFETY: the route answers a `ShotResponse` with 201.
    return (await response.json()) as ShotResponse;
}

async function refused(dir: string, body: ShotRequest | string): Promise<string> {
    const response = await post(dir, body);
    // SAFETY: every refusal of the daemon is an `ErrorResponse`.
    const { error } = (await response.json()) as { error: string };
    return `${response.status} ${error}`;
}

function index_of(path: string): ShotIndexLine[] {
    const file = join(path, SHOT_INDEX);
    if (!existsSync(file)) {
        return [];
    }
    return readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        // SAFETY: the daemon wrote each line as a `ShotIndexLine`.
        .map((line) => JSON.parse(line) as ShotIndexLine);
}

/** A session with `artifacts/page.html`. */
function session(title = "Shop work"): { dir: string; path: string } {
    const summary = create_session(home, { title });
    mkdirSync(join(summary.path, "artifacts"), { recursive: true });
    writeFileSync(join(summary.path, "artifacts", "page.html"), "<title>x</title>");
    return { dir: summary.dir, path: summary.path };
}

const SPEC = [
    "name: acme",
    "base: main",
    "repos: {}",
    "accounts:",
    "  dev: { label: Your acme dev account, fields: [email, password] }",
    "services:",
    "  web:",
    "    image: acme/web",
    "    port: 3000",
    "    host: web",
    "    login:",
    "      account: dev",
    "      page: /auth/signIn",
    "      fill:",
    "        - { field: email, into: 'input[type=\"email\"]' }",
    "        - { field: password, into: 'input[type=\"password\"]' }",
    "      submit: button.sign-in",
    "      left: /auth",
    "  admin: { image: acme/admin, port: 3001, host: admin }",
    "  worker: { image: acme/worker, port: 3002 }",
    "",
].join("\n");

/** A session of the project `acme` whose file says its stack is `state`. */
function session_with_stack(state: "up" | "down"): { dir: string; path: string } {
    mkdirSync(join(home.root, "projects", "acme"), { recursive: true });
    writeFileSync(join(home.root, "projects", "acme", "spinner.yaml"), SPEC);
    const summary = create_session(home, { title: "Webshop" });
    mkdirSync(join(summary.path, "stack"), { recursive: true });
    writeFileSync(join(summary.path, SESSION_SPEC), SPEC);
    summary.session.project = "acme";
    summary.session.stack = {
        state,
        hosts: { web: "web.s001.localhost", admin: "admin.s001.localhost" },
    };
    write_session(summary);
    return { dir: summary.dir, path: summary.path };
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "spinner-shots-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    mkdirSync(home.root);
    logged = [];
    asked = [];
    shoot = async (request) => answer(request);
    daemon = await start_daemon({
        home,
        port: 0,
        log: (line) => logged.push(line),
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => {},
        ui_dir: null,
        observe_interval_ms: 60_000,
        now: () => new Date("2026-12-04T15:30:12Z"),
        shots: {
            shoot: (request) => {
                asked.push(request);
                return shoot(request);
            },
        },
    });
    base = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

describe("a picture of a file", () => {
    it("is saved in a folder per day under a name that sorts, with one index line", async () => {
        const { dir, path } = session();
        const shot = await taken(dir, { file: "artifacts/page.html" });
        const file = "artifacts/shots/20261204/153012-lead-file-page-1440-dark.png";
        expect(shot).toEqual({
            file,
            url: pathToFileURL(realpathSync(join(path, "artifacts", "page.html"))).href,
            title: "A page",
            width: 1440,
            height: 900,
            scale: 2,
            theme: "dark",
            bytes: PNG.length,
            console_errors: [],
            notes: [],
            png: PNG.toString("base64"),
        });
        expect(readFileSync(join(path, file)).equals(PNG)).toBe(true);
        expect(asked).toEqual([
            {
                url: shot.url,
                width: 1440,
                height: 900,
                scale: 2,
                theme: "dark",
                selector: null,
                wait: null,
            },
        ]);
        expect(index_of(path)).toEqual([
            {
                file,
                url: shot.url,
                title: "A page",
                width: 1440,
                height: 900,
                scale: 2,
                theme: "dark",
                bytes: PNG.length,
                agent: "lead",
                target: { kind: "file", file: "artifacts/page.html" },
                selector: null,
                pair: null,
                label: null,
                time: "2026-12-04T15:30:12.000Z",
            },
        ]);
    });

    it("gives a name that exists a counter, and puts label, theme and pair in it", async () => {
        const { dir, path } = session();
        const first = await taken(dir, { file: "artifacts/page.html" });
        const second = await taken(dir, { file: join(path, "artifacts", "page.html") });
        expect(second.file).toBe(first.file.replace(".png", "-2.png"));
        const third = await taken(
            dir,
            {
                file: "artifacts/page.html",
                size: "390x844",
                theme: "light",
                scale: 1,
                selector: "main .card",
                wait: "main",
                pair: "after",
                label: "settings-open",
            },
            "ui-builder",
        );
        expect(third.file).toBe(
            "artifacts/shots/20261204/153012-ui-builder-file-settings-open-390-light-after.png",
        );
        expect(asked[2]).toMatchObject({
            width: 390,
            height: 844,
            scale: 1,
            theme: "light",
            selector: "main .card",
            wait: "main",
        });
        expect(index_of(path).map((line) => [line.agent, line.pair, line.label, line.selector]))
            .toEqual([
                ["lead", null, null, null],
                ["lead", null, null, null],
                ["ui-builder", "after", "settings-open", "main .card"],
            ]);
        expect(readdirSync(join(path, "artifacts", "shots")).sort())
            .toEqual(["20261204", "index.jsonl"]);
    });

    it("takes a file of a worktree and records the change and the commit", async () => {
        const summary = create_session(home, { title: "Atlas" });
        const worktree = join(summary.path, "worktrees", "app");
        mkdirSync(worktree, { recursive: true });
        const git = (...args: string[]): string =>
            execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@acme.example", ...args], {
                cwd: worktree,
                encoding: "utf8",
            });
        git("init", "--quiet", "--initial-branch=main");
        writeFileSync(join(worktree, "index.html"), "<title>app</title>");
        git("add", "index.html");
        git("commit", "--quiet", "-m", "page");
        const commit = git("rev-parse", "HEAD").trim();
        summary.session.repos = {
            app: { path: join(root, "app"), worktree: "worktrees/app", changed: false },
        };
        summary.session.agents = {
            ui: { harness: "rpc", model: "default", process: "idle", repo: "app" },
        };
        write_session(summary);

        const clean = await taken(summary.dir, { file: join(worktree, "index.html") }, "ui");
        expect(clean.file).toContain("-ui-file-index-1440-dark.png");
        writeFileSync(join(worktree, "draft.css"), "body {}");
        await taken(summary.dir, { file: "worktrees/app/index.html" });
        expect(index_of(summary.path).map((line) => [
            line.target,
            line.change,
            line.repo,
            line.worktrees,
        ])).toEqual([
            [
                { kind: "file", file: "worktrees/app/index.html" },
                "c1",
                "app",
                [{ repo: "app", commit, dirty: false }],
            ],
            [
                { kind: "file", file: "worktrees/app/index.html" },
                "c1",
                undefined,
                [{ repo: "app", commit, dirty: true }],
            ],
        ]);
    });

    it("refuses a file outside the session, a link out of it, and what is not HTML", async () => {
        const { dir, path } = session();
        writeFileSync(join(root, "outside.html"), "<title>secret</title>");
        symlinkSync(join(root, "outside.html"), join(path, "artifacts", "link.html"));
        writeFileSync(join(path, "artifacts", "notes.md"), "# notes");
        expect(await refused(dir, { file: join(root, "outside.html") }))
            .toMatch(/^400 The file .*outside\.html is outside this session/);
        expect(await refused(dir, { file: "artifacts/link.html" }))
            .toMatch(/^400 The file artifacts\/link\.html is outside this session/);
        expect(await refused(dir, { file: "../../../outside.html" }))
            .toMatch(/^400 The file .* is outside this session/);
        expect(await refused(dir, { file: "artifacts/notes.md" }))
            .toMatch(/^400 artifacts\/notes\.md is not an HTML file/);
        expect(await refused(dir, { file: "artifacts/missing.html" }))
            .toMatch(/^404 There is no file artifacts\/missing\.html/);
        expect(asked).toEqual([]);
        expect(existsSync(join(path, "artifacts", "shots"))).toBe(false);
    });
});

describe("a picture of a URL", () => {
    it("names the file by the host and the path", async () => {
        const { dir, path } = session();
        const shot = await taken(dir, { url: "http://127.0.0.1:5198/settings/profile?tab=1" });
        expect(shot.file).toBe(
            "artifacts/shots/20261204/153012-lead-127-0-0-1-5198-settings-profile-1440-dark.png",
        );
        expect(asked[0]?.url).toBe("http://127.0.0.1:5198/settings/profile?tab=1");
        expect(index_of(path)[0]?.target).toEqual({
            kind: "url",
            url: "http://127.0.0.1:5198/settings/profile?tab=1",
        });
        const site = await taken(dir, { url: "https://acme.example" });
        expect(site.file).toContain("-lead-acme-example-root-1440-dark.png");
    });

    it("takes http and https only", async () => {
        const { dir } = session();
        expect(await refused(dir, { url: "file:///etc/hosts" })).toBe(
            "400 `url` takes http and https only; name a file of the session in `file`.",
        );
        expect(await refused(dir, { url: "ftp://acme.example/x" }))
            .toBe("400 `url` takes http and https only.");
        expect(await refused(dir, { url: "settings" })).toMatch(/^400 `url` must be a whole/);
        expect(asked).toEqual([]);
    });
});

describe("a picture of a service", () => {
    it("goes to the session's own preview host, and says when a sign-in is missing", async () => {
        const { dir, path } = session_with_stack("up");
        const web = await taken(dir, { service: "web", path: "/orders?open=1" });
        expect(asked[0]?.url).toBe("http://web.s001.localhost/orders?open=1");
        expect(web.file)
            .toBe("artifacts/shots/20261204/153012-lead-web-orders-open-1-1440-dark.png");
        expect(web.notes).toHaveLength(1);
        expect(web.notes[0]).toContain("The service web needs a sign-in");
        expect(web.notes[0]).toContain("Signed-in pictures come with the next step.");
        const admin = await taken(dir, { service: "admin" });
        expect(asked[1]?.url).toBe("http://admin.s001.localhost/");
        expect(admin.file).toContain("-lead-admin-root-1440-dark.png");
        expect(admin.notes).toEqual([]);
        expect(index_of(path)[0]?.target)
            .toEqual({ kind: "service", service: "web", path: "/orders?open=1" });
    });

    it("answers what to do when the stack is down or the service has no page", async () => {
        const down = session_with_stack("down");
        expect(await refused(down.dir, { service: "web" })).toBe(
            "409 The stack is not up; bring it up with `stack` `up`, then take the picture again.",
        );
        expect(await refused(down.dir, { service: "worker" })).toBe(
            "409 The service worker has no host, so it has no page; the services with a host " +
                "are: web, admin.",
        );
        expect(await refused(down.dir, { service: "shop" })).toBe(
            "404 This session has no service shop; its services with a host are: web, admin.",
        );
        expect(await refused(down.dir, { service: "web", path: "//acme.example/x" }))
            .toMatch(/^400 `path` must be a path on the service's host/);
        const bare = session();
        expect(await refused(bare.dir, { service: "web" })).toBe(
            "409 This session has no stack, so it has no service web; name a `file` or a `url` " +
                "instead.",
        );
        expect(asked).toEqual([]);
    });
});

describe("what the route refuses", () => {
    it("answers one sentence for a body it cannot use", async () => {
        const { dir } = session();
        const one =
            "400 Name exactly one of `service`, `file` and `url`: one call takes one picture.";
        expect(await refused(dir, { file: "artifacts/page.html", url: "http://acme.example" }))
            .toBe(one);
        expect(await refused(dir, {})).toBe(one);
        expect(await refused(dir, "not json")).toMatch(/^400 The body must be a JSON object/);
        expect(await refused(dir, JSON.stringify({ file: "x".repeat(17_000) })))
            .toMatch(/^400 The body must be a JSON object/);
        expect(await refused(dir, { url: "http://acme.example", path: "/x" }))
            .toBe("400 `path` goes with `service`; a `url` carries its own path.");
        for (const size of ["100x100", "2561x900", "1440x1601", "wide"]) {
            expect(await refused(dir, { file: "artifacts/page.html", size }))
                .toMatch(/^400 `size` must be `<width>x<height>` in CSS pixels, width 320 to 2560/);
        }
        expect(await refused(dir, { file: "artifacts/page.html", label: "My Label" }))
            .toBe("400 `label` must be 1 to 40 characters of a-z, 0-9 and `-`.");
        expect(await refused(dir, '{"file":"artifacts/page.html","theme":"sepia"}'))
            .toBe("400 `theme` must be `dark` or `light`.");
        expect(await refused(dir, '{"file":"artifacts/page.html","scale":3}'))
            .toBe("400 `scale` must be `1` or `2`.");
        expect(await refused(dir, '{"file":"artifacts/page.html","pair":"during"}'))
            .toBe("400 `pair` must be `before` or `after`.");
        expect(await refused("s999-nope", { file: "artifacts/page.html" }))
            .toBe("404 no session s999-nope");
        expect(asked).toEqual([]);
    });

    it("refuses one picture past 32 MiB and keeps nothing of it", async () => {
        const { dir, path } = session();
        shoot = async (request) =>
            answer(request, { png: Buffer.concat([PNG, Buffer.alloc(33 * 1024 * 1024)]) });
        expect(SHOT_BYTES_MAX).toBe(32 * 1024 * 1024);
        expect(await refused(dir, { file: "artifacts/page.html" })).toBe(
            "413 The picture is 33.0 MiB, past the 32 MiB one picture may have, and was not " +
                "saved; clip it by `selector`, or take a smaller `size` or `scale` 1.",
        );
        expect(existsSync(join(path, "artifacts", "shots"))).toBe(false);
    });

    it("hands on the engine's sentence, and never a stack trace", async () => {
        const { dir, path } = session();
        shoot = () => Promise.reject(new ShotRefused("There is no browser: install one.", 503));
        expect(await refused(dir, { file: "artifacts/page.html" }))
            .toBe("503 There is no browser: install one.");
        shoot = () => Promise.reject(new Error("socket hang up\n    at Object.<anonymous>"));
        expect(await refused(dir, { file: "artifacts/page.html" })).toBe(
            "500 The picture could not be taken (socket hang up at Object.<anonymous>); take " +
                "it again.",
        );
        expect(logged.some((line) => line.includes("socket hang up"))).toBe(true);
        expect(index_of(path)).toEqual([]);
    });

    it("bounds the console lines of an answer: 10 lines of 200 characters", async () => {
        const { dir } = session();
        const lines = Array.from({ length: 14 }, (_, at) => `error ${at}\n${"x".repeat(500)}`);
        shoot = async (request) => answer(request, { console_errors: lines });
        const shot = await taken(dir, { file: "artifacts/page.html" });
        expect(shot.console_errors).toHaveLength(10);
        expect(shot.console_errors.every((line) => line.length <= 200)).toBe(true);
        expect(shot.console_errors[0]).toMatch(/^error 0 x+…$/);
    });

    it("takes four at a time, lets sixteen wait, and refuses the next in a sentence", async () => {
        const { dir, path } = session();
        const release: (() => void)[] = [];
        shoot = (request) =>
            new Promise((resolve) => release.push(() => resolve(answer(request))));
        const bound = SHOT_RUNNING_MAX + SHOT_WAITING_MAX;
        const calls = Array.from({ length: bound }, (_, at) =>
            post(dir, { file: "artifacts/page.html", label: `n${at}` }));
        await expect.poll(() => asked.length).toBe(SHOT_RUNNING_MAX);
        // The fifth to the twentieth wait in line; they reach the daemon before the next.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(asked.length).toBe(SHOT_RUNNING_MAX);
        expect(await refused(dir, { file: "artifacts/page.html" })).toBe(
            "429 20 pictures are being taken or wait for their turn already; take this one " +
                "again in a moment.",
        );
        for (let done = 0; done < bound; done += 1) {
            await expect.poll(() => release.length).toBeGreaterThan(done);
            release[done]?.();
        }
        const statuses = (await Promise.all(calls)).map((response) => response.status);
        expect(statuses).toEqual(Array.from({ length: bound }, () => 201));
        expect(index_of(path)).toHaveLength(bound);
    });

    it("sits behind the gate like every route", async () => {
        const { dir } = session();
        const response = await fetch(`${base}/sessions/${dir}/shots`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: "http://web.s001.localhost" },
            body: JSON.stringify({ file: "artifacts/page.html" }),
        });
        expect(response.status).toBe(403);
        expect(asked).toEqual([]);
    });
});
