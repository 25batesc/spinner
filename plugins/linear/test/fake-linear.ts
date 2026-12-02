// An in-memory Linear for the plugin's tests: the issues, the links, and a record of every
// call. No test of this plugin calls Linear itself.
import type {
    LinearApi, LinearIssue, LinearIssueChange, LinearIssueInput, LinearTeam,
} from "../daemon/sync.js";

/** The workflow states of the fake team: Linear's defaults and the operator's two. */
export const STATES = [
    { id: "s-todo", name: "To Do", type: "unstarted" },
    { id: "s-progress", name: "In Progress", type: "started" },
    { id: "s-review", name: "In Review", type: "started" },
    { id: "s-dev", name: "In Dev Env", type: "started" },
    { id: "s-done", name: "Done", type: "completed" },
    { id: "s-canceled", name: "Canceled", type: "canceled" },
];

/** An in-memory Linear: the issues, the links, and a count of every call by name. */
export class FakeLinear implements LinearApi {
    issues = new Map<string, LinearIssue & { input: LinearIssueInput }>();
    links: [string, string][] = [];
    calls: string[] = [];
    /** Write calls, with the issue id they named. A linked ticket must never appear. */
    writes: { method: string; id: string }[] = [];
    /** Every `update_issue` call as it was sent, with the identifier of its issue. */
    updates: { identifier: string; change: LinearIssueChange }[] = [];
    labels = [{ id: "l-backend", name: "Backend" }];
    /** Tickets Linear links to a pull request on its own, by URL. */
    linked = new Map<string, string>();
    /** The next attach calls that fail, as a rate limit would. */
    link_failures = 0;

    private issue_named(identifier: string | null): LinearIssue | undefined {
        return [...this.issues.values()].find((issue) => issue.identifier === identifier);
    }

    team(): Promise<LinearTeam> {
        this.calls.push("team");
        return Promise.resolve({
            id: "team-1", viewer_id: "user-1", states: STATES, labels: this.labels,
        });
    }

    issue_for_url(url: string): Promise<LinearIssue | null> {
        this.calls.push("issue_for_url");
        return Promise.resolve(this.issues.get(this.linked.get(url) ?? "") ?? null);
    }

    reads: string[] = [];

    issue(id: string): Promise<LinearIssue | null> {
        this.calls.push("issue");
        this.reads.push(id);
        const by_id = this.issues.get(id);
        if (by_id !== undefined) {
            return Promise.resolve(by_id);
        }
        return Promise.resolve(this.issue_named(id) ?? null);
    }

    create_issue(input: LinearIssueInput): Promise<LinearIssue> {
        this.calls.push("create_issue");
        const number = this.issues.size + 1;
        const state = STATES.find((entry) => entry.id === input.state_id);
        const issue = {
            id: `i${number}`,
            identifier: `ENG-${number}`,
            url: `https://linear.app/acme/issue/ENG-${number}`,
            title: input.title,
            state: { name: state?.name ?? "?", type: state?.type ?? "?" },
            parent: this.issues.get(input.parent_id ?? "")?.identifier ?? null,
            input,
        };
        this.issues.set(issue.id, issue);
        this.writes.push({ method: "create_issue", id: issue.id });
        return Promise.resolve(issue);
    }

    /** An issue somebody else made, so a link or a find can read it. */
    seed(identifier: string, title: string, state = "In Progress", type = "started"): LinearIssue {
        const number = this.issues.size + 1;
        const issue = {
            id: `i${number}`,
            identifier,
            url: `https://linear.app/acme/issue/${identifier}`,
            title,
            state: { name: state, type },
            parent: null,
            assignee: "Sam",
            input: {
                team_id: "team-1", title, description: "", state_id: "s-progress",
                assignee_id: "user-1", label_ids: [], parent_id: null,
            },
        };
        this.issues.set(issue.id, issue);
        return issue;
    }

    update_issue(id: string, change: LinearIssueChange): Promise<void> {
        this.calls.push("update_issue");
        this.writes.push({ method: "update_issue", id });
        const issue = this.issues.get(id);
        if (issue === undefined) {
            return Promise.reject(new Error("Entity not found: Issue"));
        }
        this.updates.push({ identifier: issue.identifier, change });
        const state = STATES.find((entry) => entry.id === change.state_id);
        if (state !== undefined) {
            issue.state = { name: state.name, type: state.type };
        }
        issue.title = change.title ?? issue.title;
        issue.parent = this.issues.get(change.parent_id ?? "")?.identifier ?? issue.parent;
        return Promise.resolve();
    }

    link_pr(issue_id: string, url: string): Promise<void> {
        this.calls.push("link_pr");
        this.writes.push({ method: "link_pr", id: issue_id });
        if (this.link_failures > 0) {
            this.link_failures -= 1;
            return Promise.reject(new Error("Linear: rate limited"));
        }
        this.links.push([this.issues.get(issue_id)?.identifier ?? "?", url]);
        return Promise.resolve();
    }

    create_label(_team: string, name: string): Promise<string> {
        this.calls.push("create_label");
        this.writes.push({ method: "create_label", id: "" });
        return Promise.resolve(`l-${name.toLowerCase()}`);
    }

    /** `ENG-1 In Review ^ENG-3 [Backend]`, by identifier. */
    board(): string[] {
        return [...this.issues.values()].map((issue) => {
            const parent = issue.parent === null ? "" : ` ^${issue.parent}`;
            const labels = issue.input.label_ids.length === 0
                ? ""
                : ` [${issue.input.label_ids.join(",")}]`;
            return `${issue.identifier} ${issue.state.name}${parent}${labels} ${issue.title}`;
        });
    }

    named(identifier: string): LinearIssue {
        const issue = this.issue_named(identifier);
        if (issue === undefined) {
            throw new Error(`no ${identifier}`);
        }
        return issue;
    }

    /**
     * `ENG-1 Done`: the state each `update_issue` call sent, in order. A call that sent no
     * state is left out.
     */
    moves(): string[] {
        const sent: string[] = [];
        for (const { identifier, change } of this.updates) {
            const state = STATES.find((entry) => entry.id === change.state_id);
            if (state !== undefined) {
                sent.push(`${identifier} ${state.name}`);
            }
        }
        return sent;
    }
}
