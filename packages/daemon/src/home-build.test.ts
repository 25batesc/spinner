// Goal: an older build does not start over a home a newer one has used, and the record
// never moves backwards. Method: the verdict table with an injected ancestry answer, then a
// temp git repository (A → B, side branch C, then D after B) through `check_home_build`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolve_home } from "./home.js";
import {
    EXIT_OLDER_BUILD,
    check_home_build,
    home_build_verdict,
    refusal_exit_code,
    refusal_sentence,
    type AncestryAnswer,
    type BuildStamp,
    type HomeBuildVerdict,
} from "./home-build.js";
import type { HomeBuildRecord } from "@spinner/protocol";

const HOME = "/Users/x/.spinner";
const NOW = "2026-12-01T00:00:00.000Z";
const A = "a".repeat(40);
const B = "b".repeat(40);
const unknown: AncestryAnswer = { status: "unknown" };
const ancestor: AncestryAnswer = { status: "ancestor" };
const older: AncestryAnswer = { status: "not_ancestor", relation: "older" };
const side: AncestryAnswer = { status: "not_ancestor", relation: "side" };

function stamp(
    commit: string | null,
    version = "0.35.0",
    commit_time: string | null = NOW,
): BuildStamp {
    return { commit, version, commit_time };
}

function record(
    commit: string | null,
    version = "0.35.0",
    commit_time: string | null = NOW,
): HomeBuildRecord {
    return { commit, version, commit_time, written: "2026-11-01T00:00:00.000Z" };
}

function verdict(
    own: BuildStamp,
    recorded: HomeBuildRecord | null,
    ancestry: AncestryAnswer,
): HomeBuildVerdict {
    return home_build_verdict(own, recorded, ancestry, HOME);
}

describe("home_build_verdict", () => {
    it("starts and rewrites when there is no record", () => {
        expect(verdict(stamp(A), null, older)).toEqual({
            action: "start",
            rewrite: true,
            note: null,
        });
    });

    it("starts without a rewrite on the same commit, whatever ancestry says", () => {
        expect(verdict(stamp(B), record(B), older)).toEqual({
            action: "start",
            rewrite: false,
            note: null,
        });
    });

    it("starts and rewrites when the recorded commit is an ancestor", () => {
        expect(verdict(stamp(B), record(A), ancestor)).toEqual({
            action: "start",
            rewrite: true,
            note: null,
        });
    });

    it("refuses an older build with the older-than sentence", () => {
        const result = verdict(stamp(A, "0.35.0"), record(B, "0.35.0"), older);
        expect(result.action).toBe("refuse");
        if (result.action !== "refuse") {
            return;
        }
        expect(result.relation).toBe("older");
        expect(result.sentence).toBe(
            "This Spinner build (aaaaaaa, 0.35.0) is older than the one that last used " +
                "/Users/x/.spinner (bbbbbbb, 0.35.0); start the newer Spinner, or set " +
                "SPINNER_ALLOW_OLDER_BUILD=1 to run this one anyway.",
        );
    });

    it("refuses a side branch with the later-version sentence", () => {
        const result = verdict(stamp(A), record(B), side);
        expect(result.action).toBe("refuse");
        if (result.action !== "refuse") {
            return;
        }
        expect(result.relation).toBe("side");
        expect(result.sentence).toContain("is not a later version of");
        expect(result.sentence).not.toContain("is older than");
    });

    it("falls back to version when git cannot answer", () => {
        expect(verdict(stamp(A, "0.34.0"), record(B, "0.35.0"), unknown).action).toBe("refuse");
        expect(verdict(stamp(A, "0.36.0"), record(B, "0.35.0"), unknown)).toEqual({
            action: "start",
            rewrite: true,
            note: null,
        });
    });

    it("falls back to commit time when versions are equal and git cannot answer", () => {
        const early = stamp(A, "0.35.0", "2026-01-01T00:00:00.000Z");
        const late = stamp(A, "0.35.0", "2026-12-02T00:00:00.000Z");
        const recorded = record(B, "0.35.0", "2026-06-01T00:00:00.000Z");
        expect(verdict(early, recorded, unknown).action).toBe("refuse");
        expect(verdict(late, recorded, unknown)).toEqual({
            action: "start",
            rewrite: true,
            note: null,
        });
        expect(verdict(stamp(A, "0.35.0", recorded.commit_time), recorded, unknown)).toEqual({
            action: "start",
            rewrite: false,
            note: null,
        });
    });

    it("starts and says so when the order cannot be checked", () => {
        const missing_time = stamp(null, "0.35.0", null);
        const result = verdict(missing_time, record(B, "0.35.0", null), unknown);
        expect(result).toMatchObject({ action: "start", rewrite: false });
        if (result.action === "start") {
            expect(result.note).toMatch(/could not check whether this build is newer/);
        }
        const bad_version = verdict(
            stamp(null, "not-a-version", null),
            record(B, "0.35.0"),
            unknown,
        );
        expect(bad_version).toMatchObject({ action: "start", rewrite: false });
    });

    it("refuses on version when a commit is missing and git cannot answer", () => {
        const result = verdict(stamp(null, "0.1.0", null), record(null, "0.35.0", null), unknown);
        expect(result.action).toBe("refuse");
    });
});

describe("check_home_build with a temp repository", () => {
    const roots: string[] = [];

    afterEach(() => {
        for (const root of roots.splice(0)) {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it("refuses A and C against a home recorded at B, and moves the record only forward", () => {
        const built = commits();
        roots.push(built.repo);
        const home = fresh_home();
        roots.push(home.root);
        const at = (commit: string) =>
            check_home_build(home, stamp(commit), built.repo, false, NOW);

        expect(at(built.B).action).toBe("start");
        expect(read_commit(home.root)).toBe(built.B);
        const recorded_at_b = readFileSync(join(home.root, "build.json"), "utf8");

        const refused_a = at(built.A);
        expect(refused_a.action).toBe("refuse");
        expect(refused_a.sentence).toContain("is older than");
        expect(readFileSync(join(home.root, "build.json"), "utf8")).toBe(recorded_at_b);

        const refused_c = at(built.C);
        expect(refused_c.action).toBe("refuse");
        expect(refused_c.sentence).toContain("is not a later version of");
        expect(readFileSync(join(home.root, "build.json"), "utf8")).toBe(recorded_at_b);

        expect(at(built.B).action).toBe("start");
        expect(readFileSync(join(home.root, "build.json"), "utf8")).toBe(recorded_at_b);

        expect(at(built.D).action).toBe("start");
        expect(read_commit(home.root)).toBe(built.D);
        const recorded_at_d = readFileSync(join(home.root, "build.json"), "utf8");

        const back = at(built.B);
        expect(back.action).toBe("refuse");
        expect(readFileSync(join(home.root, "build.json"), "utf8")).toBe(recorded_at_d);

        const allowed = check_home_build(home, stamp(built.A), built.repo, true, NOW);
        expect(allowed.action).toBe("start");
        expect(allowed.log).toMatch(/SPINNER_ALLOW_OLDER_BUILD=1/);
        expect(readFileSync(join(home.root, "build.json"), "utf8")).toBe(recorded_at_d);
    });

    it("starts an old home with no record, and a home whose record cannot be read", () => {
        const built = commits();
        roots.push(built.repo);
        const home = fresh_home();
        roots.push(home.root);
        expect(check_home_build(home, stamp(built.A), built.repo, false, NOW).action).toBe("start");
        expect(read_commit(home.root)).toBe(built.A);

        writeFileSync(join(home.root, "build.json"), "{not json");
        const again = check_home_build(home, stamp(built.B), built.repo, false, NOW);
        expect(again.action).toBe("start");
        expect(again.log).toMatch(/could not be read/);
        expect(read_commit(home.root)).toBe(built.B);
    });
});

function fresh_home() {
    const root = mkdtempSync(join(tmpdir(), "spinner-home-build-"));
    return resolve_home({ SPINNER_HOME: root });
}

function read_commit(root: string): string | null {
    const text = readFileSync(join(root, "build.json"), "utf8");
    const parsed = JSON.parse(text) as { commit: unknown };
    return typeof parsed.commit === "string" ? parsed.commit : null;
}

function commits(): { repo: string; A: string; B: string; C: string; D: string } {
    const repo = mkdtempSync(join(tmpdir(), "spinner-home-build-git-"));
    const git = (...args: string[]) => {
        execFileSync("git", ["-C", repo, ...args], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        });
    };
    const identity = ["-c", "user.email=t@t", "-c", "user.name=t"];
    git("init", "-q", "-b", "main");
    git(...identity, "commit", "-q", "--allow-empty", "-m", "A");
    const A = sha(repo);
    git(...identity, "commit", "-q", "--allow-empty", "-m", "B");
    const B = sha(repo);
    git("checkout", "-q", "-b", "side", A);
    git(...identity, "commit", "-q", "--allow-empty", "-m", "C");
    const C = sha(repo);
    git("checkout", "-q", "main");
    git(...identity, "commit", "-q", "--allow-empty", "-m", "D");
    const D = sha(repo);
    return { repo, A, B, C, D };
}

function sha(repo: string): string {
    return execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

describe("what a refused start leaves behind", () => {
    it("reads the last refusal of a log, not an earlier one above it", () => {
        const said = (own: string, recorded: string) => (
            `This Spinner build (${own}, 0.1.0) is older than the one that last used /h ` +
            `(${recorded}, 0.1.0); start the newer Spinner.`
        );
        const older = said("aaaaaaa", "bbbbbbb");
        const latest = said("ccccccc", "ddddddd");
        expect(refusal_sentence(`${older}\nspinnerd: listening\n${latest}\n`)).toBe(latest);
        expect(refusal_sentence("spinnerd: listening\n")).toBeNull();
    });

    it("exits 78 from a shell and 0 under launchd, where another code restarts it forever", () => {
        expect(refusal_exit_code({})).toBe(EXIT_OLDER_BUILD);
        expect(refusal_exit_code({ SPINNER_UNDER_LAUNCHD: "1" })).toBe(0);
    });
});
