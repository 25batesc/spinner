// A GitHub for the plugin's tests: it answers the three REST reads of `daemon/github.ts`
// from the fixtures beside it, as `gh api <path>` would print them, and records every call.
// A test states what each repository holds: where a pull request was merged, the commits
// of a branch, and the commits a branch contains. No test of this plugin calls GitHub.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "github");

/** One commit as `GET /repos/{owner}/{repo}/commits` lists it, cut to what is read. */
export interface FakeCommit {
    sha: string;
    commit: { committer: { date: string }; message: string };
    parents: { sha: string }[];
}

interface FixtureListing {
    commits: FakeCommit[];
}

function fixture(name: string): string {
    return readFileSync(join(FIXTURES, name), "utf8");
}

/** The commits of `commits-main.json`: a release by cherry-picks, newest first. */
export function fixture_commits(): FakeCommit[] {
    // SAFETY: the fixture is this directory's own file, in the form `FakeCommit` describes.
    return (JSON.parse(fixture("commits-main.json")) as FixtureListing).commits;
}

/** A commit of a production branch. `joins` gives it a second parent, as a merge has. */
export function commit_of(
    sha: string,
    subject: string,
    date: string,
    joins = false,
): FakeCommit {
    const parents = joins ? [{ sha: `${sha}-p1` }, { sha: `${sha}-p2` }] : [{ sha: `${sha}-p1` }];
    return { sha, commit: { committer: { date }, message: `${subject}\n\nbody` }, parents };
}

export class FakeGithub {
    /** Every call, as the arguments `gh` was given. */
    calls: string[][] = [];
    /** The merge of a pull request, by `owner/name#number`. */
    merges = new Map<string, { base: string; commit: string; at: string }>();
    /** The commits of a branch, newest first, by `owner/name#branch`. */
    branches = new Map<string, FakeCommit[]>();
    /** `owner/name#branch#sha` for each commit a branch contains without listing it. */
    contained = new Set<string>();
    /** Repositories (`owner/name`) whose every call fails, as a rate limit would. */
    failing = new Set<string>();

    /** The calls whose path starts with `repos/<owner>/<name>/<rest>`, by `rest`. */
    paths(rest: string): string[] {
        return this.calls
            .map((args) => args[1] ?? "")
            .filter((path) => path.split("/").slice(3).join("/").startsWith(rest));
    }

    /** As `PluginBedOptions.gh`: null for a call that is not one of the plugin's three. */
    answer = async (args: string[]): Promise<string | null> => {
        const path = args[1] ?? "";
        const match = /^repos\/([^/]+\/[^/]+)\/(pulls|commits|compare)([/?].*)$/.exec(path);
        if (args[0] !== "api" || match === null) {
            return null;
        }
        this.calls.push(args);
        const [, slug = "", kind, rest = ""] = match;
        if (this.failing.has(slug)) {
            throw new Error(`gh: API rate limit exceeded\n(${path})`);
        }
        if (kind === "pulls") {
            return this.pull(slug, rest.slice(1));
        }
        if (kind === "commits") {
            return this.listing(slug, new URLSearchParams(rest.slice(1)));
        }
        return this.compare(slug, rest.slice(1).split("?")[0] ?? "");
    };

    /** As `PluginRound.gh`. */
    gh = async (args: string[]): Promise<string> => {
        const answer = await this.answer(args);
        if (answer === null) {
            throw new Error(`the fake GitHub has no answer for: gh ${args.join(" ")}`);
        }
        return answer;
    };

    private pull(slug: string, number: string): string {
        const merge = this.merges.get(`${slug}#${number}`);
        if (merge === undefined) {
            throw new Error(`gh: Not Found (repos/${slug}/pulls/${number})`);
        }
        // SAFETY: the fixture is this directory's own file, a JSON mapping.
        const pull = JSON.parse(fixture("pull-merged.json")) as Record<string, object>;
        return JSON.stringify({
            ...pull,
            number: Number(number),
            merged_at: merge.at,
            merge_commit_sha: merge.commit,
            base: { ...pull["base"], ref: merge.base },
        });
    }

    private listing(slug: string, query: URLSearchParams): string {
        const since = Date.parse(query.get("since") ?? "");
        const size = Number(query.get("per_page"));
        const page = Number(query.get("page"));
        const commits = (this.branches.get(`${slug}#${query.get("sha") ?? ""}`) ?? [])
            .filter((commit) => Date.parse(commit.commit.committer.date) >= since);
        return JSON.stringify(commits.slice((page - 1) * size, page * size));
    }

    private compare(slug: string, basehead: string): string {
        const [branch = "", sha = ""] = basehead.split("...");
        const held = this.contained.has(`${slug}#${branch}#${sha}`);
        return fixture(held ? "compare-behind.json" : "compare-diverged.json");
    }
}
