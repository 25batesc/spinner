// Goal: the `library` key of a spec is optional and checked as the other keys are, and the
// path rules the daemon and the UI share answer the same for both kinds of library.
// Method: the pure functions on small specs.
import { describe, expect, it } from "vitest";
import {
    LIBRARY_PATH_CHARS_MAX,
    library_inside,
    library_place,
    library_problems,
    library_publish_path_problem,
    library_repo_path,
    library_where,
    normalize_library_publish_path,
} from "./library.js";

function spec(library?: unknown): Record<string, unknown> {
    const base = { name: "webshop", base: "main", repos: { web: { path: "~/web" } }, services: {} };
    return library === undefined ? base : { ...base, library };
}

function sentences(library?: unknown): string[] {
    return library_problems(spec(library)).map((problem) => problem.message);
}

describe("library_problems", () => {
    it("finds nothing in a spec without the key, with `private`, or with a folder", () => {
        expect(sentences()).toEqual([]);
        expect(sentences("private")).toEqual([]);
        expect(sentences({ repo: "web", path: "docs" })).toEqual([]);
        expect(sentences({ repo: "web", path: "docs/knowledge/" })).toEqual([]);
    });

    it("refuses another shape and a repo that is not of the spec", () => {
        expect(sentences("docs")).toEqual([
            "library must be `private` or a mapping with `repo` and `path`.",
        ]);
        expect(sentences(["docs"])).toHaveLength(1);
        expect(sentences({ repo: "api", path: "docs" })).toEqual([
            'library.repo "api" is not under repos.',
        ]);
    });

    it("refuses a path that is empty, absolute, the root, or that leaves the repo", () => {
        const of = (path: unknown): string => sentences({ repo: "web", path })[0] ?? "";
        expect(of("")).toBe("library.path must name a folder of the repo, for example `docs`.");
        expect(of(undefined)).toContain("must name a folder of the repo");
        expect(of("/srv/docs")).toBe("library.path must be relative to the repo.");
        expect(of("~/docs")).toBe("library.path must be relative to the repo.");
        expect(of("docs/../../notes")).toBe("library.path must not hold `..`.");
        expect(of(".")).toContain("below the repo's root");
        expect(of("./")).toContain("below the repo's root");
        expect(of("docs//x")).toContain("below the repo's root");
        expect(of(".git/notes")).toBe("library.path must not be inside `.git`.");
        expect(of("d".repeat(LIBRARY_PATH_CHARS_MAX + 1))).toContain("at most");
    });

    it("names the place of each problem", () => {
        const problems = library_problems(spec({ repo: "api", path: "/x" }));
        expect(problems.map((problem) => problem.path)).toEqual([
            ["library", "repo"], ["library", "path"],
        ]);
    });
});

describe("the place of a library", () => {
    const repo = { repo: "web", path: "docs" };
    const own = { repo: null, path: "" };

    it("reads the key, without a slash at the end of the folder", () => {
        expect(library_place(undefined)).toBeNull();
        expect(library_place("private")).toEqual(own);
        expect(library_place({ repo: "web", path: "docs/" })).toEqual(repo);
    });

    it("says where it is in one line", () => {
        expect(library_where(repo)).toBe("docs/ of web");
        expect(library_where(own)).toBe("private, in Spinner's home");
    });

    it("maps a path of the repo into the folder and back", () => {
        expect(library_inside(repo, "docs/design.md")).toBe("design.md");
        expect(library_inside(repo, "docs")).toBe("");
        expect(library_inside(repo, "docsx/design.md")).toBeNull();
        expect(library_inside(repo, "src/app.ts")).toBeNull();
        expect(library_inside(own, "bible.md")).toBe("bible.md");
        expect(library_repo_path(repo, "a/b.md")).toBe("docs/a/b.md");
        expect(library_repo_path(repo, "")).toBe("docs");
        expect(library_repo_path(own, "a/b.md")).toBe("a/b.md");
    });
});

describe("library_publish_path_problem", () => {
    it("accepts clean relative folder paths and normalizes trailing slashes", () => {
        expect(library_publish_path_problem("docs")).toBeNull();
        expect(library_publish_path_problem("docs/handbook/")).toBeNull();
        expect(library_publish_path_problem("  docs/notes/  ")).toBeNull();
        expect(normalize_library_publish_path("  docs/notes///  ")).toBe("docs/notes");
    });

    it("refuses empty, absolute, traversal, hidden, secret, and overlong paths", () => {
        expect(library_publish_path_problem("")).toContain("must name a folder");
        expect(library_publish_path_problem(".")).toContain("below the repo's root");
        expect(library_publish_path_problem("/docs")).toContain("relative to the repo");
        expect(library_publish_path_problem("../docs")).toContain("must not hold `..`");
        expect(library_publish_path_problem(".git/docs")).toContain("`.git`");
        expect(library_publish_path_problem(".hidden")).toContain("hidden folder");
        expect(library_publish_path_problem("docs/.secret")).toContain("hidden folder");
        expect(library_publish_path_problem("credentials.json")).toContain("hidden or secret");
        expect(library_publish_path_problem("docs\0bad")).toContain("NUL");
        expect(library_publish_path_problem("d".repeat(LIBRARY_PATH_CHARS_MAX + 1)))
            .toContain("at most");
    });
});
