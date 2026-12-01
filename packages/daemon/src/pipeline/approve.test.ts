// Goal: prove `approve` without GitHub. A quiet pull request by someone else is approved
// as the operator and the head is recorded; a draft, a red check, an open thread, an
// author's own pull request and a head already approved are refused; a later head is asked
// for again. Method: fake gh/git runners, a temporary SPINNER_HOME, no network.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import type {
    PipelineConfig,
    PrFacts,
    PullRequest,
    Session,
    SessionSummary,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session, read_session, write_session } from "../store/session-store.js";
import { approve_blocker, approve_prs, approve_view } from "./approve.js";
import { pipeline_config_from_spec } from "./config.js";
import type { GhRunner, PrNode, PrResponse } from "./github.js";
import type { GithubWriter } from "./github-write.js";

const HEAD = "c46867ff747b5d774b3073ead5ebc54c939bdfb4";
const NEXT = "d57978aa858c6e885c4184fbe6fcd65d040ce0c5";

function config_with(write_repos: string[] = ["acme/backend"]): PipelineConfig {
    return pipeline_config_from_spec({
        pipeline: {
            github: {
                bot_logins: ["devin-ai-integration[bot]"],
                write_repos,
                owner_login: "owner-1",
            },
        },
    });
}

function response(patch: Partial<PrNode> = {}): PrResponse {
    const node: PrNode = {
        number: 4812,
        url: "https://github.com/acme/backend/pull/4812",
        title: "feat: example",
        isDraft: false,
        state: "OPEN",
        reviewDecision: "APPROVED",
        author: { login: "human-1" },
        baseRefName: "main",
        headRefName: "feat/example",
        headRefOid: HEAD,
        updatedAt: "2026-10-27T00:00:00Z",
        mergeQueueEntry: null,
        commits: {
            nodes: [{
                commit: {
                    oid: HEAD,
                    statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                            nodes: [{
                                __typename: "CheckRun",
                                name: "test",
                                status: "COMPLETED",
                                conclusion: "SUCCESS",
                            }],
                        },
                    },
                },
            }],
        },
        reviews: {
            nodes: [{
                author: { login: "owner-1" },
                state: "APPROVED",
                submittedAt: "2026-10-27T00:01:00Z",
                commit: { oid: HEAD },
            }],
        },
        reviewThreads: { totalCount: 0, nodes: [] },
        timelineItems: { nodes: [] },
        ...patch,
    };
    return { data: { repository: { pullRequest: node } } };
}

class Fake implements GithubWriter {
    writes: string[][] = [];
    diff = { additions: 12, deletions: 3, changedFiles: 2 };
    body: PrResponse = response();
    gh: GhRunner = async (args) => {
        this.writes.push(args);
        return "";
    };
    git = async (): Promise<string> => "";
    reads: GhRunner = async (args) => {
        if (args[0] === "api" && args[1] === "user") {
            return "owner-1\n";
        }
        if (args[0] === "pr" && args[1] === "view") {
            return JSON.stringify(this.diff);
        }
        if (args[0] === "api" && args[1] === "graphql") {
            return JSON.stringify(this.body);
        }
        throw new Error(`fake gh read: ${args.join(" ")}`);
    };
}

function pr_with(patch: Partial<PullRequest>): PrFacts {
    return {
        repo: "backend",
        number: 4812,
        url: "https://github.com/acme/backend/pull/4812",
        title: "feat: example",
        author: "human-1",
        state: "open",
        head: HEAD,
        checks: "green",
        approval_check: "pending",
        approvals: { required: ["peer", "owner"], peer: ["human-2"], owner: false },
        threads: { bots_open: 0, humans_open: 0, resolved: 1 },
        review: "none",
        bot_reviewed_head: null,
        queue: "none",
        last_activity: "2026-10-27T00:00:00Z",
        ...patch,
    };
}

let home: SpinnerHome;
let fake: Fake;

function session_with(pr: PullRequest): SessionSummary {
    const created = create_session(home, { title: "Approve" });
    mkdirSync(join(created.path, "worktrees", "backend"), { recursive: true });
    const session: Session = {
        ...created.session,
        repos: {
            backend: {
                path: "~/code/backend",
                worktree: "worktrees/backend",
                changed: true,
                pr,
            },
        },
        pipeline: { slack_post: null },
    };
    write_session({ ...created, session });
    const read = read_session(home, created.dir);
    if (!read.ok) {
        throw new Error(read.error);
    }
    return read.summary;
}

beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), "spinner-approve-"));
    home = resolve_home({ SPINNER_HOME: join(root, "h") });
    fake = new Fake();
});

describe("approve", () => {
    it("refuses a draft, red CI, an open thread, the author and a recorded head", () => {
        const summary = session_with(pr_with({}));
        const session = summary.session;
        const quiet = pr_with({});
        expect(approve_blocker(quiet, session, "owner-1")).toBeNull();
        expect(approve_blocker(pr_with({ state: "draft" }), session, "owner-1")).toBe(
            "PR is draft",
        );
        expect(approve_blocker(pr_with({ state: "closed" }), session, "owner-1")).toBe(
            "PR is closed",
        );
        expect(approve_blocker(pr_with({ author: "owner-1" }), session, "owner-1")).toBe(
            "you are the author; GitHub does not accept an author's approval",
        );
        expect(approve_blocker(pr_with({ checks: "red" }), session, "owner-1")).toBe(
            "checks are red",
        );
        const threads = { bots_open: 1, humans_open: 0, resolved: 0 };
        expect(approve_blocker(pr_with({ threads }), session, "owner-1")).toBe("1 open thread");
        const owned = pr_with({ approvals: { required: ["owner"], peer: [], owner: true } });
        const done = `already approved at ${HEAD.slice(0, 7)}`;
        expect(approve_blocker(owned, session, "owner-1")).toBe(done);
        session.pipeline = { slack_post: null, approved_heads: { backend: HEAD } };
        expect(approve_blocker(quiet, session, "owner-1")).toBe(
            `already approved at ${HEAD.slice(0, 7)}`,
        );
        expect(approve_blocker(pr_with({ head: NEXT }), session, "owner-1")).toBeNull();
    });

    it("shows the head, the diff and the blocker, and submits only on confirm", async () => {
        const summary = session_with(pr_with({}));
        const config = config_with();
        const view = await approve_view(summary, { gh: fake.reads, config });
        expect(view.as).toBe("owner-1");
        expect(view.prs).toEqual([{
            repo: "backend",
            number: 4812,
            url: "https://github.com/acme/backend/pull/4812",
            title: "feat: example",
            state: "open",
            head: HEAD,
            diff: { files: 2, additions: 12, deletions: 3 },
            open_threads: 0,
            approved: false,
            blocked: null,
        }]);
        expect(fake.writes).toEqual([]);
    });

    it("submits the review as the operator and records the head", async () => {
        const summary = session_with(pr_with({}));
        const config = config_with();
        const lines: string[] = [];
        const result = await approve_prs(home, summary, { confirm: true }, {
            gh: fake.reads,
            writer: fake,
            config,
            log: (line) => lines.push(line),
            now: () => new Date("2026-11-30T12:00:00Z"),
        });
        expect(result.approved).toEqual(["backend#4812"]);
        expect(fake.writes).toEqual([[
            "pr", "review", "https://github.com/acme/backend/pull/4812", "--approve",
        ]]);
        expect(lines.some((line) => line.includes("approved as owner-1"))).toBe(true);
        const yaml = readFileSync(join(summary.path, "session.yaml"), "utf8");
        const file = parse(yaml) as Session;
        expect(file.pipeline?.approved_heads).toEqual({ backend: HEAD });
        expect(file.repos["backend"]?.pr?.approvals.owner).toBe(true);
        await expect(approve_prs(home, result.summary, { confirm: true }, {
            gh: fake.reads, writer: fake, config,
        })).rejects.toThrow(/nothing to approve/);
        expect(fake.writes).toHaveLength(1);
    });

    it("refuses a repo off the allow-list, and one with no pull request", async () => {
        const summary = session_with(pr_with({}));
        const blocked = config_with([]);
        await expect(approve_prs(home, summary, { confirm: true }, {
            gh: fake.reads, writer: fake, config: blocked,
        })).rejects.toThrow(/not in pipeline.github.write_repos/);
        expect(fake.writes).toEqual([]);
        const missing = config_with();
        await expect(approve_prs(home, summary, { confirm: true, pr: "web" }, {
            gh: fake.reads, writer: fake, config: missing,
        })).rejects.toThrow(/no PR for repo "web"/);
    });
});
