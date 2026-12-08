// The files of a folder that no git repository holds: a project's private library
// (`library/project-library.ts`). Git says what a worktree lists; here the rule is the one
// of the session's own files: a name that starts with a dot is not listed, a symbolic link
// is not listed and not followed. The walk is a loop over a queue of folders, bounded by
// `LIBRARY_ENTRIES_MAX` files and `LIBRARY_DEPTH_MAX` levels. Nothing here writes.
import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { LIBRARY_DEPTH_MAX, LIBRARY_ENTRIES_MAX } from "@spinner/protocol";

/** True when no part of `path` starts with a dot. */
function undotted(path: string): boolean {
    return path.split("/").every((part) => !part.startsWith("."));
}

/** The entries of one folder; none when it left between the listing and the read. */
function children(root: string, dir: string): Dirent[] {
    try {
        return readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
        return [];
    }
}

/**
 * The listed files under each of `paths` (relative to `root`, `/` separated), or under the
 * whole folder for no path. A path that is a file answers itself, without a walk.
 */
export function plain_files(root: string, paths: readonly string[]): string[] {
    const files: string[] = [];
    const queue: string[] = [];
    for (const path of paths.length === 0 ? [""] : paths) {
        if (path !== "" && !undotted(path)) {
            continue;
        }
        const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
        if (stat?.isFile() === true) {
            files.push(path);
        } else if (stat?.isDirectory() === true) {
            queue.push(path);
        }
    }
    for (let index = 0; index < queue.length && files.length < LIBRARY_ENTRIES_MAX; index += 1) {
        const dir = queue[index] ?? "";
        const depth = dir === "" ? 0 : dir.split("/").length;
        for (const child of children(root, dir)) {
            const path = dir === "" ? child.name : `${dir}/${child.name}`;
            if (child.name.startsWith(".") || files.length >= LIBRARY_ENTRIES_MAX) {
                continue;
            }
            if (child.isFile()) {
                files.push(path);
            } else if (child.isDirectory() && depth + 1 < LIBRARY_DEPTH_MAX) {
                queue.push(path);
            }
        }
    }
    return files;
}
