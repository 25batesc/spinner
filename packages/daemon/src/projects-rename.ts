// `GET` and `POST /projects/:name/rename`: what blocks a rename of a project now, and the
// rename. A project's name lives in its folder, in the `name:` of its file, in every
// session of it (its `project`, its recorded addresses, its agents' briefs and its
// `AGENTS.md`), in its accounts file, in the settings' default project, in the approvals
// that wait and in what each plugin keeps. The rename moves all of them or none: each
// write answers its own undo, and a write that fails undoes the ones before it. Nothing
// here is awaited, so the check and the writes are one stretch that no turn, job or stack
// can start in. What a rename does not touch: the repos' folders, GitHub, a session's
// directory, its branch, its compose project and its own copy of the spec, whose `name`
// nothing reads but the default of the database template.
import {
    existsSync, lstatSync, readFileSync, readdirSync, renameSync, writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parse, parseDocument } from "yaml";
import { project_label } from "@spinner/protocol";
import type {
    Job, JobAction, ProjectView, SessionSummary, Settings, StackSpec,
} from "@spinner/protocol";
import { accounts_path } from "./accounts.js";
import type { AgentManager } from "./agents/manager.js";
import type { ApprovalStore } from "./approvals/store.js";
import type { SpinnerHome } from "./home.js";
import type { JobRunner } from "./jobs/jobs.js";
import { private_library_dir } from "./library/project-library.js";
import type { PluginHost } from "./plugins/host.js";
import { ProjectRefusal, find_project, list_projects } from "./projects.js";
import { read_settings, settings_path, write_settings } from "./settings.js";
import { spec_hosts } from "./stack/addresses.js";
import { SESSION_SPEC } from "./stack/runner.js";
import { SPEC_FILE, read_spec_file, type SpecRead } from "./stack/spec.js";
import { list_archived } from "./store/archive.js";
import { list_sessions, write_session_field } from "./store/session-store.js";

/** What the rename needs of the daemon. */
export interface RenameDeps {
    home: SpinnerHome;
    log: (line: string) => void;
    jobs: JobRunner;
    agents: AgentManager;
    /** Absent in a daemon without plugins: no plugin blocks, and none is told. */
    plugins?: PluginHost;
    /** Absent in a route test: no approval waits. */
    approvals?: ApprovalStore;
}

/** A rename that ran, for the event and the answer. */
export interface Renamed {
    from: string;
    to: string;
    /** The project's `spinner.yaml` before and after. */
    from_path: string;
    to_path: string;
    /** The settings as written, when the default project was this one; else null. */
    settings: Settings | null;
}

/** The rename is blocked: the 409 carries the sentences `rename_blockers` answers. */
export class RenameBlocked extends ProjectRefusal {
    constructor(readonly blockers: readonly string[]) {
        super(blockers.join(" "), 409);
    }
}

/** A project's name as the spec loader takes it. An address needs a DNS label besides. */
const PROJECT_NAME = /^[a-z0-9-]+$/;

/**
 * The jobs that make a session or a project. Which project one is for is known when it
 * ends: `new` and `attach` write `session.project` last, and `import` writes the folder.
 */
const MAKING: readonly JobAction[] = ["new", "adopt", "attach", "import"];

/** Upper bound on the agents of one session whose briefs are read. */
const BRIEFS_MAX = 200;

/** How a blocker words what an agent does in the middle of a turn. */
const MID_TURN = {
    holding: "holds a message that waits for its compaction to end",
    compacting: "is compacting its context",
    working: "is working",
} as const;

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** True for a path that is `dir` or below it. */
function is_inside(path: string, dir: string): boolean {
    return path === dir || path.startsWith(`${dir}${sep}`);
}

/** True when the directory has an entry of that name: a file, a directory or any link. */
function entry_exists(path: string): boolean {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** One sentence per agent of `summary` that is in the middle of a turn. */
export function mid_turn_blockers(agents: AgentManager, summary: SessionSummary): string[] {
    return agents.mid_turn(summary.dir).map(({ agent, state }) =>
        `The agent ${agent} of "${summary.session.title}" ${MID_TURN[state]}; wait for ` +
        "its turn to end, or stop it.");
}

/** One sentence per agent of the sessions that is in the middle of a turn. */
function agent_blockers(agents: AgentManager, sessions: readonly SessionSummary[]): string[] {
    return sessions.flatMap((summary) => mid_turn_blockers(agents, summary));
}

/**
 * One sentence per running job that is for the project: a job of one of its sessions, a
 * plugin's job for the project, and a job that makes a session or a project whose project
 * is not written yet, because it may be this one.
 */
function job_blockers(
    running: readonly Job[],
    live: readonly SessionSummary[],
    name: string,
): string[] {
    const blockers: string[] = [];
    for (const job of running) {
        const session = live.find((summary) => summary.dir === job.session);
        const project = job.plugin?.project ?? session?.session.project;
        const what = job.plugin === undefined
            ? `The job ${job.action} (${job.id})`
            : `The job "${job.plugin.title}" (${job.id})`;
        if (project === name) {
            const whom = session === undefined ? name : `"${session.session.title}"`;
            blockers.push(`${what} runs for ${whom}; wait for it to end.`);
        } else if (project === undefined && MAKING.includes(job.action)) {
            blockers.push(`${what} makes a session or a project, and it may be for ${name}; ` +
                "wait for it to end.");
        }
    }
    return blockers;
}

/** One sentence per session whose stack is up or starting. */
function stack_blockers(sessions: readonly SessionSummary[]): string[] {
    const blockers: string[] = [];
    for (const { session } of sessions) {
        const state = session.stack?.state;
        if (state === "up" || state === "starting") {
            const word = state === "up" ? "up" : "spinning up";
            blockers.push(`The stack of "${session.title}" is ${word}, and its addresses, its ` +
                "proxy routes and its services carry the project's name; spin it down first.");
        }
    }
    return blockers;
}

/**
 * Why the project cannot be renamed now, one sentence each; empty when it can. Throws a
 * `ProjectRefusal` for an unknown project.
 */
export function rename_blockers(deps: RenameDeps, name: string): string[] {
    const project = find_project(deps.home, name, deps.log);
    const live = list_sessions(deps.home).sessions;
    const own = live.filter((summary) => summary.session.project === name);
    const running = deps.jobs.recent().filter((job) => job.state === "running");
    return [
        ...agent_blockers(deps.agents, own),
        ...job_blockers(running, live, name),
        ...stack_blockers(own),
        ...(deps.plugins?.rename_blockers({ name, path: project.path }) ?? []),
    ];
}

/** Refuses a name that cannot be the project's: the route answers the status. */
function refuse_name(home: SpinnerHome, project: ProjectView, to: string): void {
    if (!PROJECT_NAME.test(to)) {
        const rule = "A project's name is lower-case letters, digits and dashes.";
        throw new ProjectRefusal(`"${to}" cannot be a project's name. ${rule}`, 400);
    }
    if (project_label(to) === null) {
        throw new ProjectRefusal(
            `"${to}" cannot be part of an address: a project's name starts and ends with a ` +
                "letter or a digit, has at most 63 characters and does not read as a " +
                "session's id.",
            400,
        );
    }
    if (to === project.name) {
        throw new ProjectRefusal(`the project is named "${to}" already`, 409);
    }
    const taken = list_projects(home, () => {}).find((other) => other.name === to);
    if (taken !== undefined) {
        const where = `a project "${to}" exists at ${taken.path}`;
        throw new ProjectRefusal(`${where}; pick another name`, 409);
    }
    if (project.source === "examples") {
        throw new ProjectRefusal(`${project.path} is tracked by the repository; copy it`, 409);
    }
}

/** The scalar as a spec writes it: plain, or quoted when YAML would read it as another type. */
function yaml_text(value: string): string {
    return parse(value) === value ? value : JSON.stringify(value);
}

/** One change of a text: `[start, end)` becomes `text`. */
interface TextEdit {
    start: number;
    end: number;
    text: string;
}

/**
 * The line `template: <from>_seed` as an edit of the spec's `database` block, for a block
 * that writes no `template`. The default of the template follows the project's name, and
 * the template database keeps the name it has, so the rename writes the default down.
 * Throws when the block is not a mapping written as a block, where a line cannot be added
 * without guessing.
 */
function template_edit(text: string, from: string, path: string): TextEdit {
    const line = `template: ${yaml_text(`${from}_seed`)}`;
    const refusal = new ProjectRefusal(
        `${path} has a \`database\` block without a \`template\`, whose default follows the ` +
            `project's name. Add \`${line}\` to the block, then rename.`,
        409,
    );
    const block = parseDocument(text).get("database", true);
    const first = isMap(block) && block.flow !== true ? block.items[0]?.key : undefined;
    if (!isScalar(first) || first.range === undefined || first.range === null) {
        throw refusal;
    }
    const line_start = text.lastIndexOf("\n", first.range[0] - 1) + 1;
    const indent = text.slice(line_start, first.range[0]);
    if (indent.length === 0 || indent.trim() !== "") {
        throw refusal;
    }
    return { start: line_start, end: line_start, text: `${indent}${line}\n` };
}

/**
 * The spec's text with the top-level `name:` set to `to`, and the database template's
 * default written down when the spec relied on it. Only those two places change: comments
 * and order stay. The result is parsed and must differ from the old spec in `name` and
 * `database.template` alone, else this throws and nothing is written.
 */
function renamed_spec_text(text: string, from: string, to: string, path: string): string {
    // SAFETY: `list_projects` loaded this file, so its text parses as a spec.
    const expected = parse(text) as StackSpec;
    const name = parseDocument(text).get("name", true);
    if (!isScalar(name) || name.range === undefined || name.range === null) {
        throw new ProjectRefusal(`${path}: its \`name:\` is not one plain value`, 409);
    }
    const edits: TextEdit[] = [{ start: name.range[0], end: name.range[1], text: yaml_text(to) }];
    const { database } = expected;
    if (database !== undefined && database.template === undefined) {
        edits.push(template_edit(text, from, path));
        database.template = `${from}_seed`;
    }
    expected.name = to;
    let next = text;
    // From the end of the text, so that an edit does not move the place of the next one.
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
        next = `${next.slice(0, edit.start)}${edit.text}${next.slice(edit.end)}`;
    }
    if (!isDeepStrictEqual(parse(next), expected)) {
        throw new ProjectRefusal(
            `${path}: the \`name:\` could not be changed without changing something else ` +
                "of the file. Nothing was written.",
            409,
        );
    }
    return next;
}

type Undo = () => void;

/** One write of the rename. `run` answers what puts it back. */
interface Step {
    /** What is written, for the sentence of a failure. */
    what: string;
    run: () => Undo;
}

/**
 * Rewrites a file with `write`, and answers what puts its bytes back. A write that failed
 * after it changed the file puts them back itself; one that changed nothing leaves the
 * file alone, which may be one that cannot be written at all.
 */
function rewrite(file: string, write: () => void): Undo {
    const before = readFileSync(file);
    const restore = (): void => writeFileSync(file, before);
    try {
        write();
    } catch (error) {
        if (!readFileSync(file).equals(before)) {
            restore();
        }
        throw error;
    }
    return restore;
}

function move(from: string, to: string): Undo {
    renameSync(from, to);
    return () => renameSync(to, from);
}

/** Why the rename did not happen, after the steps before the failed one were undone. */
function failure(what: string, error: unknown, stuck: readonly string[]): ProjectRefusal {
    const left = stuck.length === 0
        ? "Every change was undone."
        : `Not undone: ${stuck.join("; ")}.`;
    const text = `The rename was not made: ${what} failed (${describe(error)}). ${left}`;
    return new ProjectRefusal(text, 500);
}

/**
 * Runs the steps in order. When one fails, the ones before it are undone, newest first,
 * and this throws the sentence of the failure. Answers what undoes them all, with the
 * steps it could not undo.
 */
function run_steps(steps: readonly Step[]): () => string[] {
    const done: { what: string; undo: Undo }[] = [];
    const undo_all = (): string[] => {
        const stuck: string[] = [];
        for (const { what, undo } of done.reverse()) {
            try {
                undo();
            } catch (error) {
                stuck.push(`${what} (${describe(error)})`);
            }
        }
        return stuck;
    };
    for (const step of steps) {
        try {
            done.push({ what: step.what, undo: step.run() });
        } catch (error) {
            throw failure(step.what, error, undo_all());
        }
    }
    return undo_all;
}

/** A session of the project, read once before anything is written. */
interface OwnSession {
    summary: SessionSummary;
    live: boolean;
    /** Its own copy of the spec. */
    copy: SpecRead;
    /**
     * Its recorded addresses under the new name; undefined for a session that records
     * none, and for one whose copy of the spec does not load: its addresses stay.
     */
    hosts: Record<string, string> | undefined;
}

function own_sessions(home: SpinnerHome, name: string, to: string): OwnSession[] {
    const of_project = (live: boolean) => (summary: SessionSummary): OwnSession[] => {
        const { session } = summary;
        if (session.project !== name) {
            return [];
        }
        const copy = read_spec_file(join(summary.path, SESSION_SPEC));
        const hosts = session.stack?.hosts === undefined || !copy.ok
            ? undefined
            : spec_hosts(copy.spec, { ...session, project: to });
        return [{ summary, live, copy, hosts }];
    };
    return [
        ...list_sessions(home).sessions.flatMap(of_project(true)),
        ...list_archived(home).flatMap(of_project(false)),
    ];
}

/**
 * Refuses a rename that would leave a recorded path pointing at nothing. A spec's relative
 * paths are resolved against its folder, also through a link, and a session records them
 * absolute: after the folder's name changed they would name no file. A repo inside a
 * folder that is a directory would move with it, and a repo's folder is never moved.
 */
function refuse_paths_through(
    folder: string,
    spec: SpecRead,
    sessions: readonly OwnSession[],
): void {
    const through = `inside ${folder}, whose name follows the project's`;
    if (spec.ok && !lstatSync(folder).isSymbolicLink()) {
        for (const [key, repo] of Object.entries(spec.spec.repos)) {
            if (is_inside(repo.path, folder)) {
                throw new ProjectRefusal(
                    `repos.${key}.path (${repo.path}) is ${through}. A rename does not move ` +
                        "a repo: move it out of that folder, then rename.",
                    409,
                );
            }
        }
    }
    // An archived session has no stack to spin up and no worktree in use.
    for (const { summary, copy } of sessions.filter((own) => own.live)) {
        const recorded = [
            // A hand-written `session.yaml` may lack `repos`.
            ...Object.values(summary.session.repos ?? {}).map((repo) => repo.path),
            ...(copy.ok ? spec_paths(copy.spec) : []),
        ];
        const found = recorded.find((path) => is_inside(path, folder));
        if (found !== undefined) {
            throw new ProjectRefusal(
                `The session "${summary.session.title}" records ${found}, which is ${through}: ` +
                    "after a rename that path would name nothing. Close the session first, " +
                    "then rename.",
                409,
            );
        }
    }
}

/** The paths the loader makes absolute, as a loaded spec holds them. */
function spec_paths(spec: StackSpec): string[] {
    const paths = Object.values(spec.repos).map((repo) => repo.path);
    for (const service of Object.values(spec.services)) {
        if (service.dockerfile !== undefined) {
            paths.push(service.dockerfile);
        }
    }
    const dump = spec.database?.seed?.dump;
    return dump === undefined ? paths : [...paths, dump];
}

/**
 * The write of one session's `session.yaml`, by the session store's writer: `project`, and
 * the recorded addresses, which carry the project's name.
 */
function session_step({ summary, hosts }: OwnSession, to: string): Step {
    const { session } = summary;
    return {
        what: `session.yaml of ${summary.dir}`,
        run: () => rewrite(join(summary.path, "session.yaml"), () => {
            session.project = to;
            write_session_field(summary, "project");
            if (hosts !== undefined) {
                session.stack = { ...session.stack, hosts };
                write_session_field(summary, "stack");
            }
        }),
    };
}

/**
 * The briefs of a live session's agents that list an address of before the rename, each as
 * the write of the address of after in its place. A brief lists the addresses of the moment
 * it was written, and it is part of its agent's prompt at every turn. The texts are read
 * here, before the session's file is written.
 */
function brief_steps({ summary, live, hosts }: OwnSession): Step[] {
    const before = summary.session.stack?.hosts;
    const dir = join(summary.path, "agents");
    if (!live || hosts === undefined || before === undefined || !existsSync(dir)) {
        return [];
    }
    const steps: Step[] = [];
    for (const agent of readdirSync(dir).slice(0, BRIEFS_MAX)) {
        const file = join(dir, agent, "BRIEF.md");
        if (!existsSync(file)) {
            continue;
        }
        const text = readFileSync(file, "utf8");
        let next = text;
        for (const [service, old] of Object.entries(before)) {
            next = next.replaceAll(old, hosts[service] ?? old);
        }
        if (next !== text) {
            steps.push({
                what: `the brief of ${agent} in ${summary.dir}`,
                run: () => rewrite(file, () => writeFileSync(file, next)),
            });
        }
    }
    return steps;
}

/**
 * The settings with the default project renamed, when it is this project by its name or
 * by its file's path; null when it is another or none. A settings file that does not load
 * refuses the rename: it may name the project.
 */
function renamed_settings(deps: RenameDeps, renamed: Omit<Renamed, "settings">): Settings | null {
    let settings: Settings;
    try {
        ({ settings } = read_settings(deps.home, deps.plugins?.settings_plugins));
    } catch (error) {
        const why = describe(error);
        throw new ProjectRefusal(`${why}. Correct the settings file, then rename.`, 409);
    }
    if (settings.default_project === renamed.from) {
        return { ...settings, default_project: renamed.to };
    }
    return settings.default_project === renamed.from_path
        ? { ...settings, default_project: renamed.to_path }
        : null;
}

/** The steps of the base's own files, in the order they are written. */
function file_steps(
    deps: RenameDeps,
    renamed: Renamed,
    spec_text: string,
    sessions: readonly OwnSession[],
): Step[] {
    const { home, agents, plugins } = deps;
    const { from, to, from_path, to_path, settings } = renamed;
    const steps: Step[] = [
        // Through a link, as a save of the file is: the file is the operator's own.
        {
            what: `the project file ${from_path}`,
            run: () => rewrite(from_path, () => writeFileSync(from_path, spec_text)),
        },
        // `rename` moves a link as a link: its target stays where it is.
        {
            what: `the folder ${dirname(from_path)}`,
            run: () => move(dirname(from_path), dirname(to_path)),
        },
        ...sessions.map((own) => session_step(own, to)),
        ...sessions.flatMap(brief_steps),
    ];
    for (const { summary, live } of sessions) {
        const file = join(summary.path, "AGENTS.md");
        if (live && existsSync(file)) {
            steps.push({
                what: `AGENTS.md of ${summary.dir}`,
                run: () => rewrite(file, () => agents.write_agents_file(summary)),
            });
        }
    }
    const accounts = accounts_path(home, from);
    if (existsSync(accounts)) {
        steps.push({
            what: `the accounts file ${accounts}`,
            run: () => move(accounts, accounts_path(home, to)),
        });
    }
    const library = private_library_dir(home, from);
    if (entry_exists(library)) {
        steps.push({
            what: `the private library ${library}`,
            run: () => move(library, private_library_dir(home, to)),
        });
    }
    if (settings !== null) {
        const file = settings_path(home);
        steps.push({
            what: `the settings file ${file}`,
            run: () => rewrite(file, () => {
                const written = write_settings(home, settings, plugins?.settings_plugins);
                if (typeof written === "string") {
                    throw new Error(written);
                }
            }),
        });
    }
    return steps;
}

/**
 * Renames the project `name` to `to`. Throws a `ProjectRefusal` for a name that cannot be
 * taken and for a project that cannot be renamed, a `RenameBlocked` while something
 * blocks, and the sentence of a write that failed, after the writes before it were undone.
 */
export function rename_project(deps: RenameDeps, name: string, to: string): Renamed {
    const { home, plugins, approvals } = deps;
    const project = find_project(home, name, deps.log);
    refuse_name(home, project, to);
    const blockers = rename_blockers(deps, name);
    if (blockers.length > 0) {
        throw new RenameBlocked(blockers);
    }
    const folder = dirname(project.path);
    const target = join(dirname(folder), to);
    if (entry_exists(target)) {
        throw new ProjectRefusal(`${target} exists; pick another name`, 409);
    }
    if (existsSync(accounts_path(home, to))) {
        const kept = accounts_path(home, to);
        throw new ProjectRefusal(
            `${kept} exists: the accounts of an earlier project "${to}". Move the file away ` +
                "or pick another name.",
            409,
        );
    }
    if (entry_exists(private_library_dir(home, to))) {
        const kept = private_library_dir(home, to);
        throw new ProjectRefusal(
            `${kept} exists: the private library of an earlier project "${to}". Move the ` +
                "folder away or pick another name.",
            409,
        );
    }
    const sessions = own_sessions(home, name, to);
    refuse_paths_through(folder, read_spec_file(project.path), sessions);
    const paths = { from: name, to, from_path: project.path, to_path: join(target, SPEC_FILE) };
    const renamed: Renamed = { ...paths, settings: renamed_settings(deps, paths) };
    const text = readFileSync(project.path, "utf8");
    const spec_text = renamed_spec_text(text, name, to, project.path);
    const steps = file_steps(deps, renamed, spec_text, sessions);
    if (plugins !== undefined) {
        steps.push({
            what: "the move of what the plugins keep",
            run: () => {
                plugins.project_renamed({ from: name, to });
                return () => plugins.project_renamed({ from: to, to: name });
            },
        });
    }
    const undo = run_steps(steps);
    try {
        approvals?.move_project(name, to);
    } catch (error) {
        throw failure("the approvals file", error, undo());
    }
    deps.log(`projects: renamed ${name} to ${to} (${renamed.to_path}), ` +
        `${sessions.length} sessions followed`);
    return renamed;
}
