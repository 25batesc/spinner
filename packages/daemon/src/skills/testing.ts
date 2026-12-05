// What the Skills tests share: a machine made of temporary directories (pi's config
// directory, the operator's home, a Spinner home) and invented skills. Nothing here reads a
// path outside the directory `temp_machine` made.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve_home } from "../home.js";
import type { SkillPlaces } from "./discover.js";

export interface TempMachine {
    root: string;
    places: SkillPlaces;
    close: () => void;
}

export function temp_machine(): TempMachine {
    // The real path, so a path pi or git prints (`/private/var` on macOS) compares equal.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "spinner-skills-")));
    const config_dir = join(root, "pi-config");
    const user_home = join(root, "home");
    mkdirSync(join(config_dir, "skills"), { recursive: true });
    mkdirSync(user_home, { recursive: true });
    const home = resolve_home({ SPINNER_HOME: join(root, "spinner-home") });
    mkdirSync(home.root, { recursive: true });
    return {
        root,
        places: { config_dir, user_home, home },
        close: () => rmSync(root, { recursive: true, force: true }),
    };
}

/** Writes `<dir>/SKILL.md` with a name and a description, and returns the file's path. */
export function write_skill(
    dir: string, name: string, description: string, extra: string = "",
): string {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    writeFileSync(
        file,
        `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# ${name}\n\nSteps.\n`,
    );
    return file;
}

export function write_settings_json(config_dir: string, value: unknown): string {
    const path = join(config_dir, "settings.json");
    writeFileSync(path, JSON.stringify(value, null, 2));
    return path;
}
