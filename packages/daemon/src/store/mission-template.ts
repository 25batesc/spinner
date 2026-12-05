// The MISSION.md a new session starts with. It follows the template in
// docs/SESSION_PROTOCOL.md, section "MISSION.md", with the operator-owned sections empty.

export interface MissionTemplateInput {
    id: string;
    title: string;
    /** Local time `HH:MM` for the first Log line. */
    time: string;
    /** PR URLs the session was adopted from, when `spinner adopt` created it. */
    adopted?: string[];
    /** True for a session started from a paste (s014): the lead agent writes the mission. */
    lead?: boolean;
}

export function render_mission(input: MissionTemplateInput): string {
    const adopted = input.adopted ?? [];
    const goal = goal_lines(input, adopted);
    const first_log =
        input.lead === true
            ? "session started from a paste; the lead agent owns the mission"
            : adopted.length === 0
              ? "session created"
              : `session adopted from ${adopted.length} PR${adopted.length === 1 ? "" : "s"}`;
    return [
        `# ${input.id} · ${input.title}`,
        "",
        "## Goal",
        ...goal,
        "",
        "## Done when",
        "- [ ] ",
        "",
        "## Plan",
        "- [ ] 1. ",
        "",
        "## Roster",
        "| Agent | Owns | Doing | Blocked? | Updated |",
        "|-------|------|-------|----------|---------|",
        "",
        "## Contracts & decisions",
        "",
        "## Log",
        `- ${input.time} operator: ${first_log}`,
        "",
    ].join("\n");
}

function goal_lines(input: MissionTemplateInput, adopted: string[]): string[] {
    if (input.lead === true) {
        return [
            "(The lead agent writes this from the conversation.)",
            ...adopted.map((url) => `- ${url}`),
        ];
    }
    if (adopted.length === 0) {
        return ["(One paragraph. Operator-owned.)"];
    }
    return [
        "Adopted by `spinner adopt`: drive these PRs home.",
        ...adopted.map((url) => `- ${url}`),
    ];
}

/** A context file above a repo of the session (`agents/inherited-context.ts`). */
export interface InheritedContext {
    /** Absolute path of the file. */
    path: string;
    /** The file's text, or null when the file is over the bound and was not copied. */
    text: string | null;
}

export interface AgentsFileInput {
    id: string;
    dir: string;
    /** Service name to hostname, once the session has a stack. */
    hosts?: Record<string, string>;
    /** Absolute path of the session directory, so an agent in a worktree can find the mission. */
    path?: string;
    /** The context files that pi loads for a repo of the session but not for its worktree. */
    inherited?: readonly InheritedContext[];
}

/**
 * The session-level AGENTS.md (docs/SESSION_PROTOCOL.md, "Context chain"): the session id,
 * the hostnames, and where the mission and the brief are. Harnesses that read context files
 * from parent directories pick it up from any worktree under the session, which is how the
 * mission reaches an agent without a plugin. The daemon rewrites it when an agent starts, so
 * the hostnames are current. The same rewrite copies the context files above the session's
 * repos, which a worktree under the session directory is no longer below.
 */
export function render_agents_file(input: AgentsFileInput): string {
    const mission = input.path === undefined ? "MISSION.md" : `${input.path}/MISSION.md`;
    const briefs = input.path === undefined ? "agents" : `${input.path}/agents`;
    const hosts = Object.entries(input.hosts ?? {});
    const stack =
        hosts.length === 0
            ? ["This session has no stack yet."]
            : ["## Stack", "", ...hosts.map(([name, host]) => `- ${name}: http://${host}`)];
    return [
        `# Spinner session ${input.id}`,
        "",
        `This directory is a Spinner session (\`${input.dir}\`). The mission is \`${mission}\`.`,
        "",
        `1. The mission is the file at \`${mission}\`. Read it with the ordinary \`read\` tool`,
        "   when you need it, and only the part you need (`offset` and `limit`, or grep a",
        "   heading). The Log of a long session is hundreds of KB. Spinner tells you what",
        "   changed, so do not re-read the whole file each turn.",
        `2. Read your brief at \`${briefs}/<your-name>/BRIEF.md\` once.`,
        "3. Follow the editing rules in the brief for `MISSION.md`.",
        "",
        ...stack,
        "",
        ...(input.inherited ?? []).flatMap(inherited_lines),
    ].join("\n");
}

/** One section of the session file for one context file above a repo of the session. */
function inherited_lines(file: InheritedContext): string[] {
    const heading = [`## Instructions from \`${file.path}\``, ""];
    if (file.text === null) {
        return [
            ...heading,
            "This file applies to a repo of this session. It is too large for Spinner to copy.",
            "Read it before you change that repo.",
            "",
        ];
    }
    return [
        ...heading,
        "This file applies to a repo of this session. pi does not load it for a worktree, so",
        "Spinner copies it here each time an agent starts. Follow it as you follow this file.",
        "",
        file.text.trimEnd(),
        "",
    ];
}
