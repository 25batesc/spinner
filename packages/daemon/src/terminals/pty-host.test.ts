// Goal: the terminal host's own rules hold without a daemon: one host per home, proved
// by a record in that home; bounded frames; the newest client wins; the limits; the idle
// exit. Method: the host in this process on a temp home with a pty module that starts
// nothing, and the daemon's own link as the client. `afterEach` stops every host.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    FRAME_BYTES_MAX,
    SESSION_TERMINALS_MAX,
    SOCKET_PATH_BYTES_MAX,
    TERMINALS_TOTAL_MAX,
} from "./bounds.js";
import { encode_frame, FrameDecoder } from "./frames.js";
import { until } from "./host-fixture.js";
import { HostLink } from "./link.js";
import { PtyHost } from "./pty-host.js";
import type { PtyModule } from "./pty.js";
import {
    live_record,
    process_started,
    read_record,
    record_path,
    terminal_protected_pids,
} from "./record.js";
import { HOST_PROTOCOL, type HostEvent, type HostReply } from "./wire.js";

/** Above the largest pid macOS gives (99998), so ending a "shell" signals nothing. */
const FAKE_PID_BASE = 4_000_000;

function fake_pty(): PtyModule {
    let next = FAKE_PID_BASE;
    return {
        spawn() {
            next += 1;
            return {
                pid: next,
                process: "sh",
                onData: () => undefined,
                onExit: () => undefined,
                write: () => undefined,
                resize: () => undefined,
                kill: () => undefined,
            };
        },
    };
}

describe("frames", () => {
    it("gives whole frames from split chunks and refuses one over the bound", () => {
        const body = Buffer.from([0, 255, 10, 13]);
        const bytes = Buffer.concat([
            encode_frame({ t: "output", id: "a" }, body),
            encode_frame({ t: "ping", n: 7 }),
        ]);
        const decoder = new FrameDecoder();
        const first = decoder.push(bytes.subarray(0, 11));
        expect(first).toEqual({ ok: true, frames: [] });
        const rest = decoder.push(bytes.subarray(11));
        expect(rest.ok && rest.frames.map((frame) => frame.header)).toEqual([
            { t: "output", id: "a" },
            { t: "ping", n: 7 },
        ]);
        expect(rest.ok && rest.frames[0]?.body.equals(body)).toBe(true);

        const prefix = Buffer.alloc(8);
        prefix.writeUInt32BE(16, 0);
        prefix.writeUInt32BE(FRAME_BYTES_MAX, 4);
        expect(new FrameDecoder().push(prefix).ok).toBe(false);
        expect(() => encode_frame({ t: "input", id: "a" }, Buffer.alloc(FRAME_BYTES_MAX))).toThrow(
            /over the limit/,
        );
    });
});

describe("terminal host", { timeout: 30_000 }, () => {
    const homes: string[] = [];
    const hosts: PtyHost[] = [];
    const stopped = new Set<PtyHost>();

    afterEach(async () => {
        for (const host of hosts.splice(0)) {
            await host.stop("the test ended");
        }
        for (const home of homes.splice(0)) {
            rmSync(home, { recursive: true, force: true });
        }
    });

    function new_home(prefix = "spinner-ptyhost-"): string {
        const home = mkdtempSync(join(tmpdir(), prefix));
        homes.push(home);
        return home;
    }

    function new_host(home_root: string, idle_ms = 60_000): PtyHost {
        const host: PtyHost = new PtyHost({
            home_root,
            build: "test",
            idle_ms,
            log: () => undefined,
            load_pty: async () => fake_pty(),
            on_stopped: () => stopped.add(host),
        });
        hosts.push(host);
        return host;
    }

    interface Seen {
        events: HostEvent[];
        closed: boolean;
    }

    interface Client extends Seen {
        link: HostLink;
    }

    async function client_of(home_root: string, protocol = HOST_PROTOCOL): Promise<Client> {
        const seen: Seen = { events: [], closed: false };
        const link = await HostLink.connect(read_record(home_root)?.socket ?? "", {
            on_event: (event) => seen.events.push(event),
            on_closed: () => {
                seen.closed = true;
            },
        });
        if (link === null) {
            throw new Error("the host does not listen");
        }
        const hello = await link.request({ t: "hello", protocol, build: "test" });
        expect(hello.reply.protocol).toBe(HOST_PROTOCOL);
        return {
            link,
            get events() {
                return seen.events;
            },
            get closed() {
                return seen.closed;
            },
        };
    }

    async function create(client: Client, dir: string, n: number): Promise<HostReply> {
        const { reply } = await client.link.request({
            t: "create",
            terminal: {
                id: `${dir}-${n}`, dir, slot: "terminal", where: "session", title: "session",
                cwd: "/", cols: 80, rows: 24,
            },
            shell: "/bin/sh",
            args: [],
            env: {},
        });
        return reply;
    }

    it("claims its home by a record, and a second host on that home does not start", async () => {
        const home = new_home();
        expect(await new_host(home).start()).toBe(true);
        const record = live_record(home);
        expect(record).toMatchObject({ home, pid: process.pid, protocol: HOST_PROTOCOL });
        expect(record?.started).toBe(process_started(process.pid));
        // A live process holds the record, so a second host leaves the home alone.
        const other = spawn("sleep", ["30"]);
        try {
            writeFileSync(record_path(home), JSON.stringify({
                ...record, pid: other.pid, started: process_started(other.pid ?? 0),
            }));
            expect(await new_host(home).start()).toBe(false);
            expect(read_record(home)?.pid).toBe(other.pid);
        } finally {
            other.kill("SIGKILL");
        }
    });

    it("replaces a record whose process is gone or is another process, never another home's",
        async () => {
            const home = new_home();
            mkdirSync(join(home, "run"), { recursive: true });
            const stale = {
                home, pid: FAKE_PID_BASE, started: "Mon Jan  1 00:00:00 2024",
                socket: join(home, "run", "pty-host.sock"), protocol: HOST_PROTOCOL, build: "old",
            };
            // The pid is gone.
            writeFileSync(record_path(home), JSON.stringify(stale));
            expect(live_record(home)).toBeNull();
            // The pid is alive but it is another process: the start time differs.
            writeFileSync(record_path(home), JSON.stringify({ ...stale, pid: process.ppid }));
            expect(live_record(home)).toBeNull();
            expect(terminal_protected_pids(home)).toEqual({ host: 0, shells: [] });
            const first = new_host(home);
            expect(await first.start()).toBe(true);
            expect(live_record(home)?.pid).toBe(process.pid);
            await first.stop("next case");

            // A copied home brings the record of the home it was copied from: a live host,
            // and not this home's. It is not used, not protected and not signalled.
            const origin = new_home();
            expect(await new_host(origin).start()).toBe(true);
            const copy = new_home();
            mkdirSync(join(copy, "run"), { recursive: true });
            writeFileSync(record_path(copy), readFileSync(record_path(origin)));
            writeFileSync(
                join(copy, "run", "pty-shells.json"),
                JSON.stringify({ host: process.pid, pids: [process.ppid] }),
            );
            expect(read_record(copy)).toBeNull();
            expect(live_record(copy)).toBeNull();
            expect(terminal_protected_pids(copy)).toEqual({ host: 0, shells: [] });
            expect(live_record(origin)?.home).toBe(origin);
        },
    );

    it("puts the socket under the temp directory when the home's path is too long", async () => {
        const home = join(new_home(), "a".repeat(60), "b".repeat(40));
        mkdirSync(home, { recursive: true });
        expect(Buffer.byteLength(join(home, "run", "pty-host.sock"))).toBeGreaterThan(
            SOCKET_PATH_BYTES_MAX,
        );
        expect(await new_host(home).start()).toBe(true);
        const socket = read_record(home)?.socket ?? "";
        homes.push(join(socket, ".."));
        expect(socket.startsWith(join(home, "run"))).toBe(false);
        expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(SOCKET_PATH_BYTES_MAX);
        const client = await client_of(home);
        expect((await client.link.request({ t: "ping" })).reply.ok).toBe(true);
        client.link.close();
    });

    it("closes a connection that announces a frame over the bound, and keeps serving", async () => {
        const home = new_home();
        expect(await new_host(home).start()).toBe(true);
        const raw = connect(read_record(home)?.socket ?? "");
        const prefix = Buffer.alloc(8);
        prefix.writeUInt32BE(64, 0);
        prefix.writeUInt32BE(FRAME_BYTES_MAX, 4);
        const closed = new Promise<void>((done) => raw.once("close", () => done()));
        raw.write(prefix);
        await closed;
        // A frame that is not `hello` first is closed the same way.
        const rude = connect(read_record(home)?.socket ?? "");
        const refused = new Promise<void>((done) => rude.once("close", () => done()));
        rude.write(encode_frame({ t: "list", n: 1 }));
        await refused;
        const client = await client_of(home);
        expect((await client.link.request({ t: "list" })).reply.terminals).toEqual([]);
        client.link.close();
    });

    it("gives the host to the newest client and tells the earlier one", async () => {
        const home = new_home();
        expect(await new_host(home).start()).toBe(true);
        const first = await client_of(home);
        expect((await create(first, "s001", 1)).ok).toBe(true);
        const second = await client_of(home);
        await until(() => first.closed);
        expect(first.events).toContainEqual({ t: "bye", reason: "replaced" });
        const listed = (await second.link.request({ t: "list" })).reply;
        expect(listed.terminals?.map((one) => one.id)).toEqual(["s001-1"]);
        second.link.close();
    });

    it("serves a client of another protocol only `shutdown`", async () => {
        const home = new_home();
        const host = new_host(home);
        expect(await host.start()).toBe(true);
        const current = await client_of(home);
        expect((await create(current, "s001", 1)).ok).toBe(true);
        const other = await client_of(home, HOST_PROTOCOL + 1);
        const refused = (await other.link.request({ t: "list" })).reply;
        expect(refused).toMatchObject({ ok: false, code: "protocol" });
        expect((await other.link.request({ t: "shutdown" })).reply).toMatchObject({
            ok: true,
            ended: 1,
        });
        await until(() => stopped.has(host));
        expect(existsSync(record_path(home))).toBe(false);
    });

    it("refuses a terminal past the session limit and past the total", async () => {
        const home = new_home();
        expect(await new_host(home).start()).toBe(true);
        const client = await client_of(home);
        const sessions = TERMINALS_TOTAL_MAX / SESSION_TERMINALS_MAX;
        for (let session = 0; session < sessions; session += 1) {
            for (let n = 0; n < SESSION_TERMINALS_MAX; n += 1) {
                expect((await create(client, `s${session}`, n)).ok).toBe(true);
            }
        }
        expect(await create(client, "s0", SESSION_TERMINALS_MAX)).toMatchObject({
            ok: false,
            code: "limit",
            error: `This session already has ${SESSION_TERMINALS_MAX} terminals. End one first.`,
        });
        expect(await create(client, "another", 0)).toMatchObject({
            ok: false,
            code: "limit",
            error: `Spinner already has ${TERMINALS_TOTAL_MAX} terminals. End one first.`,
        });
        expect(terminal_protected_pids(home).shells.length).toBe(TERMINALS_TOTAL_MAX);
        // Ending one session makes room again.
        expect((await client.link.request({ t: "end", dir: "s0" })).reply.ended).toBe(
            SESSION_TERMINALS_MAX,
        );
        expect((await create(client, "another", 0)).ok).toBe(true);
        client.link.close();
    });

    it("exits after the idle time with no terminal and no client, and not before", async () => {
        const home = new_home();
        const host = new_host(home, 300);
        expect(await host.start()).toBe(true);
        const client = await client_of(home);
        await new Promise((done) => setTimeout(done, 600));
        // A client is connected: the host stays.
        expect(stopped.has(host)).toBe(false);
        expect((await create(client, "s001", 1)).ok).toBe(true);
        client.link.close();
        await new Promise((done) => setTimeout(done, 600));
        // A terminal is held and the daemon is away, as during a restart: the host stays.
        expect(stopped.has(host)).toBe(false);
        const back = await client_of(home);
        expect((await back.link.request({ t: "end", id: "s001-1" })).reply.ended).toBe(1);
        back.link.close();
        await until(() => stopped.has(host));
        expect(existsSync(record_path(home))).toBe(false);
    });

    it("ends its shells and leaves when its home's record no longer names it", async () => {
        const home = new_home();
        const host = new_host(home);
        expect(await host.start()).toBe(true);
        const client = await client_of(home);
        expect((await create(client, "s001", 1)).ok).toBe(true);
        rmSync(record_path(home));
        client.link.close();
        await until(() => stopped.has(host));
    });
});
