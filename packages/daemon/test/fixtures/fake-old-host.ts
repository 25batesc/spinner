#!/usr/bin/env node
// A terminal host of another protocol, for the version test: it claims the home's record,
// answers `hello` with protocol 0 and three terminals, refuses everything else, and on
// `shutdown` removes its record and exits. It shares no code with the real host on
// purpose: the envelope and these two frames are what must stay the same across versions.
// Use: `node fake-old-host.ts <home>`.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const home = process.argv[2] ?? "";
const run = join(home, "run");
const socket_path = join(run, "pty-host.sock");
const record_path = join(run, "pty-host.json");

function frame(header: object): Buffer {
    const text = Buffer.from(JSON.stringify(header));
    const prefix = Buffer.alloc(8);
    prefix.writeUInt32BE(text.length, 0);
    prefix.writeUInt32BE(0, 4);
    return Buffer.concat([prefix, text]);
}

mkdirSync(run, { recursive: true, mode: 0o700 });
const started = spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
    encoding: "utf8",
}).stdout.trim();
const server = createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 8) {
            const header_bytes = pending.readUInt32BE(0);
            const total = 8 + header_bytes + pending.readUInt32BE(4);
            if (pending.length < total) {
                return;
            }
            const header = JSON.parse(pending.subarray(8, 8 + header_bytes).toString("utf8"));
            pending = pending.subarray(total);
            if (header.t === "hello") {
                socket.write(frame({
                    t: "reply", n: header.n, ok: true, protocol: 0, build: "old", pid: process.pid,
                    count: 3,
                }));
            } else if (header.t === "shutdown") {
                socket.write(frame({ t: "reply", n: header.n, ok: true, ended: 3 }), () => {
                    rmSync(record_path, { force: true });
                    rmSync(socket_path, { force: true });
                    process.exit(0);
                });
            } else if (typeof header.n === "number") {
                socket.write(frame({ t: "reply", n: header.n, ok: false, code: "protocol" }));
            }
        }
    });
});
server.listen(socket_path, () => {
    writeFileSync(record_path, JSON.stringify({
        home, pid: process.pid, started, socket: socket_path, protocol: 0, build: "old",
    }), { mode: 0o600 });
});
// A test that fails before `shutdown` must not leave this process behind.
setTimeout(() => process.exit(0), 60_000).unref();
