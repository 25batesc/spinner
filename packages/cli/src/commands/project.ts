// `spinner project export|import|check|fix`: a project as one file to send, that file made
// a project on this machine, and what the machine lacks for a project. Like the other
// commands it works through the daemon's library, so no daemon needs to run. An import
// prints every command the file can run and asks before anything is done.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
    PluginHost,
    ProjectChecker,
    default_plugins_dir,
    discover_plugins,
    export_project,
    inspect_import,
    machine_probes,
    plan_import,
    run_import,
    type SpinnerHome,
} from "@spinner/daemon";
import type {
    ProjectCheckLine,
    ProjectImportRepo,
    ProjectInspectResponse,
} from "@spinner/protocol";
import { describe_error, type CliIo, type Command } from "./command.js";
import { confirm_on_terminal } from "./confirm.js";

const USAGE =
    "export <name> [--out <file>] | import <file> [--repo <key>=<path>]... " +
    "[--clone-into <dir>] [--replace] [--yes] | check <name> | fix <name> <id>";

export const project_command: Command = {
    name: "project",
    usage: USAGE,
    summary: "share a project as one file, import one, check what this machine lacks",
    run: run_project,
};

async function run_project(args: string[], home: SpinnerHome, io: CliIo): Promise<number> {
    const [verb, ...rest] = args;
    try {
        if (verb === "export") {
            return run_export(rest, home, io);
        }
        if (verb === "import") {
            return await run_import_file(rest, home, io);
        }
        if (verb === "check") {
            return await run_check(rest, home, io);
        }
        if (verb === "fix") {
            return await run_fix(rest, home, io);
        }
    } catch (error) {
        io.err(`spinner project: ${describe_error(error)}`);
        return 1;
    }
    io.err(`spinner project: usage: spinner project ${USAGE}`);
    return 1;
}

/** The person's home directory: `HOME` of the command's environment, as a shell reads it. */
function user_home(io: CliIo): string {
    return io.env["HOME"] ?? homedir();
}

/**
 * The checker, with the lines of the checkout's plugins that are switched on, as the
 * daemon's check has them. A plugin that does not load adds no line here; the daemon's
 * Settings say why.
 */
async function checker(home: SpinnerHome, io: CliIo): Promise<ProjectChecker> {
    const silent = (): void => undefined;
    const found = await discover_plugins(default_plugins_dir());
    const host = new PluginHost(
        { home, cwd: process.cwd(), log: silent, env: io.env }, found.plugins, found.failures,
    );
    const probes = machine_probes(home, io.env);
    return new ProjectChecker(home, probes, silent, host.project_checks.bind(host));
}

function run_export(args: string[], home: SpinnerHome, io: CliIo): number {
    const parsed = parseArgs({
        args,
        options: { out: { type: "string" } },
        allowPositionals: true,
        strict: true,
    });
    const name = parsed.positionals[0];
    if (name === undefined) {
        io.err("spinner project export: a project name is required");
        return 1;
    }
    const exported = export_project(home, name, user_home(io), () => undefined);
    for (const warning of exported.warnings) {
        io.err(`warning: ${warning}`);
    }
    const out = parsed.values.out;
    if (out === undefined) {
        io.out(exported.text.trimEnd());
        return 0;
    }
    writeFileSync(resolve(out), exported.text);
    io.err(`wrote ${resolve(out)}`);
    return 0;
}

async function run_import_file(args: string[], home: SpinnerHome, io: CliIo): Promise<number> {
    const parsed = parseArgs({
        args,
        options: {
            repo: { type: "string", multiple: true },
            "clone-into": { type: "string" },
            replace: { type: "boolean" },
            yes: { type: "boolean" },
        },
        allowPositionals: true,
        strict: true,
    });
    const file = parsed.positionals[0];
    if (file === undefined) {
        io.err("spinner project import: a project file is required");
        return 1;
    }
    const text = readFileSync(resolve(file), "utf8");
    const found = inspect_import(home, text, user_home(io));
    if (found.problems.length > 0) {
        io.err(`spinner project import: ${file} does not load:`);
        found.problems.forEach((problem) => io.err(`  ${problem}`));
        return 1;
    }
    const repos = choose_repos(found, parsed.values.repo ?? [], parsed.values["clone-into"]);
    print_inspection(found, repos, io);
    if (typeof repos === "string") {
        io.err(`spinner project import: ${repos}`);
        return 1;
    }
    const deps = {
        home,
        user_home: user_home(io),
        log: () => undefined,
        now: () => new Date(),
        check: async (name: string) => (await checker(home, io)).check(name),
    };
    const plan = plan_import(deps, { text, repos, replace: parsed.values.replace === true });
    const question = "This file runs the commands above on this machine. Import it? [y/N] ";
    if (parsed.values.yes !== true && !(await confirm_on_terminal(io, question))) {
        io.err("spinner project import: not imported");
        return 1;
    }
    const lines = await run_import(deps, plan, io.out);
    return print_check(plan.name, lines, io);
}

/**
 * Where each repo is: `--repo <key>=<path>` first; else the single clone found, because a
 * person who has the repo wants it used and not cloned a second time; else a clone into
 * `<dir>/<key>` when `--clone-into` is given and no clone was found. A sentence when a repo
 * has none of these: the import stops there and says which flag to give.
 */
function choose_repos(
    found: ProjectInspectResponse,
    flags: string[],
    clone_into: string | undefined,
): Record<string, ProjectImportRepo> | string {
    const given = new Map<string, string>();
    for (const flag of flags) {
        const at = flag.indexOf("=");
        if (at <= 0) {
            return `--repo takes <key>=<path>, not "${flag}"`;
        }
        given.set(flag.slice(0, at), resolve(flag.slice(at + 1)));
    }
    const repos: Record<string, ProjectImportRepo> = {};
    for (const repo of found.repos) {
        const path = given.get(repo.key);
        const [clone, ...others] = repo.clones;
        if (path !== undefined) {
            repos[repo.key] = { path };
        } else if (clone !== undefined && others.length === 0) {
            repos[repo.key] = { path: clone };
        } else if (clone === undefined && clone_into !== undefined) {
            repos[repo.key] = { clone_into: join(resolve(clone_into), repo.key) };
        } else {
            const count = repo.clones.length === 0 ? "no clone" : `${repo.clones.length} clones`;
            return (
                `found ${count} of ${repo.key} (${repo.url ?? "no url"}); ` +
                `pass --repo ${repo.key}=<path>, or --clone-into <dir> to clone it`
            );
        }
    }
    return repos;
}

function print_inspection(
    found: ProjectInspectResponse,
    repos: Record<string, ProjectImportRepo> | string,
    io: CliIo,
): void {
    io.out(`project ${found.name ?? ""}`);
    if (found.existing !== null) {
        io.out(`  a project of that name exists at ${found.existing.path}`);
    }
    for (const repo of found.repos) {
        const choice = typeof repos === "string" ? undefined : repos[repo.key];
        const clones = repo.clones.length === 0 ? "no clone found" : repo.clones.join(", ");
        io.out(`repo ${repo.key}: ${repo.url ?? "no url"} (${clones})`);
        if (choice !== undefined) {
            io.out("path" in choice ? `  use ${choice.path}` : `  clone into ${choice.clone_into}`);
        }
    }
    for (const service of found.services) {
        io.out(`service ${service.name}: ${service.line}`);
    }
    for (const file of found.files) {
        io.out(`file ${file.path} (${file.bytes} bytes)`);
    }
    io.out(`commands this file can run on this machine (${found.commands.length}):`);
    for (const command of found.commands) {
        io.out(`  ${command.source}: ${command.command}`);
    }
}

async function run_check(args: string[], home: SpinnerHome, io: CliIo): Promise<number> {
    const name = args[0];
    if (name === undefined || args.length !== 1) {
        io.err("spinner project check: usage: spinner project check <name>");
        return 1;
    }
    return print_check(name, await (await checker(home, io)).check(name), io);
}

/** One line per fact; exit 1 when a line is missing. */
function print_check(name: string, lines: readonly ProjectCheckLine[], io: CliIo): number {
    const width = Math.max(0, ...lines.map((line) => line.name.length));
    for (const line of lines) {
        const detail = line.detail.trim().split("\n").at(-1) ?? "";
        io.out(`${line.state.padEnd(7)}  ${line.name.padEnd(width)}  ${detail}`.trimEnd());
        if (line.help !== undefined) {
            io.out(`         ${line.help}`);
        }
        if (line.fix !== undefined) {
            io.out(`         fix: spinner project fix ${name} ${line.id}  (${line.fix.label})`);
        }
    }
    const missing = lines.filter((line) => line.state === "missing");
    if (missing.length === 0) {
        return 0;
    }
    io.out(`${missing.length} missing: ${missing.map((line) => line.name).join(", ")}`);
    return 1;
}

async function run_fix(args: string[], home: SpinnerHome, io: CliIo): Promise<number> {
    const [name, id] = args;
    if (name === undefined || id === undefined || args.length !== 2) {
        io.err("spinner project fix: usage: spinner project fix <name> <id>");
        return 1;
    }
    await (await checker(home, io)).fix(name, id)(io.out);
    return 0;
}
