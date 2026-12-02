// What the plugin asks GitHub, through the `gh` of the poll round (`PluginRound.gh`, the
// operator's own login). Three calls, and every one is a GET of the REST API with nothing
// but a path: where a merged pull request went, the commits of a production branch, and
// whether that branch contains a commit. The daemon's own poll stores none of the three.
// A call that fails throws; `release.ts` logs it and asks again at the next round.
import type { PluginBlock, PluginJson, PluginRound } from "@spinner/protocol";
import type { LinearMerge } from "../protocol/linear.js";

export type Gh = PluginRound["gh"];

/** Commits one page of a listing holds. GitHub's own upper bound. */
export const RELEASE_PAGE_COMMITS = 100;

export interface PrRef {
    /** `owner/name`. */
    slug: string;
    number: number;
}

/** `https://github.com/<owner>/<name>/pull/<n>` as GitHub's API names it; null for another. */
export function pr_ref(url: string): PrRef | null {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/.exec(url.trim());
    if (match === null) {
        return null;
    }
    return { slug: match[1] ?? "", number: Number.parseInt(match[2] ?? "", 10) };
}

function json_of(text: string): PluginJson {
    // SAFETY: `JSON.parse` answers a JSON value or throws, and `PluginJson` is that type.
    return JSON.parse(text) as PluginJson;
}

function record(value: PluginJson | undefined): PluginBlock {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value;
    }
    return {};
}

function text(value: PluginJson | undefined): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

/** The merge of a pull request; null when GitHub says it is not merged. */
export async function read_merge(gh: Gh, ref: PrRef): Promise<LinearMerge | null> {
    const pull = record(json_of(await gh(["api", `repos/${ref.slug}/pulls/${ref.number}`])));
    const base = text(record(pull["base"])["ref"]);
    const commit = text(pull["merge_commit_sha"]);
    const at = text(pull["merged_at"]);
    if (pull["merged"] !== true || base === null || commit === null || at === null) {
        return null;
    }
    return { base, commit, at };
}

/** One commit of a production branch, as the release finder reads it. */
export interface ProductionCommit {
    sha: string;
    /** The first line of its message. */
    subject: string;
    /** True for a commit with two or more parents: it brought another branch's history. */
    joins: boolean;
}

/** One page of a listing. `last` is true for a page that is not full: none follows it. */
export interface CommitPage {
    commits: ProductionCommit[];
    last: boolean;
}

/** Page `page` of the commits of `branch` since `since` (ISO 8601), newest first. */
export async function list_commits(
    gh: Gh,
    slug: string,
    branch: string,
    since: string,
    page: number,
): Promise<CommitPage> {
    const query = `sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(since)}` +
        `&per_page=${RELEASE_PAGE_COMMITS}&page=${page}`;
    const listed = json_of(await gh(["api", `repos/${slug}/commits?${query}`]));
    if (!Array.isArray(listed)) {
        throw new Error(`GitHub listed no commits of ${slug} ${branch}`);
    }
    const commits: ProductionCommit[] = [];
    for (const entry of listed) {
        const node = record(entry);
        const sha = text(node["sha"]);
        if (sha === null) {
            continue;
        }
        const message = text(record(node["commit"])["message"]) ?? "";
        const parents = node["parents"];
        commits.push({
            sha,
            subject: message.split("\n")[0] ?? "",
            joins: Array.isArray(parents) && parents.length >= 2,
        });
    }
    return { commits, last: listed.length < RELEASE_PAGE_COMMITS };
}

/**
 * True when `branch` contains `commit`. GitHub compares the commit with the branch: it is
 * `behind` the branch, or `identical` to its head, when the branch holds it.
 */
export async function branch_contains(
    gh: Gh,
    slug: string,
    branch: string,
    commit: string,
): Promise<boolean> {
    const path = `repos/${slug}/compare/${branch}...${commit}?per_page=1`;
    const status = text(record(json_of(await gh(["api", path])))["status"]);
    return status === "behind" || status === "identical";
}
