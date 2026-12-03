// The check list as data: what `GET /projects/:name/check` answered, said as one summary
// sentence, one row per line, and the message that asks Spinner to finish what no button
// can. Pure; `ProjectCheck.tsx` draws it.
import type { Job, ProjectCheckLine, ProjectCheckState } from "@spinner/protocol";

/** `All 9 present.`, `3 of 9 are missing.`, with the lines that could not be checked. */
export function checkSummary(lines: readonly ProjectCheckLine[]): string {
    const total = lines.length;
    if (total === 0) {
        return "This project asks nothing of the machine.";
    }
    const missing = lines.filter((line) => line.state === "missing").length;
    const unknown = lines.filter((line) => line.state === "unknown").length;
    if (missing === 0 && unknown === 0) {
        return `All ${total} present.`;
    }
    const verb = (count: number) => (count === 1 ? "is" : "are");
    if (missing === 0) {
        return `${unknown} of ${total} could not be checked.`;
    }
    const lacking = `${missing} of ${total} ${verb(missing)} missing.`;
    return unknown === 0 ? lacking : `${lacking} ${unknown} could not be checked.`;
}

/** What a screen reader hears for a row's mark. */
export function stateWord(state: ProjectCheckState): string {
    switch (state) {
        case "ok":
            return "present";
        case "missing":
            return "missing";
        case "unknown":
            return "not checked";
    }
}

/** The lines the machine still lacks or could not answer for. */
export function openLines(lines: readonly ProjectCheckLine[]): ProjectCheckLine[] {
    return lines.filter((line) => line.state !== "ok");
}

/** True for the line of an account the project's page takes: its help is a link there. */
export function isAccountLine(line: ProjectCheckLine): boolean {
    return line.id.startsWith("account.");
}

/** A line's detail as the row shows it: its first line, and the rest for the fold. */
export function detailParts(detail: string): { first: string; rest: string } {
    const lines = detail.trim().split("\n");
    return { first: lines[0] ?? "", rest: lines.slice(1).join("\n") };
}

/** The last line a job wrote, for a row whose fix runs or failed; "" before the first. */
export function lastLogLine(job: Job): string {
    const lines = job.log.flatMap((entry) => entry.split("\n")).map((line) => line.trim());
    return lines.filter((line) => line !== "").at(-1) ?? "";
}

/**
 * The first message of the session that finishes the setup by hand: the project, where its
 * file is, and each open line with what was found and what its author says to do.
 */
export function finishSetupText(
    name: string,
    path: string,
    lines: readonly ProjectCheckLine[],
): string {
    const open = openLines(lines);
    const rows = open.map((line) => {
        const parts = [`- ${line.name} (${stateWord(line.state)}, id ${line.id})`];
        if (line.detail.trim() !== "") {
            parts.push(`  Found: ${line.detail.trim().split("\n").join("\n  ")}`);
        }
        if (line.help !== undefined) {
            parts.push(`  Help: ${line.help}`);
        }
        return parts.join("\n");
    });
    return [
        `Finish the setup of the project ${name} on this machine.`,
        `Its file is ${path}.`,
        "",
        `The check of the machine (spinner project check ${name}) still has these lines:`,
        "",
        ...rows,
        "",
        "Do what each line needs, ask me for what only I can do (a login, a secret), and run "
            + "the check again until every line is present.",
    ].join("\n");
}
