// Goal: one function says from two samples whether a long tool call works, does nothing,
// or sleeps on purpose, for the cases the operator and the lead went through on
// 2026-12-06; and the `ps` table reads the same on macOS and Linux. Method: rows written
// by hand, and one real tree (a shell and its `sleep 30`) that this test starts and ends.
import { spawn, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
    parse_process_table,
    parse_ps_time,
    plain_sleep_seconds,
    processes_below,
    read_process_table,
    step_verdict,
    watch_step,
    PROCESS_ROWS_MAX,
    type ProcessRow,
    type StepSample,
} from "./step-watch.js";

const MINUTE = 60_000;
const T0 = 1_000_000;

function row(pid: number, command: string, cpu_ms = 0, started = T0): ProcessRow {
    return { pid, ppid: 1, cpu_ms, started, command };
}

function pair(before: ProcessRow[], after: ProcessRow[]): [StepSample, StepSample] {
    return [{ at: T0 + MINUTE, processes: before }, { at: T0 + 2 * MINUTE, processes: after }];
}

/** The verdict of one minute with no event from pi in it. */
function quiet(before: ProcessRow[], after: ProcessRow[]): string {
    return step_verdict(...pair(before, after), T0).kind;
}

describe("what a step did between two samples", () => {
    it("a busy compile that prints nothing is active", () => {
        const before = [row(10, "/bin/sh -c make"), row(11, "cc -O2 big.c", 4_000)];
        const after = [row(10, "/bin/sh -c make"), row(11, "cc -O2 big.c", 61_000)];
        expect(quiet(before, after)).toBe("active");
    });

    it("a test run that prints is active, whatever its CPU", () => {
        const rows = [row(10, "/bin/sh -c pnpm test"), row(11, "node vitest", 900)];
        const [before, after] = pair(rows, rows);
        expect(step_verdict(before, after, before.at + 1).kind).toBe("active");
        // Output from before the window is not activity in it.
        expect(step_verdict(before, after, before.at).kind).toBe("idle");
    });

    it("a polling loop is active: each round starts a process", () => {
        const loop = "/bin/sh -c while ! test -f done; do sleep 30; done";
        const before = [row(10, loop), row(11, "sleep 30")];
        const after = [row(10, loop), row(12, "sleep 30", 0, T0 + 90_000)];
        expect(quiet(before, after)).toBe("active");
    });

    it("a browser script that hangs with no CPU is idle", () => {
        const before = [
            row(10, "/bin/sh -c cd ui && node look.mjs"), row(11, "node look.mjs", 2_000),
            row(12, "/Applications/Chrome --headless", 9_000),
        ];
        const after = [
            row(10, "/bin/sh -c cd ui && node look.mjs"), row(11, "node look.mjs", 2_050),
            row(12, "/Applications/Chrome --headless", 9_400),
        ];
        expect(quiet(before, after)).toBe("idle");
    });

    it("a plain sleep is sleeping until its end", () => {
        const rows = [row(10, "/bin/sh -c sleep 7200 && cat out"), row(11, "sleep 7200")];
        expect(step_verdict(...pair(rows, rows), T0)).toEqual({
            kind: "sleeping", until: T0 + 7_200_000,
        });
    });

    it("a server in the background and a wait on a child for ever is idle", () => {
        const before = [
            row(10, "/bin/sh -c node server.js & node look.mjs"),
            row(11, "node server.js", 3_000), row(12, "node look.mjs", 1_000),
        ];
        const after = [
            row(10, "/bin/sh -c node server.js & node look.mjs"),
            row(11, "node server.js", 3_300), row(12, "node look.mjs", 1_000),
        ];
        expect(quiet(before, after)).toBe("idle");
    });

    it("a tree that is empty, because the call ended or runs inside pi, is idle", () => {
        expect(quiet([], [])).toBe("idle");
        expect(quiet([row(10, "/bin/sh -c true"), row(11, "node x.js", 50)], [])).toBe("idle");
    });

    it("a sleep whose end has passed is idle like any other step", () => {
        const rows = [row(10, "/bin/sh -c sleep 60; cat pipe"), row(11, "sleep 60")];
        expect(quiet(rows, rows)).toBe("idle");
    });

    it("several sleeps are sleeping until the latest end", () => {
        const rows = [
            row(10, "-zsh"), row(11, "sleep 5m"), row(12, "/bin/sleep 1.5h", 0, T0 + 1_000),
        ];
        expect(step_verdict(...pair(rows, rows), T0)).toEqual({
            kind: "sleeping", until: T0 + 1_000 + 5_400_000,
        });
    });

    it("a sleep beside any other program is idle, not sleeping", () => {
        const rows = [row(10, "bash -c x"), row(11, "sleep 7200"), row(12, "node server.js")];
        expect(quiet(rows, rows)).toBe("idle");
        expect(quiet([row(10, "bash -c read x")], [row(10, "bash -c read x")])).toBe("idle");
    });

    it("reads the plain forms of sleep and no other", () => {
        expect(plain_sleep_seconds("sleep 7200")).toBe(7200);
        expect(plain_sleep_seconds("sleep 30s")).toBe(30);
        expect(plain_sleep_seconds("sleep 5m")).toBe(300);
        expect(plain_sleep_seconds("/bin/sleep 1.5h")).toBe(5400);
        for (const other of ["sleep infinity", "sleep 1d", "sleep 1 2", "sleep", "sleepy 5"]) {
            expect(plain_sleep_seconds(other), other).toBeNull();
        }
    });
});

describe("the watch of one call over its samples", () => {
    const hung = [row(10, "/bin/sh -c node look.mjs"), row(11, "node look.mjs", 500)];
    const at = (minute: number): StepSample => ({ at: T0 + minute * MINUTE, processes: hung });

    it("is idle since the last sample that saw activity", () => {
        const first = watch_step(undefined, "c1", at(2), T0, MINUTE);
        expect(first.state).toBeNull();
        const second = watch_step(first, "c1", at(3), T0, MINUTE);
        const third = watch_step(second, "c1", at(4), T0, MINUTE);
        expect(third.state).toEqual({ kind: "idle" });
        expect(third.quiet_since).toBe(T0 + 2 * MINUTE);
        const printed = watch_step(third, "c1", at(5), T0 + 4.5 * MINUTE, MINUTE);
        expect(printed.state).toBeNull();
        expect(printed.quiet_since).toBe(T0 + 5 * MINUTE);
    });

    it("starts again for another call, and decides nothing over a slept machine", () => {
        const idle = watch_step(watch_step(undefined, "c1", at(2), T0, MINUTE), "c1", at(3), T0,
            MINUTE);
        expect(watch_step(idle, "c2", at(4), T0, MINUTE).state).toBeNull();
        const woke = watch_step(idle, "c1", at(500), T0, MINUTE);
        expect(woke.state).toBeNull();
        expect(woke.quiet_since).toBe(T0 + 500 * MINUTE);
        expect(watch_step(idle, "c1", at(1), T0, MINUTE).state).toBeNull();
    });
});

describe("the process table", () => {
    it("reads the times of macOS and of Linux", () => {
        expect(parse_ps_time("0:00.03")).toBe(30);
        expect(parse_ps_time("162:26.63")).toBe(162 * 60_000 + 26_630);
        expect(parse_ps_time("00:00:07")).toBe(7_000);
        expect(parse_ps_time("1-02:03:04")).toBe(((26 * 60 + 3) * 60 + 4) * 1000);
        expect(parse_ps_time("20-11:19:20")).toBe(((491 * 60 + 19) * 60 + 20) * 1000);
        expect(parse_ps_time("00:14")).toBe(14_000);
        expect(parse_ps_time("-")).toBeNull();
    });

    it("reads the rows of both, and skips a line that is not one", () => {
        const mac = [
            "    1     0 162:26.63 20-11:19:20 /sbin/launchd",
            "  253     1   0:00.45       00:13 node --experimental-transform-types server.ts",
            "",
        ].join("\n");
        expect(parse_process_table(mac, T0)).toEqual([
            { pid: 1, ppid: 0, cpu_ms: 9_746_630, started: T0 - 1_768_760_000,
                command: "/sbin/launchd" },
            { pid: 253, ppid: 1, cpu_ms: 450, started: T0 - 13_000,
                command: "node --experimental-transform-types server.ts" },
        ]);
        const linux = "      7       1 00:00:02    01:02:03 sleep 7200\n   9   7 00:00:00 00:01\n";
        expect(parse_process_table(linux, T0)).toEqual([
            { pid: 7, ppid: 1, cpu_ms: 2_000, started: T0 - 3_723_000, command: "sleep 7200" },
        ]);
    });

    it("is not read past its bound", () => {
        const line = "  7  1 0:00.00 00:01 sleep 1\n";
        expect(parse_process_table(line.repeat(PROCESS_ROWS_MAX), T0)).toHaveLength(
            PROCESS_ROWS_MAX,
        );
        expect(parse_process_table(line.repeat(PROCESS_ROWS_MAX + 1), T0)).toBeNull();
    });

    it("finds what runs below a process since the call started", () => {
        const table: ProcessRow[] = [
            { pid: 5, ppid: 1, cpu_ms: 0, started: T0 - 9_000_000, command: "pi --mode rpc" },
            { pid: 6, ppid: 5, cpu_ms: 0, started: T0 - 8_000_000, command: "node mcp.js" },
            { pid: 7, ppid: 5, cpu_ms: 0, started: T0 - 1_000, command: "/bin/sh -c x" },
            { pid: 8, ppid: 7, cpu_ms: 0, started: T0, command: "sleep 7200" },
            { pid: 9, ppid: 1, cpu_ms: 0, started: T0, command: "sleep 7200" },
        ];
        expect(processes_below(table, 5, T0).map((entry) => entry.pid)).toEqual([7, 8]);
        expect(processes_below(table, 99, T0)).toEqual([]);
    });
});

const has_ps = spawnSync("ps", ["-p", String(process.pid)]).status === 0;

describe.skipIf(!has_ps)("a real tree", () => {
    it("reads a shell and its sleep 30 as sleeping until the sleep's end", async () => {
        const started = Date.now();
        // The outer shell stands for pi; the inner one and its sleep are the call's.
        const outer = spawn("/bin/sh", ["-c", "(sleep 30 & wait) & wait"], {
            stdio: "ignore", detached: true,
        });
        const root = outer.pid ?? 0;
        try {
            const sample = async (): Promise<StepSample> => {
                const table = await read_process_table();
                expect(table).not.toBeNull();
                return { at: Date.now(), processes: processes_below(table ?? [], root, started) };
            };
            let before = await sample();
            const deadline = Date.now() + 5_000;
            while (before.processes.length < 2 && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 50));
                before = await sample();
            }
            const commands = before.processes.map((entry) => entry.command);
            expect(commands).toHaveLength(2);
            expect(commands).toContain("sleep 30");
            await new Promise((resolve) => setTimeout(resolve, 300));
            const verdict = step_verdict(before, await sample(), started);
            expect(verdict.kind).toBe("sleeping");
            const until = verdict.kind === "sleeping" ? verdict.until : 0;
            expect(Math.abs(until - (started + 30_000))).toBeLessThan(3_000);
        } finally {
            process.kill(-root, "SIGKILL");
        }
    }, 15_000);
});
