// pi's packages, as the Skills page lists them: each entry of `settings.packages` with what
// its directory carries. The page installs and removes a package only through `pi install`
// and `pi remove`, as a job; pi owns the directories and the settings entry. A package can
// carry extensions, which are code that runs inside pi, so the lists name them.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { PiPackage, PiPackagesResponse } from "@spinner/protocol";
import {
    PI_PACKAGE_GALLERY_URL, SKILL_PACKAGE_ITEMS_MAX, SKILL_PACKAGES_MAX, SKILL_PI_SECONDS_MAX,
    SKILL_SOURCE_URL_MAX,
} from "@spinner/protocol";
import type { JobLog } from "../jobs/jobs.js";
import { package_form, type SkillPlaces } from "./discover.js";
import {
    package_skill_files, package_source, read_manifest, type ResourceKind,
} from "./pi-rules.js";
import { is_one_word, read_pi_settings, SkillRefusal } from "./pi-settings.js";

/** What a conventional directory of a package holds, by kind: the file names pi reads. */
const CONVENTION: Record<Exclude<ResourceKind, "skills">, RegExp> = {
    extensions: /\.(ts|js)$/,
    prompts: /\.md$/,
    themes: /\.json$/,
};

/**
 * The entries of one kind a package carries: the manifest's list as written, else the names
 * in the conventional directory (an extension can be a directory). This is what the page
 * shows before a remove, not what pi loads; pi's own walk decides that.
 */
function carried(root: string, kind: Exclude<ResourceKind, "skills">): string[] {
    const listed = read_manifest(root)?.[kind];
    if (listed !== undefined) {
        return listed.slice(0, SKILL_PACKAGE_ITEMS_MAX);
    }
    const dir = join(root, kind);
    let names: string[];
    try {
        names = readdirSync(dir).sort();
    } catch {
        return [];
    }
    return names
        .filter((name) => !name.startsWith("."))
        .filter((name) => CONVENTION[kind].test(name)
            || (kind === "extensions" && statSync(join(dir, name)).isDirectory()))
        .slice(0, SKILL_PACKAGE_ITEMS_MAX)
        .map((name) => `${kind}/${name}`);
}

/** `GET /skills/packages`. */
export function list_packages(places: SkillPlaces): PiPackagesResponse {
    const settings = read_pi_settings(places.config_dir);
    const packages: PiPackage[] = [];
    for (const { entry } of settings.packages.slice(0, SKILL_PACKAGES_MAX)) {
        const source = typeof entry === "string" ? entry : entry.source;
        const place = package_source(source, places.config_dir, places.user_home);
        const installed = existsSync(place.path) && statSync(place.path).isDirectory();
        const form = package_form(entry);
        const skills = installed
            ? package_skill_files(place.path, places.user_home, form).files
                .slice(0, SKILL_PACKAGE_ITEMS_MAX)
                .map((file) => relative(place.path, file).split(sep).join("/"))
            : [];
        packages.push({
            source,
            kind: place.kind,
            filtered: typeof entry !== "string",
            path: existsSync(place.path) ? place.path : null,
            skills,
            extensions: installed ? carried(place.path, "extensions") : [],
            prompts: installed ? carried(place.path, "prompts") : [],
            themes: installed ? carried(place.path, "themes") : [],
        });
    }
    return { packages, gallery: PI_PACKAGE_GALLERY_URL };
}

/** A package source as `pi install` takes it: one bounded word that is not an option. */
export function checked_package_source(input: unknown): string {
    const source = typeof input === "string" ? input.trim() : "";
    // White space or a control character would make a second argument of pi's command.
    if (source === "" || source.length > SKILL_SOURCE_URL_MAX || source.startsWith("-")
        || !is_one_word(source)) {
        throw new SkillRefusal(
            "A package is one source: `npm:<name>`, `git:<host>/<path>`, a URL or a path.", 400,
        );
    }
    return source;
}

/** The source must be one of the settings' own, so `pi remove` gets nothing else. */
export function configured_package_source(places: SkillPlaces, input: unknown): string {
    const source = checked_package_source(input);
    const settings = read_pi_settings(places.config_dir);
    const known = settings.packages.some(
        ({ entry }) => (typeof entry === "string" ? entry : entry.source) === source,
    );
    if (!known) {
        throw new SkillRefusal(`${source} is not a package of pi's settings.`, 404);
    }
    return source;
}

/**
 * Runs `pi install <source>` or `pi remove <source>` for a job: pi's lines go to the job's
 * log, and a run that fails or outlasts `bound_ms` is the job's failure, as a sentence.
 * pi gets the config directory the page reads, so a test's pi writes a temporary one.
 */
export function run_pi_package(
    pi: string, verb: "install" | "remove", source: string, places: SkillPlaces, log: JobLog,
    bound_ms: number = SKILL_PI_SECONDS_MAX * 1000,
): Promise<void> {
    return new Promise((done, reject) => {
        log(`Running pi ${verb} ${source}`);
        const child = spawn(pi, [verb, source], {
            cwd: places.home.root,
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, PI_CODING_AGENT_DIR: places.config_dir },
        });
        let rest = "";
        let last = "";
        const lines = (chunk: Buffer): void => {
            const parts = (rest + chunk.toString("utf8")).split("\n");
            rest = parts.pop() ?? "";
            for (const line of parts.map((part) => part.trimEnd()).filter((part) => part !== "")) {
                last = line;
                log(line);
            }
        };
        child.stdout.on("data", lines);
        child.stderr.on("data", lines);
        let late = false;
        const timer = setTimeout(() => {
            late = true;
            child.kill("SIGKILL");
        }, bound_ms);
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (late) {
                const seconds = Math.round(bound_ms / 1000);
                reject(new Error(`pi ${verb} did not end within ${seconds} s.`));
            } else if (code !== 0) {
                reject(new Error(`pi ${verb} ${source} failed (exit ${code ?? "?"}): ${last}`));
            } else {
                done();
            }
        });
    });
}
