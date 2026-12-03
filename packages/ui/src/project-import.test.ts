// Goal: the import page sends nothing to `POST /projects/import` before the person said he
// read the commands, every repo has a place and a replace is said; a failure keeps every
// choice. A page that let `import` through earlier would fail these.
import type { Job, ProjectInspectRepo, ProjectInspectResponse } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import {
    choiceProblem, commandCount, existingNote, fileLine, fileSize, firstChoice, IMPORT_START,
    importLines, importReady, importRequest, importStep, loadImportFile, mayImport, pathGiven,
    saveImportFile, type ImportEvent, type ImportState, type RepoChoice,
} from "./project-import.ts";

const FILE = { name: "acme.spinner.yaml", text: "name: acme\n" };

function repo(partial: Partial<ProjectInspectRepo> & Pick<ProjectInspectRepo, "key">) {
    return {
        url: `git@github.com:acme/${partial.key}.git`,
        hint: `~/code/${partial.key}`,
        clones: [],
        clone_into: `/home/me/spinner-projects/acme/${partial.key}`,
        ...partial,
    };
}

const WEB = repo({ key: "web", clones: ["/home/me/code/web", "/home/me/work/web"] });
const WORKER = repo({ key: "worker" });
const DOCS = repo({ key: "docs", url: null });

function answer(partial: Partial<ProjectInspectResponse> = {}): ProjectInspectResponse {
    return {
        problems: [], name: "acme", existing: null, repos: [WEB, WORKER, DOCS], services: [],
        files: [], commands: [{ source: "requires[0].check", command: "doppler me" }],
        accounts: [],
        ...partial,
    };
}

function job(partial: Partial<Job>): Job {
    return {
        id: "j-1", action: "import", session: null, state: "running",
        started: "2026-12-03T10:00:00Z", finished: null, log: [], error: null, ...partial,
    };
}

function run(events: readonly ImportEvent[], from: ImportState = IMPORT_START): ImportState {
    return events.reduce(importStep, from);
}

const DOCS_FOLDER: RepoChoice = { pick: { kind: "folder" }, folder: "~/code/docs", into: "" };

/** The page at step d with every repo placed. */
function placed(inspected = answer()): ImportState {
    return run([
        { type: "file", file: FILE },
        { type: "inspected", answer: inspected },
        { type: "trust" },
        { type: "choose", key: "docs", choice: DOCS_FOLDER },
    ]);
}

describe("the import page's steps", () => {
    it("goes file, inspected, trusted, repos chosen, importing, checked", () => {
        const read = run([{ type: "file", file: FILE }]);
        expect(read).toEqual({ file: FILE, step: { at: "reading" } });
        const inspected = importStep(read, { type: "inspected", answer: answer() });
        expect(inspected.step.at).toBe("inspected");
        const repos = placed();
        expect(repos.step.at).toBe("repos");
        const sent = importStep(repos, { type: "import" });
        expect(sent.step).toMatchObject({ at: "importing", job: null });
        const accepted = importStep(sent, { type: "accepted", job: "j-1" });
        const running = importStep(accepted, { type: "job", job: job({ log: ["step 1 of 5"] }) });
        expect(running.step.at).toBe("importing");
        const done = importStep(accepted, {
            type: "job", job: job({ state: "ok", log: ["step 5 of 5: checking this machine"] }),
        });
        expect(done.step).toMatchObject({
            at: "checked", log: ["step 5 of 5: checking this machine"],
        });
        expect(done.file).toEqual(FILE);
    });

    it("does not go to the request before the commands are confirmed", () => {
        const inspected = run([
            { type: "file", file: FILE }, { type: "inspected", answer: answer() },
        ]);
        expect(importStep(inspected, { type: "import" })).toBe(inspected);
        expect(importStep(inspected, { type: "accepted", job: "j-1" })).toBe(inspected);
        const chosen = importStep(inspected, {
            type: "choose", key: "docs", choice: DOCS_FOLDER,
        });
        expect(chosen).toBe(inspected);
    });

    it("does not go to the request while a repo has no usable place", () => {
        const repos = run([
            { type: "file", file: FILE }, { type: "inspected", answer: answer() },
            { type: "trust" },
        ]);
        expect(repos.step.at).toBe("repos");
        expect(importStep(repos, { type: "import" })).toBe(repos);
    });

    it("shows a file's problems and nothing else", () => {
        const problems = ["line 8: requires[1] needs a `check`."];
        const state = run([
            { type: "file", file: FILE },
            { type: "inspected", answer: answer({ problems, name: null, repos: [] }) },
        ]);
        expect(state.step).toEqual({ at: "problems", problems });
        expect(importStep(state, { type: "trust" })).toBe(state);
    });

    it("returns to the chooser with the reason when the read fails", () => {
        const state = run([
            { type: "file", file: FILE },
            { type: "inspect-failed", error: "The file is larger than 524288 bytes." },
        ]);
        expect(state.step).toEqual({
            at: "file", error: "The file is larger than 524288 bytes.",
        });
    });

    it("keeps every choice when the job fails, and tries again from there", () => {
        const sent = run([{ type: "import" }, { type: "accepted", job: "j-1" }], placed());
        const failed = importStep(sent, {
            type: "job",
            job: job({
                state: "failed", log: ["step 2 of 5: repo worker: git clone"],
                error: "git clone failed: fatal: Could not read from remote repository.",
            }),
        });
        expect(failed.step).toMatchObject({
            at: "failed",
            error: "git clone failed: fatal: Could not read from remote repository.",
            log: ["step 2 of 5: repo worker: git clone"],
        });
        const before = placed().step;
        expect("choices" in failed.step && failed.step.choices)
            .toEqual("choices" in before && before.choices);
        const changed = importStep(failed, {
            type: "choose", key: "worker",
            choice: { pick: { kind: "folder" }, folder: "/src/worker", into: "" },
        });
        const again = importStep(changed, { type: "import" });
        expect(again.step).toMatchObject({ at: "importing", job: null });
        expect(again.file !== null && "choices" in again.step
            && importRequest(again.file.text, again.step).repos["worker"])
            .toEqual({ path: "/src/worker" });
    });

    it("keeps the choices when the daemon refuses the request", () => {
        const sent = importStep(placed(), { type: "import" });
        const refused = importStep(sent, { type: "refused", error: "a project \"acme\" exists" });
        expect(refused.step).toMatchObject({
            at: "failed", error: "a project \"acme\" exists", log: [],
        });
    });

    it("ignores a job that is not the import's, and a late answer", () => {
        const sent = run([{ type: "import" }, { type: "accepted", job: "j-1" }], placed());
        expect(importStep(sent, { type: "job", job: job({ id: "j-9", state: "failed" }) }))
            .toBe(sent);
        expect(importStep(sent, { type: "inspected", answer: answer() })).toBe(sent);
    });

    it("starts over on another file, and on a reset", () => {
        const repos = placed();
        expect(importStep(repos, { type: "reset" })).toBe(IMPORT_START);
        const other = importStep(repos, { type: "file", file: { name: null, text: "name: b" } });
        expect(other).toEqual({ file: { name: null, text: "name: b" }, step: { at: "reading" } });
        expect(importStep(repos, { type: "file", file: { name: null, text: "  \n" } }))
            .toBe(IMPORT_START);
    });
});

describe("a repo's row", () => {
    it("starts on the first clone, else a new clone, else a folder to type", () => {
        expect(firstChoice(WEB).pick).toEqual({ kind: "clone", path: "/home/me/code/web" });
        expect(firstChoice(WORKER)).toEqual({
            pick: { kind: "new" }, folder: "", into: "/home/me/spinner-projects/acme/worker",
        });
        expect(firstChoice(DOCS).pick).toEqual({ kind: "folder" });
    });

    it("takes a full path or one from the home directory, nothing relative", () => {
        expect(["/src/web", "~", "~/code/web", " ~/x "].map(pathGiven))
            .toEqual([true, true, true, true]);
        expect(["", "code/web", "./web", "~user/web"].map(pathGiven))
            .toEqual([false, false, false, false]);
    });

    it("says why a choice cannot be sent", () => {
        expect(choiceProblem(WEB, firstChoice(WEB))).toBeNull();
        expect(choiceProblem(DOCS, firstChoice(DOCS)))
            .toBe("Give the folder as a full path, or from ~.");
        expect(choiceProblem(DOCS, DOCS_FOLDER)).toBeNull();
        expect(choiceProblem(DOCS, { pick: { kind: "new" }, folder: "", into: "/x" }))
            .toBe("The file has no URL for this repo, so it cannot be cloned.");
        expect(choiceProblem(WORKER, { pick: { kind: "new" }, folder: "", into: "x" }))
            .toBe("Give the folder as a full path, or from ~.");
    });
});

describe("Import", () => {
    it("is enabled when every repo has a valid choice", () => {
        const start = run([
            { type: "file", file: FILE }, { type: "inspected", answer: answer() },
            { type: "trust" },
        ]);
        expect("choices" in start.step && importReady(start.step)).toBe(false);
        const step = placed().step;
        expect("choices" in step && importReady(step)).toBe(true);
    });

    it("waits for the replace of a project of that name to be said", () => {
        const existing = {
            path: "/home/me/.spinner/projects/acme/spinner.yaml", source: "home" as const,
            linked: false, replaceable: true,
        };
        const state = placed(answer({ existing }));
        expect("choices" in state.step && importReady(state.step)).toBe(false);
        const said = importStep(state, { type: "replace", replace: true });
        expect("choices" in said.step && importReady(said.step)).toBe(true);
        expect("choices" in said.step && importRequest(FILE.text, said.step).replace).toBe(true);
    });

    it("builds the request from the choices: a clone, a folder, a new clone", () => {
        const state = run([{
            type: "choose", key: "web",
            choice: { ...firstChoice(WEB), pick: { kind: "clone", path: "/home/me/work/web" } },
        }], placed());
        expect(state.file !== null && "choices" in state.step
            && importRequest(state.file.text, state.step)).toEqual({
            text: "name: acme\n",
            repos: {
                web: { path: "/home/me/work/web" },
                worker: { clone_into: "/home/me/spinner-projects/acme/worker" },
                docs: { path: "~/code/docs" },
            },
        });
    });
});

describe("a project of the file's name", () => {
    const home = { path: "/h/projects/acme/spinner.yaml", source: "home" as const };

    it("is kept beside the new one when it is a plain home project", () => {
        const note = existingNote("acme", { ...home, linked: false, replaceable: true });
        expect(note).toEqual({
            blocked: false,
            sentence: "A project named acme is on this Mac (/h/projects/acme/spinner.yaml). "
                + "Import keeps it beside the new one as acme.replaced-<time>.",
        });
    });

    it("blocks the import when it is the example or a linked project", () => {
        const example = existingNote("sample-stack", {
            path: "/s/examples/sample-stack/spinner.yaml", source: "examples",
            linked: false, replaceable: false,
        });
        expect(example?.blocked).toBe(true);
        expect(example?.sentence).toContain("the example that comes with Spinner");
        const linked = existingNote("acme", { ...home, linked: true, replaceable: false });
        expect(linked?.sentence).toContain("a linked project");
        const inspected = {
            name: "acme",
            answer: answer({ existing: { ...home, linked: true, replaceable: false } }),
        };
        expect(mayImport(inspected)).toBe(false);
        const state = run([{ type: "file", file: FILE }, { type: "inspected", ...inspected }]);
        expect(importStep(state, { type: "trust" })).toBe(state);
        expect(existingNote("acme", null)).toBeNull();
    });
});

describe("what the page says", () => {
    it("shows the job's steps without the check's lines", () => {
        expect(importLines([
            "step 1 of 3: repo web: using the clone at /src/web",
            "the project that was there is kept at /h/projects/acme.replaced-1",
            "step 3 of 3: checking this machine", "  ok       repo web", "  missing  doppler", "",
        ])).toEqual([
            "step 1 of 3: repo web: using the clone at /src/web",
            "the project that was there is kept at /h/projects/acme.replaced-1",
            "step 3 of 3: checking this machine",
        ]);
    });

    it("names sizes and counts", () => {
        expect([1, 812, 1024, 66_000].map(fileSize))
            .toEqual(["1 byte", "812 bytes", "1.0 KB", "64.5 KB"]);
        expect([1, 15].map(commandCount)).toEqual(["1 command", "15 commands"]);
        expect(fileLine(FILE)).toBe("acme.spinner.yaml, 11 bytes");
        expect(fileLine({ name: null, text: "é" })).toBe("Pasted text, 2 bytes");
    });
});

describe("the file across a reload", () => {
    function storage() {
        const items = new Map<string, string>();
        return {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value),
            removeItem: (key: string) => void items.delete(key),
        };
    }

    it("is kept for the window and forgotten when the import ended", () => {
        const kept = storage();
        expect(loadImportFile(kept)).toBeNull();
        saveImportFile(kept, FILE);
        expect(loadImportFile(kept)).toEqual(FILE);
        saveImportFile(kept, { name: null, text: "name: b\n" });
        expect(loadImportFile(kept)).toEqual({ name: null, text: "name: b\n" });
        saveImportFile(kept, null);
        expect(loadImportFile(kept)).toBeNull();
    });

    it("reads a value of another build as no file", () => {
        const kept = storage();
        for (const value of ["not json", "[1]", "{\"text\":4}", "{\"text\":\"\"}", "7"]) {
            kept.setItem("spinner.import-file.v1", value);
            expect(loadImportFile(kept)).toBeNull();
        }
        expect(loadImportFile(undefined)).toBeNull();
    });
});
