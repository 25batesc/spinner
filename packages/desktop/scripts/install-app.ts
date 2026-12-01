// Builds Spinner.app when the bundle is missing or older than dist, then copies it to
// ~/Applications (or `--to <dir>`). Does not launch the installed app.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    install_bundle,
    open_instructions,
    package_needed,
    read_process_commands,
    bundle_is_running,
} from "../src/install-app.ts";

const package_root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo_root = resolve(package_root, "..", "..");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const source_app = join(package_root, "dist-app", `Spinner-darwin-${arch}`, "Spinner.app");
const source_binary = join(source_app, "Contents", "MacOS", "Spinner");

const to_flag = process.argv.indexOf("--to");
const dest_dir = to_flag === -1 ? join(homedir(), "Applications") : process.argv[to_flag + 1];
if (dest_dir === undefined || dest_dir === "") {
    throw new Error("--to needs a directory");
}

const dist_main = join(package_root, "dist", "main.js");
const icon = join(package_root, "assets", "icon.icns");
if (package_needed(source_binary, [dist_main, icon])) {
    if (!existsSync(dist_main)) {
        execFileSync("pnpm", ["--filter", "@spinner/desktop", "build"], {
            cwd: repo_root,
            stdio: "inherit",
        });
    }
    execFileSync(process.execPath, [join(package_root, "scripts", "package.ts")], {
        stdio: "inherit",
    });
}

const installed = install_bundle({
    source_app,
    dest_dir,
    running: (app_path) => bundle_is_running(app_path, read_process_commands()),
});
console.log(`installed ${installed}`);
console.log(open_instructions());
