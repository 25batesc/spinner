// Goal: a `runtime: host` service outlives the command that started it, and that command is
// never held open by it: `start_host_service` returns at once with a live pid, the log file
// receives the output, and `stop_host_process` ends it. Method: a fake service that is a
// shell loop writing to stdout, in a temporary session directory.
import { spawn } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import { stack_down } from "./runner.js";
import {
    diagnose_host_exit,
    group_alive,
    is_spinner_leader,
    parse_process_parents,
    PROCESS_TABLE_MAX,
    protected_pids,
    process_start_time,
    kill_pids,
    processes_with_cwd_under,
    read_pid_files,
    host_command_line,
    import_error_line,
    log_shows_traceback,
    process_alive,
    run_preflight,
    start_host_service,
    stop_host_process,
    write_proxy_routes,
} from "./host-service.js";

/** Process groups this file started. Killed even when a test fails. */
const started_groups = new Set<number>();

afterEach(() => {
    for (const pid of started_groups) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // Already gone.
        }
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Already gone.
        }
    }
    started_groups.clear();
});

function detached_sleep(cwd: string, command = "sleep 60"): number {
    const child = spawn("sh", ["-c", command], {
        cwd,
        detached: true,
        stdio: "ignore",
    });
    child.unref();
    const pid = child.pid;
    if (pid === undefined) {
        throw new Error("sleep did not spawn");
    }
    started_groups.add(pid);
    return pid;
}

async function wait_for(check: () => boolean): Promise<void> {
    for (let poll = 0; poll < 50 && !check(); poll += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

describe("host services", () => {
    it("starts detached, logs, and stops", async () => {
        const session_dir = mkdtempSync(join(tmpdir(), "spinner-host-"));
        const started_at = Date.now();
        const record = start_host_service({
            name: "fake",
            service: {
                runtime: "host",
                repo: "app",
                command: 'echo "fake on $PORT"; while true; do sleep 1; done',
            },
            worktree: session_dir,
            session_dir,
            port: 23456,
            env: { EXTRA: "1" },
        });
        // Returning took no time: the loop runs on, in its own process group.
        expect(Date.now() - started_at).toBeLessThan(1_000);
        expect(record.port).toBe(23456);
        expect(record.log).toBe("log/fake.log");
        expect(process_alive(record.pid)).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(readFileSync(join(session_dir, record.log), "utf8")).toContain("fake on 23456");

        expect(await stop_host_process(record)).toBe("stopped");
        // The leader is dead but this process reaps it asynchronously; until then it answers
        // signal 0 as a zombie. The group's end is waited for the same way.
        for (let poll = 0; poll < 50 && process_alive(record.pid); poll += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(process_alive(record.pid)).toBe(false);
        for (let poll = 0; poll < 50 && group_alive(record.pid); poll += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(await stop_host_process(record)).toBe("absent");
    });

    it("writes a Traefik file-provider route to host.docker.internal and upstreams", () => {
        const home = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        const path = write_proxy_routes(
            home,
            "s17",
            [{ name: "api", host: "api", port: 21700 }],
            [{ name: "web", host: "web", prefix: "/upstream/legacy", url: "https://api.acme.example" }],
        );
        expect(existsSync(path)).toBe(true);
        const text = readFileSync(path, "utf8");
        expect(text).toContain("Host(`api.s17.localhost`)");
        expect(text).toContain("http://host.docker.internal:21700");
        expect(text).toContain("Host(`web.s17.localhost`) && PathPrefix(`/upstream/legacy`)");
        expect(text).toContain("prefixes:\n          - /upstream/legacy");
        expect(text).toContain("passHostHeader: false");
        expect(text).toContain("url: https://api.acme.example");
    });

    it("writes the same bytes as before for a session without a login", () => {
        const home = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        const routes = [{ name: "api", host: "api", port: 21700 }];
        const path = write_proxy_routes(home, "s17", routes, [], "/home/op/.spinner");
        expect(readFileSync(path, "utf8")).toMatchInlineSnapshot(`
          "# home: /home/op/.spinner
          http:
            routers:
              spinner-s17-api:
                rule: Host(\`api.s17.localhost\`)
                entryPoints:
                  - web
                service: spinner-s17-api
            services:
              spinner-s17-api:
                loadBalancer:
                  servers:
                    - url: http://host.docker.internal:21700
          "
        `);
        const with_none = write_proxy_routes(home, "s17", routes, [], "/home/op/.spinner", []);
        expect(readFileSync(with_none, "utf8")).toBe(readFileSync(path, "utf8"));
    });

    it("routes both addresses of a session that has a short name, in every rule", () => {
        const home = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        const path = write_proxy_routes(
            home,
            "s17",
            [{ name: "api", host: "api", port: 21700 }],
            [{ name: "web", host: "web", prefix: "/upstream/legacy", url: "https://api.acme.example" }],
            "/home/op/.spinner",
            [{ name: "web", host: "web", port: 7833 }],
            ["evals.atlas.localhost", "s17.localhost"],
        );
        const file = parse(readFileSync(path, "utf8")) as {
            http: { routers: Record<string, { rule: string }> };
        };
        const api = "Host(`api.evals.atlas.localhost`) || Host(`api.s17.localhost`)";
        const web = "(Host(`web.evals.atlas.localhost`) || Host(`web.s17.localhost`))";
        // The file's name and its routers' names are the session's id still.
        expect(readdirSync(home)).toEqual(["spinner-s17.yaml"]);
        expect(Object.entries(file.http.routers).map(([key, router]) => [key, router.rule]))
            .toEqual([
                ["spinner-s17-api", api],
                ["spinner-s17-web-upstream-legacy", `${web} && PathPrefix(\`/upstream/legacy\`)`],
                ["spinner-s17-web-login", `${web} && PathPrefix(\`/__spinner/\`)`],
            ]);
    });

    it("routes /__spinner/ on a login service's host to the daemon, above its own route", () => {
        const home = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        // `web` is a container service: its own route is a label, its sign-in route is here.
        // `api` is a host service: both routes are in this file. The port is the one the
        // running daemon listens on, whatever it is.
        const logins = [
            { name: "web", host: "web", port: 7833 },
            { name: "api", host: "api", port: 7833 },
        ];
        const routes = [{ name: "api", host: "api", port: 21700 }];
        const path = write_proxy_routes(home, "s17", routes, [], "/home/op/.spinner", logins);
        expect(readFileSync(path, "utf8")).toMatchInlineSnapshot(`
          "# home: /home/op/.spinner
          http:
            routers:
              spinner-s17-api:
                rule: Host(\`api.s17.localhost\`)
                entryPoints:
                  - web
                service: spinner-s17-api
              spinner-s17-web-login:
                rule: Host(\`web.s17.localhost\`) && PathPrefix(\`/__spinner/\`)
                entryPoints:
                  - web
                priority: 100000
                service: spinner-s17-web-login
              spinner-s17-api-login:
                rule: Host(\`api.s17.localhost\`) && PathPrefix(\`/__spinner/\`)
                entryPoints:
                  - web
                priority: 100000
                service: spinner-s17-api-login
            services:
              spinner-s17-api:
                loadBalancer:
                  servers:
                    - url: http://host.docker.internal:21700
              spinner-s17-web-login:
                loadBalancer:
                  servers:
                    - url: http://host.docker.internal:7833
              spinner-s17-api-login:
                loadBalancer:
                  servers:
                    - url: http://host.docker.internal:7833
          "
        `);
    });

    it("leaves a file that already says the same alone, and replaces one by a rename", () => {
        const home = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        const routes = [{ name: "api", host: "api", port: 21700 }];
        const path = write_proxy_routes(home, "s17", routes);
        const first = statSync(path);
        write_proxy_routes(home, "s17", routes);
        const second = statSync(path);
        expect([second.ino, second.mtimeMs]).toEqual([first.ino, first.mtimeMs]);
        write_proxy_routes(home, "s17", routes, [], "", [{ name: "api", host: "api", port: 7 }]);
        // A new inode: the file came by a rename, and no temporary file stays behind.
        expect(statSync(path).ino).not.toBe(first.ino);
        expect(readdirSync(home)).toEqual(["spinner-s17.yaml"]);
    });
});

describe("process groups and strays", () => {
    it("stops the group of a relative, forking command and finds strays by cwd", async () => {
        const session_dir = mkdtempSync(join(tmpdir(), "spinner-group-"));
        const worktree = join(session_dir, "worktrees", "app");
        mkdirSync(worktree, { recursive: true });
        // A relative command (no session path in its argv) that forks: one child stays in
        // the group, one escapes it with setsid, as a resource tracker does.
        const escape = "import os; os.setsid(); os.execvp('sleep', ['sleep', '600'])";
        const record = start_host_service({
            name: "forky",
            service: {
                runtime: "host",
                repo: "app",
                command: `python3 -c "${escape}" & sleep 600 & wait`,
            },
            worktree,
            session_dir,
            port: 23459,
            env: {},
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(read_pid_files(session_dir)).toEqual({
            forky: { pid: record.pid, started: record.started, session_dir },
        });
        expect(group_alive(record.pid)).toBe(true);
        const before = await processes_with_cwd_under(session_dir);
        expect(before.length).toBeGreaterThanOrEqual(3);

        expect(await stop_host_process(record)).toBe("stopped");
        expect(group_alive(record.pid)).toBe(false);
        const strays = await processes_with_cwd_under(session_dir);
        expect(strays).toHaveLength(1);
        await kill_pids(strays);
        expect(await processes_with_cwd_under(session_dir)).toEqual([]);
    });
});

describe("Spinner's env inside the wrapper", () => {
    it("wins over a value the wrapper sets", async () => {
        const session_dir = mkdtempSync(join(tmpdir(), "spinner-host-"));
        // A fake injector: sets DATABASE_URL and PORT the way Doppler would, then runs the rest.
        const wrapper = join(session_dir, "inject.sh");
        writeFileSync(wrapper, '#!/bin/sh\nDATABASE_URL=from-injector PORT=1 exec "$@"\n');
        chmodSync(wrapper, 0o755);
        const record = start_host_service({
            name: "fake",
            service: {
                runtime: "host",
                repo: "app",
                wrapper: "./inject.sh",
                command: 'echo "db=$DATABASE_URL port=$PORT quote=$QUOTED"',
            },
            worktree: session_dir,
            session_dir,
            port: 23457,
            env: { DATABASE_URL: "postgres://x/spinner_s17", QUOTED: "it's a b" },
        });
        // The shell writes the line when the machine lets it: under a full parallel run a
        // fixed 300 ms was too short. Poll, bounded at 5 s.
        const file = join(session_dir, record.log);
        let log = "";
        for (let i = 0; i < 50 && !log.includes("db="); i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            log = existsSync(file) ? readFileSync(file, "utf8") : "";
        }
        expect(log).toContain("db=postgres://x/spinner_s17 port=23457 quote=it's a b");
        await stop_host_process(record);
    });

    it("renders env after the wrapper and quotes values", () => {
        const command = { command: "python main.py" };
        const line = host_command_line("/w/run.sh acme ", { A: "x y" }, 5, command);
        expect(line).toBe("/w/run.sh acme env A='x y' PORT='5' sh -c 'python main.py'");
    });
});

describe("preflight", () => {
    it("passes with the service's env and fails with the output tail", async () => {
        const session_dir = mkdtempSync(join(tmpdir(), "spinner-host-"));
        const base = {
            name: "fake",
            worktree: session_dir,
            session_dir,
            port: 23458,
            env: { DATABASE_URL: "postgres://x/spinner_s17" },
        };
        const ok = await run_preflight({
            ...base,
            service: {
                runtime: "host",
                repo: "app",
                command: "x",
                preflight: 'test "$PORT" = 23458',
            },
        });
        expect(ok).toEqual({ ok: true, tail: "" });
        const failing = await run_preflight({
            ...base,
            service: {
                runtime: "host",
                repo: "app",
                command: "x",
                preflight:
                    'for i in $(seq 1 30); do echo "line $i"; done; ' +
                    'echo "ImportError: nope" >&2; exit 3',
            },
        });
        expect(failing.ok).toBe(false);
        const lines = failing.tail.split("\n");
        expect(lines).toHaveLength(20);
        expect(lines[0]).toBe("line 12");
        expect(lines[19]).toBe("ImportError: nope");
    });
});

describe("diagnose_host_exit", () => {
    it("names the first unresolvable hostname and the dotenv variable that holds it", async () => {
        const log = [
            "connecting to postgresql://u:p@127.0.0.1:54322/spinner_s17",
            'INFO pool host="db.internal.acme.invalid" attempt 1',
            "socket.gaierror: [Errno 8] nodename nor servname provided, or not known",
        ].join("\n");
        const dotenv = "AGENTS_DATABASE_URL=postgresql://u:p@db.internal.acme.invalid:5432/x\n";
        const diagnosis = await diagnose_host_exit(log, dotenv);
        expect(diagnosis.unresolved).toBe("db.internal.acme.invalid");
        expect(diagnosis.variable).toBe("AGENTS_DATABASE_URL");
        expect(diagnosis.tail.split("\n")).toHaveLength(3);
    });

    it("reports nothing unresolved for an ordinary crash", async () => {
        const diagnosis = await diagnose_host_exit("ImportError: nope\n", "");
        expect(diagnosis).toEqual({ tail: "ImportError: nope", unresolved: null, variable: null });
    });
});

describe("log_shows_traceback", () => {
    it("is true for a traceback that ends in an error line, false otherwise", () => {
        const crash = [
            "INFO starting",
            "Traceback (most recent call last):",
            '  File "api.py", line 83, in <module>',
            "    from gateway import create_gateway_app",
            "ImportError: cannot import name 'ModelNotMappedError' from 'litellm.exceptions'",
            "INFO reloader waiting",
        ].join("\n");
        expect(log_shows_traceback(crash)).toBe(true);
        expect(log_shows_traceback("INFO started\nWARNING retrying (gaierror)\n")).toBe(false);
        const json = '{"level": "ERROR", "exc_info": "Traceback (most recent call last):\\n' +
            '  File \\"x\\"\\nRuntimeError: generator didn\'t yield\\n"}';
        expect(log_shows_traceback(json)).toBe(true);
        const uvicorn = '{"message": "Application startup failed. Exiting."}';
        expect(log_shows_traceback(uvicorn)).toBe(true);
        expect(log_shows_traceback("Traceback (most recent call last):\n  File x\n")).toBe(false);
    });
});

describe("import_error_line", () => {
    it("finds the first missing-module line, plain or inside JSON", () => {
        expect(import_error_line("INFO ok\nModuleNotFoundError: No module named 'x'\n")).toBe(
            "ModuleNotFoundError: No module named 'x'",
        );
        const json = '{"exc_info": "Traceback\\nImportError: cannot import y\\n"}';
        expect(import_error_line(json)).toBe("ImportError: cannot import y");
        expect(import_error_line("Error: Cannot find module 'fractional-indexing'\n")).toContain(
            "Cannot find module",
        );
        expect(import_error_line("all good\n")).toBeNull();
    });
});

describe("is_spinner_leader", () => {
    it("signals only the leader Spinner started; a reused pid is absent", async () => {
        const { spawn } = await import("node:child_process");
        const leader = spawn("sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
        leader.unref();
        const pid = leader.pid ?? -1;
        try {
            await new Promise((resolve) => setTimeout(resolve, 200));
            const started = process_start_time(pid);
            expect(started).not.toBeNull();
            // The recorded start time matches: this is Spinner's process.
            expect(await is_spinner_leader({ pid, started: started ?? "" })).toBe(true);
            // A different start time means the pid was reused by a stranger: never signalled.
            const stranger = { pid, started: "Mon Jan  1 00:00:00 2001" };
            expect(await is_spinner_leader(stranger)).toBe(false);
            expect(await stop_host_process(stranger)).toBe("absent");
            // A legacy entry with no start time and no session cwd is not trusted either.
            expect(await is_spinner_leader({ pid })).toBe(false);
            // The daemon's own pid is never a service.
            const own = { pid: process.pid, started: process_start_time(process.pid) ?? "" };
            expect(await is_spinner_leader(own)).toBe(false);
            expect(await stop_host_process({ pid, started: started ?? "" })).toBe("stopped");
        } finally {
            try {
                process.kill(-pid, "SIGKILL");
            } catch {
                // Already gone.
            }
        }
    });
});

describe("a stack stop and the session's agents", () => {
    let scratch = "";

    afterEach(() => {
        if (scratch !== "") {
            rmSync(scratch, { recursive: true, force: true });
        }
    });

    it("keeps a recorded agent and its child, and stops a stray", async () => {
        scratch = mkdtempSync(join(tmpdir(), "spinner-sweep-"));
        const home: SpinnerHome = resolve_home({
            SPINNER_HOME: join(scratch, "home"),
            SPINNER_PROXY_DIR: join(scratch, "proxy"),
            SPINNER_SESSION_IDS: "home",
        });
        const summary = create_session(home, { title: "Sweep" });
        const worktree = join(summary.path, "worktrees", "app");
        mkdirSync(worktree, { recursive: true });
        const child_file = join(scratch, "child.pid");
        const agent = detached_sleep(
            summary.path,
            `sleep 60 & echo $! > ${child_file}; wait`,
        );
        const stray = detached_sleep(worktree);
        await wait_for(
            () => existsSync(child_file) && process_alive(agent) && process_alive(stray),
        );
        const child = Number.parseInt(readFileSync(child_file, "utf8").trim(), 10);
        started_groups.add(child);
        const started = process_start_time(agent);
        expect(started).not.toBeNull();
        const record_dir = join(summary.path, "agents", "lead", "pi");
        mkdirSync(record_dir, { recursive: true });
        writeFileSync(
            join(record_dir, "agent.pid"),
            `${JSON.stringify({ pid: agent, started })}\n`,
        );

        await stack_down(home, summary, () => undefined);

        expect(process_alive(stray)).toBe(false);
        expect(process_alive(agent)).toBe(true);
        expect(process_alive(child)).toBe(true);
    });

    it("keeps the caller's parent when that parent sits in the session", async () => {
        scratch = mkdtempSync(join(tmpdir(), "spinner-sweep-"));
        const proxy = join(scratch, "proxy");
        const home = resolve_home({
            SPINNER_HOME: join(scratch, "home"),
            SPINNER_PROXY_DIR: proxy,
            SPINNER_SESSION_IDS: "home",
        });
        const summary = create_session(home, { title: "Parent" });
        const worktree = join(summary.path, "worktrees", "app");
        mkdirSync(worktree, { recursive: true });
        const stray = detached_sleep(worktree);
        await wait_for(() => process_alive(stray));
        const here = dirname(fileURLToPath(import.meta.url));
        const vite = resolve(here, "../../../../node_modules/.pnpm/node_modules/.bin/vite-node");
        const script = join(scratch, "sweep-child.ts");
        const runner = resolve(here, "runner.ts");
        const home_mod = resolve(here, "../home.ts");
        const store = resolve(here, "../store/session-store.ts");
        writeFileSync(script, [
            `import { stack_down } from ${JSON.stringify(runner)};`,
            `import { resolve_home } from ${JSON.stringify(home_mod)};`,
            `import { read_session } from ${JSON.stringify(store)};`,
            "const home = resolve_home({",
            "    SPINNER_HOME: process.env.SWEEP_HOME,",
            "    SPINNER_PROXY_DIR: process.env.SWEEP_PROXY,",
            "    SPINNER_SESSION_IDS: 'home',",
            "});",
            "const read = read_session(home, process.env.SWEEP_DIR ?? '');",
            "if (!read.ok) { process.stderr.write(read.error); process.exit(2); }",
            "await stack_down(home, read.summary, () => undefined);",
            "",
        ].join("\n"));
        const marker = join(scratch, "parent.out");
        const shell = spawn(
            "sh",
            ["-c", '"$SWEEP_VITE" "$SWEEP_SCRIPT"; echo alive > "$SWEEP_MARKER"'],
            {
                cwd: summary.path,
                detached: true,
                stdio: ["ignore", "pipe", "pipe"],
                env: {
                    ...process.env,
                    SWEEP_HOME: home.root,
                    SWEEP_PROXY: proxy,
                    SWEEP_DIR: summary.dir,
                    SWEEP_VITE: vite,
                    SWEEP_SCRIPT: script,
                    SWEEP_MARKER: marker,
                },
            },
        );
        const shell_pid = shell.pid;
        if (shell_pid !== undefined) {
            started_groups.add(shell_pid);
        }
        const code = await new Promise<number | null>((resolve) => {
            shell.once("exit", resolve);
        });
        expect(code).toBe(0);
        expect(readFileSync(marker, "utf8")).toBe("alive\n");
        expect(process_alive(stray)).toBe(false);
        expect(shell_pid === undefined ? false : process_alive(shell_pid)).toBe(false);
    });

    it("drops a stale record and does not protect the pid it names", async () => {
        scratch = mkdtempSync(join(tmpdir(), "spinner-sweep-"));
        const home = resolve_home({
            SPINNER_HOME: join(scratch, "home"),
            SPINNER_PROXY_DIR: join(scratch, "proxy"),
            SPINNER_SESSION_IDS: "home",
        });
        const summary = create_session(home, { title: "Stale" });
        const live = detached_sleep(summary.path);
        await wait_for(() => process_alive(live));
        const dead_dir = join(summary.path, "agents", "gone", "pi");
        const wrong_dir = join(summary.path, "agents", "lead", "pi");
        mkdirSync(dead_dir, { recursive: true });
        mkdirSync(wrong_dir, { recursive: true });
        writeFileSync(
            join(dead_dir, "agent.pid"),
            `${JSON.stringify({ pid: 999_999, started: "Mon Jan  1 00:00:00 2001" })}\n`,
        );
        writeFileSync(
            join(wrong_dir, "agent.pid"),
            `${JSON.stringify({ pid: live, started: "Mon Jan  1 00:00:00 2001" })}\n`,
        );

        await stack_down(home, summary, () => undefined);

        expect(process_alive(live)).toBe(false);
        expect(existsSync(join(dead_dir, "agent.pid"))).toBe(false);
        expect(existsSync(join(wrong_dir, "agent.pid"))).toBe(false);
    });
});

describe("protected_pids", () => {
    it("keeps roots, descendants, the caller and its ancestors", () => {
        const table = [
            { pid: 10, ppid: 1 },
            { pid: 11, ppid: 10 },
            { pid: 12, ppid: 11 },
            { pid: 20, ppid: 1 },
            { pid: 21, ppid: 20 },
            { pid: 30, ppid: 1 },
        ];
        const kept = protected_pids(table, [20], 12);
        expect(kept).not.toBeNull();
        expect([...(kept ?? [])].sort((a, b) => a - b)).toEqual([10, 11, 12, 20, 21]);
    });

    it("walks a deep chain and keeps a root missing from the table", () => {
        const table = [];
        for (let pid = 2; pid <= 40; pid += 1) {
            table.push({ pid, ppid: pid - 1 });
        }
        const kept = protected_pids(table, [99], 40);
        expect(kept).not.toBeNull();
        expect(kept?.has(99)).toBe(true);
        expect(kept?.has(2)).toBe(true);
        expect(kept?.has(40)).toBe(true);
        expect(kept?.has(1)).toBe(false);
    });

    it("stops on a cycle and refuses a table past the bound", () => {
        const cycle = [
            { pid: 5, ppid: 6 },
            { pid: 6, ppid: 5 },
        ];
        const kept = protected_pids(cycle, [5], 6);
        expect([...(kept ?? [])].sort()).toEqual([5, 6]);
        const overflow = Array.from({ length: PROCESS_TABLE_MAX + 1 }, (_, index) => ({
            pid: index + 2,
            ppid: 1,
        }));
        expect(protected_pids(overflow, [2], 3)).toBeNull();
        expect(parse_process_parents(`${"1 0\n".repeat(PROCESS_TABLE_MAX + 1)}`)).toBeNull();
    });
});
