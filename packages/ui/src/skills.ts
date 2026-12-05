// The Skills page's words and lists, as pure functions: rows, states, costs and filters.
// `SkillsPage.tsx` and `SkillsBrowse.tsx` draw what these return; no React, no DOM.
import type {
    InstalledSkill, SkillConflict, SkillDiff, SkillFile, SkillGroup, SkillOrigin, SkillSource,
    SkillsResponse, SkillState, SourceSkillStatus,
} from "@spinner/protocol";

/** Characters of a description a row shows. The whole text is on the skill's own page. */
export const SUMMARY_CHARS_MAX = 160;

export type StateFilter = "all" | SkillState;

export interface SkillFilter {
    query: string;
    state: StateFilter;
    /** A group's id, or "all". */
    group: string;
}

export const NO_FILTER: SkillFilter = { query: "", state: "all", group: "all" };

/** The first line of a description, cut at a word when it is long. */
export function firstLine(description: string): string {
    const line = description.trim().split("\n")[0]?.trim() ?? "";
    if (line.length <= SUMMARY_CHARS_MAX) {
        return line;
    }
    const cut = line.slice(0, SUMMARY_CHARS_MAX);
    const space = cut.lastIndexOf(" ");
    return `${cut.slice(0, space > 0 ? space : SUMMARY_CHARS_MAX)}…`;
}

/** A row's state words: the state, and that its source has a newer version. */
export function rowStateWords(skill: InstalledSkill): string {
    const words = stateWords(skill.state);
    return skill.update === null ? words : `${words} · newer`;
}

/** The plain words beside a state's mark. */
export function stateWords(state: SkillState): string {
    switch (state) {
        case "on":
            return "on";
        case "off":
            return "off";
        case "shadowed":
            return "shadowed";
        case "not_loaded":
            return "not loaded";
    }
}

/** `1,204 characters`, `1 character`. */
export function characters(count: number): string {
    return `${count.toLocaleString("en-US")} ${count === 1 ? "character" : "characters"}`;
}

/** What a row says of its cost: a skill that is not in the prompt says why it costs nothing. */
export function costWords(skill: InstalledSkill): string {
    if (skill.state === "not_loaded") {
        return "";
    }
    if (skill.disable_model_invocation) {
        return "by command only";
    }
    return skill.cost.toLocaleString("en-US");
}

export interface SkillTotals {
    /** Skills pi loads. */
    on: number;
    all: number;
    /** Characters the skills that are on add to pi's system prompt. */
    cost: number;
}

/**
 * The counts of a list. `frame` is the text pi writes around its list of skills
 * (`SkillsResponse.cost_frame`): it counts once while a skill is in the prompt. A group's
 * own line passes 0, since the frame belongs to no group.
 */
export function skillTotals(skills: readonly InstalledSkill[], frame = 0): SkillTotals {
    const on = skills.filter((skill) => skill.state === "on");
    const shown = on.some((skill) => !skill.disable_model_invocation);
    return {
        on: on.length,
        all: skills.length,
        cost: on.reduce((sum, skill) => sum + skill.cost, shown ? frame : 0),
    };
}

/** One short line under the head: what a skill's number counts. */
export function costSentence(frame: number): string {
    return "A number is the characters pi adds to its system prompt for that skill: the name, "
        + "the description, the file's path and the markup. The text around the list "
        + `(${frame.toLocaleString("en-US")}) counts once in the total.`;
}

/** The page's head line: the count that is on and what it costs in every prompt. */
export function headLine(totals: SkillTotals): string {
    if (totals.all === 0) {
        return "No skills yet";
    }
    return `${totals.on} of ${totals.all} on · ${characters(totals.cost)} in every prompt`;
}

export function matchesFilter(skill: InstalledSkill, filter: SkillFilter): boolean {
    const query = filter.query.trim().toLowerCase();
    const text = `${skill.name}\n${skill.description}`.toLowerCase();
    return (query === "" || text.includes(query))
        && (filter.state === "all" || skill.state === filter.state)
        && (filter.group === "all" || skill.group === filter.group);
}

export interface GroupRows {
    group: SkillGroup;
    skills: InstalledSkill[];
    /** Of the group's own skills, before the filter. */
    totals: SkillTotals;
}

/**
 * The groups in pi's order, each with its skills that pass the filter, sorted by name. A
 * group with no skill left is dropped while a filter is set, and kept without one, so an
 * empty location still shows where a skill would go.
 */
export function groupRows(response: SkillsResponse, filter: SkillFilter): GroupRows[] {
    const filtered = filter.query.trim() !== "" || filter.state !== "all";
    const rows: GroupRows[] = [];
    for (const group of response.groups) {
        if (filter.group !== "all" && filter.group !== group.id) {
            continue;
        }
        const own = response.skills.filter((skill) => skill.group === group.id);
        const skills = own.filter((skill) => matchesFilter(skill, filter))
            .sort((a, b) => a.name.localeCompare(b.name));
        if (skills.length === 0 && filtered) {
            continue;
        }
        rows.push({ group, skills, totals: skillTotals(own) });
    }
    return rows;
}

/** `3 on · 412 characters`, or what an empty group says. */
export function groupLine(totals: SkillTotals): string {
    if (totals.all === 0) {
        return "no skills";
    }
    return `${totals.on} of ${totals.all} on · ${characters(totals.cost)}`;
}

/** A group's name in the source filter and over its rows. */
export function groupName(group: SkillGroup): string {
    switch (group.kind) {
        case "user":
            return "Your skills";
        case "agents":
            return "~/.agents/skills";
        case "listed":
            return `Listed in pi's settings: ${group.label}`;
        case "package":
            return `Package ${group.label}`;
    }
}

/** `2.1 KB`: a file's size in the units a person reads. */
export function fileSize(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What the file list says of a file beside its path. */
export function fileKindWords(file: SkillFile): string {
    switch (file.kind) {
        case "script":
            return "script";
        case "link":
            return `link to ${file.target ?? "?"}`;
        case "link_outside":
            return `link that leaves the skill: ${file.target ?? "?"}`;
        case "file":
            return "";
    }
}

/** `6 files, 2 scripts, 14.2 KB`. */
export function filesLine(files: readonly SkillFile[], bytes: number): string {
    const scripts = files.filter((file) => file.kind === "script").length;
    const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
    const marked = scripts === 0 ? "" : `, ${scripts} ${scripts === 1 ? "script" : "scripts"}`;
    return `${count}${marked}, ${fileSize(bytes)}`;
}

/** Where an added skill came from, and what the source has now. */
export function originLine(origin: SkillOrigin, differs: boolean | null): string {
    const place = origin.path === "" ? "its root" : origin.path;
    const from = `From ${sourceLabel(origin.source)}, ${place}, `
        + `commit ${origin.commit.slice(0, 7)}, added ${origin.added.slice(0, 10)}.`;
    if (differs === null) {
        return from;
    }
    return differs
        ? `${from} The source's copy is different now.`
        : `${from} The source's copy is the same.`;
}

/** `owner/repo` for a GitHub URL, else the URL. */
export function sourceLabel(url: string): string {
    return /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? url;
}

export function statusWords(status: SourceSkillStatus): string {
    switch (status) {
        case "new":
            return "new";
        case "installed":
            return "installed";
        case "different":
            return "installed, different";
    }
}

/** What a source's row says of its cache. */
export function cacheLine(source: SkillSource): string {
    const { cache } = source;
    if (cache === null) {
        return "Not read yet";
    }
    const skills = `${cache.skills} ${cache.skills === 1 ? "skill" : "skills"}`;
    return `${skills} · commit ${cache.commit.slice(0, 7)} · read ${cache.fetched.slice(0, 10)}`;
}

export interface RemoveWords {
    title: string;
    /** What leaves and where it goes, as sentences. */
    body: string[];
    button: string;
}

/** The confirm of a remove names exactly what leaves; null for a skill that cannot leave alone. */
export function removeWords(skill: InstalledSkill, removedDir: string): RemoveWords | null {
    if (skill.removal === "none") {
        return null;
    }
    if (skill.removal === "link") {
        return {
            title: `Remove the link ${skill.name}?`,
            body: [
                `${skill.path} is a link to ${skill.link_target ?? "another directory"}.`,
                `Only the link moves to ${removedDir}. The directory it points to stays.`,
            ],
            button: "Remove the link",
        };
    }
    return {
        title: `Remove ${skill.name}?`,
        body: [
            `${skill.path} moves to ${removedDir}.`,
            "Nothing is deleted: move it back to have the skill again.",
        ],
        button: "Remove",
    };
}

/** What the skill's page says of its place in the prompt: the number, by part. */
export function promptWords(skill: InstalledSkill): string {
    if (skill.disable_model_invocation) {
        return "Nothing: disable-model-invocation is set, so pi leaves it out of the prompt "
            + "and only /skill:name runs it.";
    }
    const { name, description, path, markup } = skill.cost_parts;
    return `${characters(skill.cost)}: name ${name}, description ${description}, `
        + `path ${path}, markup ${markup}`;
}

/**
 * What the number is in a Spinner agent. The page shows pi's number in a terminal; an agent
 * reads the same skill through its own copy of pi's config directory, so only the path's
 * length changes. Null for a skill that costs nothing.
 */
export function agentCostWords(
    skill: InstalledSkill, agent: SkillsResponse["agent_config"],
): string | null {
    if (skill.disable_model_invocation) {
        return null;
    }
    if (!skill.cost_differs_in_agent) {
        return "The same in a Spinner agent.";
    }
    const by = agent.extra >= 0 ? `${agent.extra} more` : `${-agent.extra} fewer`;
    return `In a Spinner agent the path starts at the agent's copy of pi's config directory `
        + `(${agent.pattern}): ${by} characters, plus the lengths of the two names.`;
}

/** `2 scripts, 1 opened`: how many scripts the skill has and how many he opened here. */
export function scriptsLine(files: readonly SkillFile[], opened: ReadonlySet<string>): string {
    const scripts = files.filter((file) => file.kind === "script");
    if (scripts.length === 0) {
        return "no scripts";
    }
    const read = scripts.filter((file) => opened.has(file.path)).length;
    return `${scripts.length} ${scripts.length === 1 ? "script" : "scripts"}, ${read} opened`;
}

/** What differs between the source's files and an installed copy's, one line per kind. */
export function diffLines(diff: SkillDiff): string[] {
    const line = (label: string, paths: readonly string[]): string | null =>
        paths.length === 0 ? null : `${label}: ${paths.join(", ")}`;
    const lines = [
        line("Changed in the source", diff.changed),
        line("New in the source", diff.added),
        line("Not in the source any more", diff.removed),
    ].filter((text) => text !== null);
    return lines.length === 0 ? ["Its files are the same as the source's."] : lines;
}

/** How a review's conflicts can be resolved. */
export interface ConflictChoices {
    /** The skills an override moves away; empty when an override is not possible. */
    replace: SkillConflict[];
    /** Why there is no override, as a sentence; null when there is one. */
    noOverride: string | null;
    /** The skills outside his `skills/` that a switch off takes out of the way. */
    switchOff: SkillConflict[];
}

export function conflictChoices(conflicts: readonly SkillConflict[]): ConflictChoices {
    const mine = conflicts.filter((conflict) => conflict.effect === "replace");
    const switchOff = conflicts.filter((conflict) => conflict.effect !== "replace");
    const fixed = mine.find((conflict) => !conflict.replaceable);
    if (switchOff.length > 0) {
        return {
            replace: [], switchOff,
            noOverride: "The other skill is not in your skills directory, so the page does not "
                + "replace it. Switch it off, or add this one under another name.",
        };
    }
    if (fixed !== undefined) {
        return {
            replace: [], switchOff,
            noOverride: `${fixed.path} is not the page's to move. Add under another name.`,
        };
    }
    return { replace: mine, noOverride: null, switchOff };
}

/**
 * The confirm of an override or an update: both paths by name. What is replaced moves to
 * `removed-skills`, as a remove does, and the source's copy takes `target`.
 */
export function replaceWords(
    name: string, replaced: readonly string[], target: string, removedDir: string,
    update: boolean,
): RemoveWords {
    return {
        title: update ? `Update ${name}?` : `Replace ${name}?`,
        body: [
            ...replaced.map((path) => `${path} moves to ${removedDir}.`),
            `The source's copy goes to ${target}.`,
            "Nothing is deleted: the directory that moves holds the skill as it is now.",
        ],
        button: update ? "Update" : "Replace",
    };
}

/** What the page says after an add, an override or an update. */
export function addedNotice(name: string, replaced: readonly string[]): string {
    const done = `${name} is in your skills. pi loads it at its next start.`;
    return replaced.length === 0 ? done : `${done} What it replaced is in ${replaced.join(", ")}`;
}

/** What the page says after a switch: when it counts, and where the backup is. */
export function switchNotice(name: string, on: boolean, backup: string | null): string {
    const done = `${name} is ${on ? "on" : "off"} for every pi that starts from now.`;
    if (backup === null) {
        return done;
    }
    return `${done} Your settings before the page's first change: ${backup}`;
}

/** The sentence that says what the page changes and when a change counts. */
export const SCOPE_SENTENCE = "This is pi's own configuration: a change here holds for pi in a "
    + "terminal and for Spinner's agents, and reaches an agent that starts after it.";

/** What a package's row says it carries. */
export function carriesLine(pkg: {
    skills: readonly string[]; extensions: readonly string[]; prompts: readonly string[];
    themes: readonly string[];
}): string {
    const part = (count: number, one: string, many: string): string | null =>
        count === 0 ? null : `${count} ${count === 1 ? one : many}`;
    const parts = [
        part(pkg.skills.length, "skill", "skills"),
        part(pkg.extensions.length, "extension", "extensions"),
        part(pkg.prompts.length, "prompt", "prompts"),
        part(pkg.themes.length, "theme", "themes"),
    ].filter((text) => text !== null);
    return parts.length === 0 ? "nothing the page can read" : parts.join(", ");
}

/** The line of the list's foot while a filter hides rows. */
export function shownLine(shown: number, all: number): string | null {
    return shown === all ? null : `${shown} of ${all} shown`;
}

/** A state's place in the state filter. */
export const STATE_FILTERS: readonly { value: StateFilter; label: string }[] = [
    { value: "all", label: "Every state" },
    { value: "on", label: "On" },
    { value: "off", label: "Off" },
    { value: "shadowed", label: "Shadowed" },
    { value: "not_loaded", label: "Not loaded" },
];
