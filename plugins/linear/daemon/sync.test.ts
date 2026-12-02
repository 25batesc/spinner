// Goal: each pull request of a session gets one Linear ticket, a unit with several gets a
// parent over them, the tickets follow the pull requests' states, and a round in which
// nothing moved sends Linear nothing. Method: sessions on a bed of the daemon's test kit
// (`@spinner/daemon/plugin-testing`); `sync_linear` against an in-memory Linear that counts
// every call; the checks read the fake's issues and `session.yaml`, through the context
// the daemon hands the plugin. The client is checked against a transport that records the
// request, never against Linear itself.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrState, PullRequest, Session } from "@spinner/protocol";
import {
    assign_group, hold_group, plugin_bed, start_change, type PluginBed,
} from "@spinner/daemon/plugin-testing";
import {
    LINEAR_STATES_DEFAULT,
    type LinearConfig,
    type SessionLinear,
} from "../protocol/linear.js";
import { linear_client, LINEAR_URL } from "./client.js";
import { linear_config } from "./config.js";
import { linear_plugin } from "./index.js";
import { ticket_store, type TicketSession, type TicketStore } from "./store.js";
import {
    LINEAR_READS_PER_ROUND_MAX,
    linear_work,
    link_ticket,
    sync_linear,
    sync_linked,
    ticket_mentions,
    unlink_ticket,
    wanted_tickets,
} from "./sync.js";
import { FakeLinear } from "../test/fake-linear.js";

const CONFIG: LinearConfig = {
    team: "GKA",
    labels: { backend: "Backend", admin: "Frontend" },
    states: LINEAR_STATES_DEFAULT,
};

let bed: PluginBed;
/** The session files, through the context the daemon hands the plugin. */
let store: TicketStore;
let linear: FakeLinear;
let dir: string;

beforeEach(() => {
    bed = plugin_bed({ plugins: [] });
    store = ticket_store(bed.context(linear_plugin()));
    linear = new FakeLinear();
    dir = bed.create_session("Client-ready rule");
});

afterEach(async () => {
    await bed.close();
});

function url_of(repo: string, number: number): string {
    return `https://github.com/acme/${repo}/pull/${number}`;
}

function pull(repo: string, number: number, state: PrState, title: string): PullRequest {
    return {
        number, url: url_of(repo, number), author: "skad", state, head: "abc", checks: "green",
        approval_check: "pending", approvals: { required: ["peer"], peer: [], owner: false },
        threads: { bots_open: 0, humans_open: 0, resolved: 0 }, review: "none",
        bot_reviewed_head: null, queue: "none", last_activity: "2026-11-24T10:00:00Z", title,
    };
}

function session(): TicketSession {
    const read = store.read(dir);
    if (read === null) {
        throw new Error(`no session ${dir}`);
    }
    return read;
}

/** The base's session with the plugin's block on it, as a test edits the two at once. */
type Edited = Session & { linear?: SessionLinear };

/**
 * Applies `change` to the session file. The base's fields go through the base's own write;
 * a `linear` the change set goes in as the plugin's block.
 */
function edit(change: (session: Edited) => Session | void): void {
    let block: SessionLinear | undefined;
    bed.edit_session(dir, (current: Edited) => {
        const { linear: set, ...next }: Edited = change(current) ?? current;
        block = set;
        return next;
    });
    if (block !== undefined) {
        store.write(dir, block);
    }
}

/** Sets the pull request of `repo` in the current change. */
function set_pr(repo: string, pr: PullRequest): void {
    edit((current) => {
        current.repos[repo] = { path: `~/${repo}`, worktree: repo, changed: true, pr };
    });
}

function sync(): Promise<number> {
    return sync_linear({ store, api: linear, log: () => undefined }, dir, CONFIG);
}

/** The poller's Linear step: pull-request tickets, then linked tickets. */
function round(): Promise<void> {
    return sync().then(() =>
        sync_linked({ store, api: linear, log: () => undefined }, dir, CONFIG.team),
    );
}

describe("the tickets a session wants", () => {
    it("wants one ticket for a change in one repo, and none before a pull request", () => {
        expect(wanted_tickets(session(), CONFIG)).toEqual([]);
        set_pr("backend", pull("backend", 7, "draft", "feat: a price for every card"));
        expect(wanted_tickets(session(), CONFIG)).toEqual([{
            kind: "pr", key: url_of("backend", 7), unit: "c1", repo: "backend",
            title: "feat: a price for every card", stage: "working", child: false, create: true,
            description: [
                `Pull request: ${url_of("backend", 7)}`, "",
                `Spinner session ${session().session.id}: Client-ready rule`,
            ].join("\n"),
        }]);
    });

    it("wants a parent over the tickets of a change in two repos", () => {
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        set_pr("admin", pull("admin", 3, "draft", "feat: show the rule"));
        const wanted = wanted_tickets(session(), CONFIG);
        expect(wanted.map((ticket) => [ticket.kind, ticket.key, ticket.stage, ticket.child]))
            .toEqual([
                // The parent first. A draft and an open pull request are both in progress.
                ["parent", "c1", "working", false],
                ["pr", url_of("backend", 7), "working", true],
                ["pr", url_of("admin", 3), "working", true],
            ]);
        // Without a group the parent is named after the change.
        expect(wanted[0]?.title).toBe("Client-ready rule");
    });

    it("makes a group the unit: its name, its purpose, the changes' pull requests", () => {
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        edit((current) => {
            const second = start_change(current, {
                id: "c2", title: "Show the rule", branch: "feat/show",
                started: "2099-01-01T00:00:00.000Z", keep_current: true,
            });
            const group = { name: "Price rule", purpose: "No card without a price" };
            return assign_group(assign_group(second, "c1", group), "c2", group);
        });
        set_pr("admin", pull("admin", 3, "open", "feat: show the rule"));
        const wanted = wanted_tickets(session(), CONFIG);
        expect(wanted.map((ticket) => [ticket.kind, ticket.unit, ticket.title])).toEqual([
            ["parent", "g1", "Price rule"],
            ["pr", "g1", "feat: the rule"],
            ["pr", "g1", "feat: show the rule"],
        ]);
        expect(wanted[0]?.description.split("\n")[0]).toBe("No card without a price");
        expect(wanted[1]?.description.split("\n")[0]).toBe("No card without a price");
    });

    it("makes no ticket after the fact for a pull request that already ended", () => {
        set_pr("backend", pull("backend", 7, "merged", "feat: the rule"));
        expect(wanted_tickets(session(), CONFIG)).toEqual([]);
        set_pr("backend", pull("backend", 7, "closed", "feat: the rule"));
        expect(wanted_tickets(session(), CONFIG)).toEqual([]);
    });
});

describe("the sync with Linear", () => {
    it("makes one ticket, links the pull request, and then sends nothing", async () => {
        set_pr("backend", pull("backend", 7, "draft", "feat: the rule"));
        expect(await sync()).toBe(1);
        expect(linear.board()).toEqual(["GKA-1 In Progress [l-backend] feat: the rule"]);
        expect(linear.links).toEqual([["GKA-1", url_of("backend", 7)]]);
        expect(linear.issues.get("i1")?.input.assignee_id).toBe("user-1");
        const ticket = session().linear?.prs[url_of("backend", 7)];
        expect(ticket).toMatchObject({ identifier: "GKA-1", state: "In Progress", parent: null });
        // Nothing moved: the next round asks Linear nothing at all.
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
        expect(linear_work(session(), CONFIG)).toEqual([]);
    });

    it("keeps the ticket in progress from draft to open, and marks it done at the merge",
        async () => {
            set_pr("backend", pull("backend", 7, "draft", "feat: the rule"));
            await sync();
            // Ready for review is still work in progress: the title follows, no state is sent.
            set_pr("backend", pull("backend", 7, "open", "feat: the rule, with tests"));
            expect(await sync()).toBe(1);
            expect(linear.board()).toEqual([
                "GKA-1 In Progress [l-backend] feat: the rule, with tests",
            ]);
            expect(linear.moves()).toEqual([]);
            // The project names no production branch: merged is done.
            set_pr("backend", pull("backend", 7, "merged", "feat: the rule, with tests"));
            await sync();
            expect(linear.moves()).toEqual(["GKA-1 Done"]);
            expect(session().linear?.prs[url_of("backend", 7)]?.state).toBe("Done");
        });

    it("leaves a ticket that a person ended where it is, whatever the pull request does",
        async () => {
            set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
            await sync();
            linear.named("GKA-1").state = { name: "Done", type: "completed" };
            // The pull request is dropped: the daemon wants Canceled, and the person's Done
            // stays.
            set_pr("backend", pull("backend", 7, "closed", "feat: the rule"));
            expect(await sync()).toBe(1);
            expect(linear.moves()).toEqual([]);
            expect(linear.named("GKA-1").state.name).toBe("Done");
            expect(session().linear?.prs[url_of("backend", 7)]?.state).toBe("Done");
        });

    it("puts the tickets of two repos under a parent, with a label it makes when missing",
        async () => {
            set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
            set_pr("admin", pull("admin", 3, "draft", "feat: show the rule"));
            expect(await sync()).toBe(3);
            expect(linear.board()).toEqual([
                "GKA-1 In Progress Client-ready rule",
                "GKA-2 In Progress ^GKA-1 [l-backend] feat: the rule",
                "GKA-3 In Progress ^GKA-1 [l-frontend] feat: show the rule",
            ]);
            // `Frontend` was not a label of the team.
            expect(linear.calls.filter((call) => call === "create_label")).toHaveLength(1);
            expect(session().linear?.parents["c1"]?.identifier).toBe("GKA-1");
            // Both merge: the parent, then the children, are done.
            set_pr("backend", pull("backend", 7, "merged", "feat: the rule"));
            set_pr("admin", pull("admin", 3, "merged", "feat: show the rule"));
            await sync();
            expect(linear.moves()).toEqual(["GKA-1 Done", "GKA-2 Done", "GKA-3 Done"]);
            linear.calls = [];
            expect(await sync()).toBe(0);
            expect(linear.calls).toEqual([]);
        });

    it("gives a single ticket a parent when its change gets a second pull request", async () => {
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        await sync();
        expect(linear.board()).toHaveLength(1);
        set_pr("admin", pull("admin", 3, "open", "feat: show the rule"));
        await sync();
        expect(linear.board()).toEqual([
            "GKA-1 In Progress ^GKA-2 [l-backend] feat: the rule",
            "GKA-2 In Progress Client-ready rule",
            "GKA-3 In Progress ^GKA-2 [l-frontend] feat: show the rule",
        ]);
    });

    it("closes the ticket of a dropped pull request, never one it has no ticket for", async () => {
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        await sync();
        set_pr("backend", pull("backend", 7, "closed", "feat: the rule"));
        expect(await sync()).toBe(1);
        expect(linear.named("GKA-1").state.name).toBe("Canceled");
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
        // The pull request is opened again: the daemon closed the ticket, so it may open it.
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        await sync();
        expect(linear.moves()).toEqual(["GKA-1 Canceled", "GKA-1 In Progress"]);
    });

    it("closes a held group's open tickets and its parent, and opens them on resume", async () => {
        const group = { name: "Price rule", purpose: "No card without a price" };
        const hold = { by: "operator", reason: "other work first", at: "2026-11-24T12:00:00Z" };
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        set_pr("admin", pull("admin", 3, "draft", "feat: show the rule"));
        edit((current) => assign_group(current, "c1", group));
        await sync();
        set_pr("admin", pull("admin", 3, "merged", "feat: show the rule"));
        await sync();
        const states = () => linear.board().map((line) => line.split(" ^")[0]?.split(" [")[0]);
        expect(states()).toEqual([
            "GKA-1 In Progress Price rule", "GKA-2 In Progress", "GKA-3 Done",
        ]);
        edit((current) => hold_group(current, "g1", hold));
        await sync();
        // The merged ticket stays merged; the open one and the parent are closed.
        expect(states()).toEqual([
            "GKA-1 Canceled Price rule", "GKA-2 Canceled", "GKA-3 Done",
        ]);
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
        edit((current) => hold_group(current, "g1", null));
        await sync();
        expect(states()).toEqual([
            "GKA-1 In Progress Price rule", "GKA-2 In Progress", "GKA-3 Done",
        ]);
    });

    it("never closes an adopted ticket for a hold or a dropped pull request", async () => {
        const made = await linear.create_issue({
            team_id: "team-1", title: "[Bug] Cards show without a price", description: "by Ana",
            state_id: "s-todo", assignee_id: "user-2", label_ids: [], parent_id: null,
        });
        linear.linked.set(url_of("backend", 7), made.id);
        set_pr("backend", pull("backend", 7, "open", "fix: no card without a price"));
        await sync();
        set_pr("backend", pull("backend", 7, "closed", "fix: no card without a price"));
        linear.calls = [];
        await sync();
        // Another pull request, or another person, may still carry that ticket.
        expect(linear.calls).not.toContain("update_issue");
        expect(linear.named("GKA-1").state.name).toBe("In Progress");
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
    });

    it("adopts the ticket Linear already links, and leaves its words alone", async () => {
        const made = await linear.create_issue({
            team_id: "team-1", title: "[Bug] Cards show without a price", description: "by Ana",
            state_id: "s-todo", assignee_id: "user-2", label_ids: [], parent_id: null,
        });
        linear.linked.set(url_of("backend", 7), made.id);
        set_pr("backend", pull("backend", 7, "open", "fix: no card without a price"));
        linear.calls = [];
        expect(await sync()).toBe(1);
        expect(linear.calls).not.toContain("create_issue");
        expect(linear.board()).toEqual(["GKA-1 In Progress [Bug] Cards show without a price"]);
        expect(session().linear?.prs[url_of("backend", 7)]).toMatchObject({
            identifier: "GKA-1", adopted: true, title: "[Bug] Cards show without a price",
        });
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
    });

    it("does not make a ticket twice when the attach fails after the create", async () => {
        set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
        linear.link_failures = 2;
        await expect(sync()).rejects.toThrow("rate limited");
        // The ticket is made and recorded, and the pull request is not attached yet.
        expect(linear.board()).toHaveLength(1);
        expect(linear.links).toEqual([]);
        expect(session().linear?.prs[url_of("backend", 7)]?.unlinked).toBe(true);
        // The next round attaches it and makes nothing.
        await sync();
        expect(linear.board()).toHaveLength(1);
        expect(linear.links).toEqual([["GKA-1", url_of("backend", 7)]]);
        expect(session().linear?.prs[url_of("backend", 7)]?.unlinked).toBeUndefined();
        linear.calls = [];
        expect(await sync()).toBe(0);
        expect(linear.calls).toEqual([]);
    });
});

describe("the configuration and the client", () => {
    it("is off without a team, and fills the default state names", () => {
        expect(linear_config(undefined)).toBeUndefined();
        expect(linear_config({ labels: {} })).toBeUndefined();
        const labels = { backend: "Backend", web: 3 };
        const block = { team: "GKA", labels, states: { merged: "Done" } };
        expect(linear_config(block)).toEqual({
            team: "GKA",
            labels: { backend: "Backend" },
            // `merged` is a key of a spec written before 2026-12-01: it names `staged`.
            states: {
                working: "In Progress", staged: "Done", done: "Done", closed: "Canceled",
                hold: "Canceled",
            },
        });
    });

    it("sends the key as the authorization header and maps an issue", async () => {
        const requests: { url: string; headers: Record<string, string>; body: string }[] = [];
        const node = {
            id: "i9", identifier: "GKA-9", url: "https://linear.app/x/GKA-9", title: "T",
            state: { name: "In Review", type: "started" }, parent: { identifier: "GKA-1" },
        };
        const client = linear_client("lin_test_key", (url, init) => {
            requests.push({ url, headers: init.headers, body: init.body });
            const data = init.body.includes("issueCreate")
                ? { issueCreate: { success: true, issue: node } }
                : { attachmentsForURL: { nodes: [] } };
            return Promise.resolve({
                ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ data })),
            });
        });
        expect(await client.issue_for_url(url_of("backend", 7))).toBeNull();
        const made = await client.create_issue({
            team_id: "team-1", title: "T", description: "D", state_id: "s-review",
            assignee_id: "user-1", label_ids: ["l-backend"], parent_id: "i1",
        });
        expect(made).toMatchObject({ identifier: "GKA-9", parent: "GKA-1" });
        expect(requests.map((request) => request.url)).toEqual([LINEAR_URL, LINEAR_URL]);
        expect(requests[1]?.headers["authorization"]).toBe("lin_test_key");
        const sent = JSON.parse(requests[1]?.body ?? "{}") as { variables: { input: object } };
        expect(sent.variables.input).toEqual({
            teamId: "team-1", title: "T", description: "D", stateId: "s-review",
            assigneeId: "user-1", labelIds: ["l-backend"], parentId: "i1",
        });
        // Linear's own message is the error; a deleted issue reads as none.
        const failing = linear_client("k", () => Promise.resolve({
            ok: false, status: 400,
            text: () => Promise.resolve('{"errors":[{"message":"Entity not found: Issue"}]}'),
        }));
        expect(await failing.issue("gone")).toBeNull();
        await expect(failing.team("GKA")).rejects.toThrow("Linear: Entity not found: Issue");
    });
});

const WRITE = ["create_issue", "update_issue", "link_pr", "create_label"];

describe("tickets linked to the session", () => {
    function linked_ids(): string[] {
        return (session().linear?.linked ?? []).map((ticket) => ticket.identifier);
    }

    it("finds the project's ids in the title, the brief, a branch and a pull request title", () => {
        edit((current) => {
            current.title = "fix(weighting): admin UX (GKA-2688)";
            current.branch = "feat/gka-12-weights";
            current.repos["backend"] = {
                path: "~/backend", changed: true,
                pr: pull("backend", 7, "open", "Also WEB-3, see https://linear.app/knit/issue/GKA-7"),
            };
        });
        const path = session().path;
        mkdirSync(join(path, "agents", "lead"), { recursive: true });
        writeFileSync(
            join(path, "agents", "lead", "BRIEF.md"),
            "Look at GKA-4 in the first message, and ignore ENG-1.\n",
        );
        const opening = "Look at GKA-4 in the first message, and ignore ENG-1.\n";
        expect(ticket_mentions(session(), "GKA", opening).map((item) => item.found_in))
            .toEqual([
                "title", "first message", "branch feat/gka-12-weights", "PR #7 title",
            ]);
        expect(ticket_mentions(session(), "WEB", "")).toEqual([
            { identifier: "WEB-3", found_in: "PR #7 title" },
        ]);
    });

    it("stores a found ticket once, and does not ask again for a missing id", async () => {
        linear.seed("GKA-2688", "Weighting schemes");
        edit((current) => {
            current.title = "fix(weighting): admin UX (GKA-2688)";
            current.branch = "feat/missing-gka-404";
        });
        await sync_linked({ store, api: linear, log: () => undefined }, dir, "GKA");
        expect(linked_ids()).toEqual(["GKA-2688"]);
        expect(session().linear?.linked?.[0]).toMatchObject({
            linked_by: "found", found_in: "title", assignee: "Sam", state: "In Progress",
        });
        expect(session().linear?.skipped).toEqual([{ identifier: "GKA-404", why: "missing" }]);
        linear.calls = [];
        await sync_linked({ store, api: linear, log: () => undefined }, dir, "GKA");
        // The missing id is not asked again. The stored ticket is only read.
        expect(linear.calls.filter((call) => call === "issue").length).toBe(1);
        expect(linear.calls.filter((call) => WRITE.includes(call))).toEqual([]);
    });

    it("links by id, refuses a ticket the session already has, and unlinks only a linked one",
        async () => {
            linear.seed("GKA-2688", "Weighting schemes");
            const deps = { store, api: linear, log: () => undefined };
            const linked = await link_ticket(deps, dir, "gka-2688");
            expect("ticket" in linked && linked.ticket.identifier).toBe("GKA-2688");
            expect(linear.calls.filter((call) => WRITE.includes(call))).toEqual([]);
            const again = await link_ticket(deps, dir, "GKA-2688");
            expect(again).toEqual({ error: "GKA-2688 is already a ticket of this session." });
            const junk = await link_ticket(deps, dir, "not a ticket");
            expect("error" in junk && junk.error.startsWith("Give a ticket")).toBe(true);
            set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
            await sync();
            const pr = session().linear?.prs[url_of("backend", 7)]?.identifier ?? "";
            expect(await link_ticket(deps, dir, pr)).toEqual({
                error: `${pr} is already a ticket of this session.`,
            });
            expect(unlink_ticket(store, dir, pr)).toBe(
                `${pr} follows a pull request. It is not removed here.`,
            );
            expect(unlink_ticket(store, dir, "GKA-2688")).toBeNull();
            expect(linked_ids()).toEqual([]);
            // An operator link is not remembered as unlinked: the finder may store it later.
            expect(session().linear?.skipped ?? []).toEqual([]);
        },
    );

    it("does not find again a ticket the operator unlinked", async () => {
        linear.seed("GKA-2688", "Weighting schemes");
        edit((current) => {
            current.title = "fix(weighting) (GKA-2688)";
        });
        await sync_linked({ store, api: linear, log: () => undefined }, dir, "GKA");
        expect(unlink_ticket(store, dir, "GKA-2688")).toBeNull();
        linear.calls = [];
        await sync_linked({ store, api: linear, log: () => undefined }, dir, "GKA");
        expect(linear.calls).toEqual([]);
        expect(linked_ids()).toEqual([]);
        expect(session().linear?.skipped).toEqual([{ identifier: "GKA-2688", why: "unlinked" }]);
    });

    it("never writes a linked ticket, including when pull requests merge, close or hold",
        async () => {
            const linked = linear.seed("GKA-50", "Already filed");
            edit((current) => {
                current.linear = {
                    prs: {}, parents: {},
                    linked: [{
                        id: linked.id, identifier: linked.identifier, url: linked.url,
                        title: linked.title, state: linked.state.name,
                        state_type: linked.state.type, assignee: "Sam",
                        linked_by: "operator", at: "2026-12-01T00:00:00Z",
                    }],
                };
            });
            await round();
            expect(linear.writes).toEqual([]);
            set_pr("backend", pull("backend", 7, "open", "feat: the rule"));
            set_pr("admin", pull("admin", 3, "open", "feat: show it"));
            edit((current) => assign_group(current, "c1", { name: "Rule", purpose: "One rule" }));
            await round();
            const hold = { by: "operator", reason: "later", at: "2026-12-01T01:00:00Z" };
            edit((current) => hold_group(current, "g1", hold));
            await round();
            edit((current) => hold_group(current, "g1", null));
            set_pr("backend", pull("backend", 7, "merged", "feat: the rule"));
            set_pr("admin", pull("admin", 3, "closed", "feat: show it"));
            await round();
            expect(linear.writes.every((write) => write.id !== linked.id)).toBe(true);
            expect(linear.writes.length).toBeGreaterThan(0);
            expect(session().linear?.linked?.[0]?.identifier).toBe("GKA-50");
            // A rename in Linear is read back. Nothing is sent.
            linear.named("GKA-50").title = "Renamed in Linear";
            linear.named("GKA-50").state = { name: "Done", type: "completed" };
            linear.writes = [];
            linear.calls = [];
            await round();
            expect(linear.writes).toEqual([]);
            expect(linear.calls.filter((call) => WRITE.includes(call))).toEqual([]);
            expect(session().linear?.linked?.[0]).toMatchObject({
                title: "Renamed in Linear", state: "Done", state_type: "completed",
            });
        },
    );

    it("refreshes a slice each round, so fifty tickets are not fifty calls", async () => {
        const linked = [];
        for (let number = 1; number <= LINEAR_READS_PER_ROUND_MAX + 5; number += 1) {
            const issue = linear.seed(`GKA-${number}`, `Ticket ${number}`);
            linked.push({
                id: issue.id, identifier: issue.identifier, url: issue.url, title: issue.title,
                state: issue.state.name, state_type: issue.state.type, assignee: null,
                linked_by: "operator" as const, at: "2026-12-01T00:00:00Z",
            });
        }
        edit((current) => {
            current.linear = { prs: {}, parents: {}, linked };
        });
        await sync_linked({ store, api: linear, log: () => undefined }, dir, null);
        expect(linear.reads).toHaveLength(LINEAR_READS_PER_ROUND_MAX);
        expect(session().linear?.refresh_from).toBe(LINEAR_READS_PER_ROUND_MAX);
        const first = [...linear.reads];
        linear.reads = [];
        linear.calls = [];
        await sync_linked({ store, api: linear, log: () => undefined }, dir, null);
        // The five not read in the first round are read now, and the round still stops at 20.
        const fresh = linear.reads.filter((id) => !first.includes(id));
        expect(fresh).toHaveLength(5);
        expect(linear.reads).toHaveLength(LINEAR_READS_PER_ROUND_MAX);
        expect(linear.calls.filter((call) => WRITE.includes(call))).toEqual([]);
    });
});
