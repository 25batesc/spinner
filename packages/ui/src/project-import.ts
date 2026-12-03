// The import page as data: where it stands, what moves it, what each repo's row offers and
// the request the page sends. A project file is code, so the order is fixed: the file is
// read (`POST /projects/import/inspect` runs nothing), the person reads its commands and
// says so, the repos get a place, and only then is `POST /projects/import` sent. Pure;
// `ProjectImport.tsx` draws it.
import type {
    Job,
    ProjectImportRepo,
    ProjectImportRequest,
    ProjectInspectExisting,
    ProjectInspectRepo,
    ProjectInspectResponse,
} from "@spinner/protocol";

/** Which of a repo row's three kinds is chosen: a found clone by its path, or one of two. */
export type RepoPick = { kind: "clone"; path: string } | { kind: "folder" } | { kind: "new" };

/** One repo's row. Both text fields keep their text while the other kind is chosen. */
export interface RepoChoice {
    pick: RepoPick;
    /** `Another folder…`: the path he typed. */
    folder: string;
    /** `Clone it for me`: the folder the clone goes to. */
    into: string;
}

/** A file that loaded, by what the daemon said of it. */
export interface Inspected {
    name: string;
    answer: ProjectInspectResponse;
}

interface Chosen {
    inspected: Inspected;
    choices: Record<string, RepoChoice>;
    /** He ticked that the project of this name may be replaced. */
    replace: boolean;
}

/** Where the page stands. Each step keeps what the steps above it showed. */
export type ImportStep =
    /** Step a: no file yet. `error` is a read that did not reach the daemon. */
    | { at: "file"; error: string | null }
    | { at: "reading" }
    /** The file does not load: its problems, and nothing else. */
    | { at: "problems"; problems: readonly string[] }
    /** Steps b and c: what it is and what it can run. Nothing may be sent yet. */
    | { at: "inspected"; inspected: Inspected }
    /** Step d: he read the commands; each repo gets a place. */
    | ({ at: "repos" } & Chosen)
    /** Step e: the request is sent. `job` is null until the daemon accepted it. */
    | ({ at: "importing"; job: string | null } & Chosen)
    /** Step e, failed: the choices stay and may be changed before the next try. */
    | ({ at: "failed"; error: string; log: readonly string[] } & Chosen)
    /** Step f: the project is written; the check list shows. */
    | ({ at: "checked"; log: readonly string[] } & Chosen);

/** The file on the page: its text, and its name when it came as a file. */
export interface ImportFile {
    name: string | null;
    text: string;
}

export interface ImportState {
    /** Null before a file. */
    file: ImportFile | null;
    step: ImportStep;
}

export type ImportEvent =
    /** A file was chosen, dropped or pasted; the page asks the daemon to read it. */
    | { type: "file"; file: ImportFile }
    | { type: "inspected"; answer: ProjectInspectResponse }
    | { type: "inspect-failed"; error: string }
    /** `I read them. Continue`. */
    | { type: "trust" }
    | { type: "choose"; key: string; choice: RepoChoice }
    | { type: "replace"; replace: boolean }
    /** `Import` or `Try again`: the request goes out. */
    | { type: "import" }
    | { type: "accepted"; job: string }
    | { type: "refused"; error: string }
    /** The import job as the events say it now. */
    | { type: "job"; job: Job }
    /** `Choose another file`. */
    | { type: "reset" };

export const IMPORT_START: ImportState = { file: null, step: { at: "file", error: null } };

/** A path the daemon takes: absolute, or from the home directory. */
export function pathGiven(path: string): boolean {
    const trimmed = path.trim();
    return trimmed.startsWith("/") || trimmed === "~" || trimmed.startsWith("~/");
}

/** What a repo's row starts on: the first clone found, else a new clone, else a folder. */
export function firstChoice(repo: ProjectInspectRepo): RepoChoice {
    const first = repo.clones[0];
    const pick: RepoPick = first !== undefined
        ? { kind: "clone", path: first }
        : repo.url === null ? { kind: "folder" } : { kind: "new" };
    return { pick, folder: "", into: repo.clone_into };
}

/** Why a row's choice cannot be sent, as a sentence for the row; null for one that can. */
export function choiceProblem(repo: ProjectInspectRepo, choice: RepoChoice): string | null {
    if (choice.pick.kind === "clone") {
        return null;
    }
    if (choice.pick.kind === "folder") {
        return pathGiven(choice.folder)
            ? null
            : "Give the folder as a full path, or from ~.";
    }
    if (repo.url === null) {
        return "The file has no URL for this repo, so it cannot be cloned.";
    }
    return pathGiven(choice.into) ? null : "Give the folder as a full path, or from ~.";
}

/** Whether import may write over the project of the file's name. Null: the name is free. */
export function existingNote(name: string, existing: ProjectInspectExisting | null): {
    blocked: boolean;
    sentence: string;
} | null {
    if (existing === null) {
        return null;
    }
    if (existing.replaceable) {
        return {
            blocked: false,
            sentence: `A project named ${name} is on this Mac (${existing.path}). Import keeps `
                + `it beside the new one as ${name}.replaced-<time>.`,
        };
    }
    const what = existing.source === "examples"
        ? "the example that comes with Spinner"
        : "a linked project";
    return {
        blocked: true,
        sentence: `A project named ${name} is on this Mac (${existing.path}). It is ${what}, `
            + "which import never writes over. Change `name:` in the file to import it.",
    };
}

/** True when `Import` may be pressed: every repo has a usable place, and a replace is said. */
export function importReady(chosen: Chosen): boolean {
    const { answer } = chosen.inspected;
    if (answer.existing !== null && !(answer.existing.replaceable && chosen.replace)) {
        return false;
    }
    return answer.repos.every((repo) => {
        const choice = chosen.choices[repo.key];
        return choice !== undefined && choiceProblem(repo, choice) === null;
    });
}

function repoRequest(choice: RepoChoice): ProjectImportRepo {
    if (choice.pick.kind === "clone") {
        return { path: choice.pick.path };
    }
    return choice.pick.kind === "folder"
        ? { path: choice.folder.trim() }
        : { clone_into: choice.into.trim() };
}

/** The body of `POST /projects/import` for the choices on the page. */
export function importRequest(text: string, chosen: Chosen): ProjectImportRequest {
    const repos: Record<string, ProjectImportRepo> = {};
    for (const repo of chosen.inspected.answer.repos) {
        const choice = chosen.choices[repo.key];
        if (choice !== undefined) {
            repos[repo.key] = repoRequest(choice);
        }
    }
    return chosen.replace ? { text, repos, replace: true } : { text, repos };
}

/** True when the file may go on to its commands: it loaded and its name may be written. */
export function mayImport(inspected: Inspected): boolean {
    return existingNote(inspected.name, inspected.answer.existing)?.blocked !== true;
}

function chosenOf(step: ImportStep): Chosen | null {
    if (step.at === "repos" || step.at === "failed") {
        const { inspected, choices, replace } = step;
        return { inspected, choices, replace };
    }
    return null;
}

function afterInspect(answer: ProjectInspectResponse): ImportStep {
    if (answer.problems.length > 0 || answer.name === null) {
        const problems = answer.problems.length > 0
            ? answer.problems
            : ["The file has no `name:`."];
        return { at: "problems", problems };
    }
    return { at: "inspected", inspected: { name: answer.name, answer } };
}

function afterJob(step: ImportStep & { at: "importing" }, job: Job): ImportStep {
    const { inspected, choices, replace } = step;
    if (job.id !== step.job || job.state === "running") {
        return step;
    }
    if (job.state === "failed") {
        const error = job.error ?? "The import failed.";
        return { at: "failed", inspected, choices, replace, error, log: job.log };
    }
    return { at: "checked", inspected, choices, replace, log: job.log };
}

/**
 * The page after an event. An event that does not belong to the step is ignored, so a late
 * answer (an inspect of a file he already replaced, a job of an earlier try) changes nothing.
 */
export function importStep(state: ImportState, event: ImportEvent): ImportState {
    const { step } = state;
    switch (event.type) {
        case "file":
            return event.file.text.trim() === ""
                ? IMPORT_START
                : { file: event.file, step: { at: "reading" } };
        case "reset":
            return IMPORT_START;
        case "inspected":
            return step.at === "reading" ? { ...state, step: afterInspect(event.answer) } : state;
        case "inspect-failed":
            return step.at === "reading"
                ? { ...state, step: { at: "file", error: event.error } }
                : state;
        case "trust": {
            if (step.at !== "inspected" || !mayImport(step.inspected)) {
                return state;
            }
            const choices = Object.fromEntries(
                step.inspected.answer.repos.map((repo) => [repo.key, firstChoice(repo)]),
            );
            const { inspected } = step;
            return { ...state, step: { at: "repos", inspected, choices, replace: false } };
        }
        case "choose":
            if (step.at !== "repos" && step.at !== "failed") {
                return state;
            }
            return {
                ...state,
                step: { ...step, choices: { ...step.choices, [event.key]: event.choice } },
            };
        case "replace":
            return step.at === "repos" || step.at === "failed"
                ? { ...state, step: { ...step, replace: event.replace } }
                : state;
        case "import": {
            const chosen = chosenOf(step);
            return chosen !== null && importReady(chosen)
                ? { ...state, step: { at: "importing", job: null, ...chosen } }
                : state;
        }
        case "accepted":
            return step.at === "importing" && step.job === null
                ? { ...state, step: { ...step, job: event.job } }
                : state;
        case "refused": {
            if (step.at !== "importing" || step.job !== null) {
                return state;
            }
            const { inspected, choices, replace } = step;
            const failed = { inspected, choices, replace, error: event.error, log: [] };
            return { ...state, step: { at: "failed", ...failed } };
        }
        case "job": {
            const next = step.at === "importing" ? afterJob(step, event.job) : step;
            return next === step ? state : { ...state, step: next };
        }
    }
}

/** What step e shows of the job's log: its lines but for the check's, which step f draws. */
export function importLines(log: readonly string[]): string[] {
    return log.filter((line) => line !== "" && !line.startsWith(" "));
}

/** `1.2 KB`, `812 bytes`: the size of a `files` entry. */
export function fileSize(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
    }
    return `${(bytes / 1024).toFixed(1)} KB`;
}

/** `7 commands`, `1 command`. */
export function commandCount(count: number): string {
    return `${count} ${count === 1 ? "command" : "commands"}`;
}

/** `acme.spinner.yaml, 2.1 KB`; a paste has no name. */
export function fileLine(file: ImportFile): string {
    const size = fileSize(new TextEncoder().encode(file.text).length);
    return `${file.name ?? "Pasted text"}, ${size}`;
}

const IMPORT_FILE_KEY = "spinner.import-file.v1";

type FileStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The file the page held before a reload of this window, or null. Only the text is kept:
 * the page reads it again and he confirms its commands again.
 */
export function loadImportFile(storage: FileStorage | undefined): ImportFile | null {
    try {
        const stored: unknown = JSON.parse(storage?.getItem(IMPORT_FILE_KEY) ?? "null");
        if (typeof stored !== "object" || stored === null || !("text" in stored)) {
            return null;
        }
        const { text } = stored;
        if (typeof text !== "string" || text === "") {
            return null;
        }
        const name = "name" in stored && typeof stored.name === "string" ? stored.name : null;
        return { name, text };
    } catch {
        // A value another build wrote: no file.
        return null;
    }
}

export function saveImportFile(storage: FileStorage | undefined, file: ImportFile | null): void {
    try {
        if (file === null) {
            storage?.removeItem(IMPORT_FILE_KEY);
        } else {
            storage?.setItem(IMPORT_FILE_KEY, JSON.stringify(file));
        }
    } catch {
        // A full quota: the file stays for this page, and a reload starts at step a.
    }
}
