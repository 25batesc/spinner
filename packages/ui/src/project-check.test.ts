// Goal: the check list says how many lines are missing in one sentence, and the message to
// Spinner names the project, its file and every open line with what was found and the help.
// A summary that counted an unknown line as present would fail these.
import type { Job, ProjectCheckLine } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import {
    checkSummary, detailParts, finishSetupText, lastLogLine, openLines, stateWord,
} from "./project-check.ts";

function line(id: string, state: ProjectCheckLine["state"], more = {}): ProjectCheckLine {
    return { id, name: id, state, detail: "", ...more };
}

const LINES: ProjectCheckLine[] = [
    line("repo.web", "ok", { name: "repo web", detail: "/src/web, origin git@host:acme/web" }),
    line("docker", "ok", { name: "Docker answers" }),
    line("requires.0", "missing", {
        name: "doppler login", detail: "Doppler Error: you must provide a token",
        help: "Each person logs in to Doppler with their own account.",
        fix: { label: "Run: doppler login" },
    }),
    line("requires.1", "missing", { name: "node 20", detail: "v18.20.8\nexit code 1\n" }),
    line("requires.2", "unknown", { name: "local certificates", detail: "timed out" }),
];

describe("the summary", () => {
    it("says all present, or how many are missing", () => {
        expect(checkSummary(LINES.slice(0, 2))).toBe("All 2 present.");
        expect(checkSummary(LINES.slice(0, 4))).toBe("2 of 4 are missing.");
        expect(checkSummary(LINES.slice(1, 3))).toBe("1 of 2 is missing.");
    });

    it("counts a line that could not be checked apart", () => {
        expect(checkSummary(LINES)).toBe("2 of 5 are missing. 1 could not be checked.");
        expect(checkSummary([LINES[0], LINES[4]].flatMap((entry) => entry ?? [])))
            .toBe("1 of 2 could not be checked.");
    });

    it("says so when the project has no line", () => {
        expect(checkSummary([])).toBe("This project asks nothing of the machine.");
    });
});

describe("a row", () => {
    it("has a word for each state, for a screen reader", () => {
        expect((["ok", "missing", "unknown"] as const).map(stateWord))
            .toEqual(["present", "missing", "not checked"]);
    });

    it("shows the detail's first line and folds the rest", () => {
        expect(detailParts("v18.20.8\nthe check wants v20\nexit code 1\n"))
            .toEqual({ first: "v18.20.8", rest: "the check wants v20\nexit code 1" });
        expect(detailParts("built")).toEqual({ first: "built", rest: "" });
        expect(detailParts("")).toEqual({ first: "", rest: "" });
    });

    it("shows the last line a fix wrote", () => {
        const job: Job = {
            id: "j-2", action: "fix", session: null, state: "failed", started: "", finished: "",
            log: ["running doppler login (in /p)", "opening a browser\nDoppler Error: no tty\n"],
            error: "the fix failed: exit code 1",
        };
        expect(lastLogLine(job)).toBe("Doppler Error: no tty");
        expect(lastLogLine({ ...job, log: [] })).toBe("");
    });
});

describe("the message to Spinner", () => {
    it("names the project, its file and each open line with its detail and help", () => {
        expect(openLines(LINES).map((entry) => entry.id))
            .toEqual(["requires.0", "requires.1", "requires.2"]);
        expect(finishSetupText("acme", "/h/projects/acme/spinner.yaml", LINES)).toBe([
            "Finish the setup of the project acme on this machine.",
            "Its file is /h/projects/acme/spinner.yaml.",
            "",
            "The check of the machine (spinner project check acme) still has these lines:",
            "",
            "- doppler login (missing, id requires.0)",
            "  Found: Doppler Error: you must provide a token",
            "  Help: Each person logs in to Doppler with their own account.",
            "- node 20 (missing, id requires.1)",
            "  Found: v18.20.8",
            "  exit code 1",
            "- local certificates (not checked, id requires.2)",
            "  Found: timed out",
            "",
            "Do what each line needs, ask me for what only I can do (a login, a secret), and "
                + "run the check again until every line is present.",
        ].join("\n"));
    });

    it("leaves the present lines out", () => {
        const text = finishSetupText("acme", "/p", LINES);
        expect(text).not.toContain("repo web");
        expect(text).not.toContain("Docker answers");
    });
});
