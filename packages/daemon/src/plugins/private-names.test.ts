// Goal: the public tree names no employer, none of its products and no private ticket
// (docs/WRITING.md, rule 13).
// The names left the current files on 2026-12-01; this test fails when a later change puts
// one back. Method: ask git for the files it tracks and the new files it does not ignore,
// leave out `docs/history/` (the record, kept as written), the lock files (their hashes are
// random letters) and the images, and look for each name in each file and each path.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The names, put together here so that this file passes its own check. */
const EMPLOYER = new RegExp(["kn", "it"].join(""), "i");
const TICKET = new RegExp(["GK", "A-"].join(""));
/** A product of the employer: on 2026-12-06 it reached nine files as an example's name. */
const PRODUCT = new RegExp(["fea", "sbot"].join(""), "i");
const NAMES = [EMPLOYER, TICKET, PRODUCT];

const HISTORY = "docs/history/";
const SKIPPED = /(^|\/)(pnpm-lock\.yaml|package-lock\.json)$|\.(png|icns)$/;

function public_files(): string[] {
    const listed = execFileSync(
        "git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        { cwd: root, encoding: "utf8" },
    );
    return listed.split("\0").filter((path) =>
        path !== "" && !path.startsWith(HISTORY) && !SKIPPED.test(path)
        // A file moved in the working tree is still listed under its old path.
        && existsSync(join(root, path)));
}

/** `path:line` of every place a name is written. */
function mentions(path: string, text: string): string[] {
    const found = NAMES.some((name) => name.test(path)) ? [path] : [];
    text.split("\n").forEach((line, index) => {
        if (NAMES.some((name) => name.test(line))) {
            found.push(`${path}:${index + 1}`);
        }
    });
    return found;
}

describe("the public tree", () => {
    it("names no employer and no private ticket outside docs/history", () => {
        const files = public_files();
        // A list that found nothing would pass for the wrong reason.
        expect(files.length).toBeGreaterThan(500);
        expect(files).toContain("README.md");
        expect(files.flatMap((path) => mentions(path, readFileSync(join(root, path), "utf8"))))
            .toEqual([]);
    });

    it("finds a name where it is written, in any case for the employer", () => {
        const employer = ["Kn", "it"].join("");
        const ticket = ["GK", "A-2688"].join("");
        expect(mentions("a.md", `one\nthe ${employer}UI repo\n${ticket}`))
            .toEqual(["a.md:2", "a.md:3"]);
        expect(mentions(`local/${employer}/spinner.yaml`, "")).toEqual([
            `local/${employer}/spinner.yaml`,
        ]);
        expect(mentions("a.md", "team: ENG\nacme")).toEqual([]);
        const product = ["Fea", "sbot"].join("");
        expect(mentions("a.md", `web.${product.toLowerCase()}-evals.atlas.localhost`))
            .toEqual(["a.md:1"]);
    });
});
