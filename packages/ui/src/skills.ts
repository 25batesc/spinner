// The Skills page's words and lists, as pure functions: rows, states, costs and filters.
// `SkillsPage.tsx` and `SkillsBrowse.tsx` draw what these return; no React, no DOM.
import type {
    InstalledSkill, SkillConflict, SkillDiff, SkillFile, SkillGroup, SkillOrigin, SkillSource,
    SkillsResponse, SkillState, SkillUsage, SkillUseLine, SkillUseSession, SourceSkillStatus,
    UsedSkill,
} from "@spinner/protocol";
import { SKILL_UNUSED_DAYS } from "@spinner/protocol";

/** Characters of a description a row shows. The whole text is on the skill's own page. */
export const SUMMARY_CHARS_MAX = 160;

/** A state of a skill, or `unused`: on, in the prompt, and not used in 30 days. */
export type StateFilter = "all" | SkillState | "unused";

/** The order of the rows: by name in pi's groups, or one list by use. */
export type SkillSort = "name" | "least" | "most";

export interface SkillFilter {
    query: string;
    state: StateFilter;
    /** A group's id, or "all". */
    group: string;
    sort: SkillSort;
}

export const NO_FILTER: SkillFilter = { query: "", state: "all", group: "all", sort: "name" };

const DAY_MS = 24 * 60 * 60_000;

/** `2 d ago`: how long before `now` a time was, in the largest unit that reads well. */
export function agoWords(ts: string, now: Date): string {
    const minutes = Math.floor((now.getTime() - Date.parse(ts)) / 60_000);
    if (minutes < 1) {
        return "just now";
    }
    if (minutes < 60) {
        return `${minutes} min ago`;
    }
    if (minutes < 24 * 60) {
        return `${Math.floor(minutes / 60)} h ago`;
    }
    const days = Math.floor(minutes / (24 * 60));
    return days < 100 ? `${days} d ago` : `${Math.floor(days / 30)} mo ago`;
}

/** True for a skill that is here for less than 30 days: too new to be called unused. */
export function isNew(skill: InstalledSkill, now: Date): boolean {
    return skill.added !== null
        && now.getTime() - Date.parse(skill.added) < SKILL_UNUSED_DAYS * DAY_MS;
}

/**
 * True for a skill that costs prompt characters and was not used in 30 days: it is on, the
 * model can load it, and it is not new. A skill with `disable-model-invocation` is never
 * unused: the model cannot load it and it costs nothing.
 */
export function isUnused(skill: InstalledSkill, now: Date): boolean {
    return skill.state === "on" && !skill.disable_model_invocation
        && skill.usage.days_30 === 0 && !isNew(skill, now);
}

export interface UsedCell {
    text: string;
    /** `hint`: nothing to count yet, drawn in the hint tone. */
    tone: "plain" | "hint";
}

/**
 * A row's `Used` cell: the uses of the last 30 days and when the last one was
 * (`12 · 2 d ago`), `never`, or `new` for a skill of less than 30 days that has no use yet.
 */
export function usedCell(skill: InstalledSkill, now: Date): UsedCell {
    const { usage } = skill;
    if (usage.last === null) {
        return { text: isNew(skill, now) ? "new" : "never", tone: "hint" };
    }
    return { text: `${usage.days_30} · ${agoWords(usage.last, now)}`, tone: "plain" };
}

/**
 * The head's sentence, the reason for the count: what the skills that are on and were not
 * used in 30 days cost in every prompt. Null when there is none.
 */
export function unusedSentence(skills: readonly InstalledSkill[], now: Date): string | null {
    const unused = skills.filter((skill) => isUnused(skill, now));
    if (unused.length === 0) {
        return null;
    }
    const cost = characters(unused.reduce((sum, skill) => sum + skill.cost, 0));
    const who = unused.length === 1
        ? "1 skill that is on was not used"
        : `${unused.length} skills that are on were not used`;
    return `${who} in ${SKILL_UNUSED_DAYS} days: ${cost} in every prompt.`;
}

/** The least used first: by the last 30 days, then by all, then the longest unused. */
function byLeastUsed(a: InstalledSkill, b: InstalledSkill): number {
    return a.usage.days_30 - b.usage.days_30
        || a.usage.all - b.usage.all
        || (a.usage.last ?? "").localeCompare(b.usage.last ?? "")
        || a.name.localeCompare(b.name);
}

/** The rows of one list in the order of a sort. */
export function sortSkills(skills: readonly InstalledSkill[], sort: SkillSort): InstalledSkill[] {
    const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "name") {
        return sorted;
    }
    return sorted.sort((a, b) => (sort === "least" ? byLeastUsed(a, b) : byLeastUsed(b, a)));
}

/** What the page says the `Used` column counts, in one line. */
export const USAGE_SENTENCE = "Used is the loads of a skill in Spinner's sessions in the last "
    + "30 days, and the last one: an agent's read of its SKILL.md, or your /skill:name. Not "
    + "counted: pi in a terminal, and the subagents of a session once it is archived.";

/** What a ledger without a use says. */
export const NO_USE_SENTENCE = "No use recorded yet. A use is counted when an agent reads a "
    + "skill's SKILL.md.";

/** `7 days: 2 · 30 days: 4 · 90 days: 6 · all: 7`, with the commands among them. */
export function usageLine(usage: SkillUsage): string {
    const counts = `7 days: ${usage.days_7} · 30 days: ${usage.days_30} · `
        + `90 days: ${usage.days_90} · all: ${usage.all}`;
    return usage.commands === 0 ? counts : `${counts} (${usage.commands} by command)`;
}

/** The hash of the page a use's session opens: the session, or its archive page. */
export function useSessionHash(line: { session: string; where: SkillUseSession }): string | null {
    if (line.where === "gone") {
        return null;
    }
    const dir = encodeURIComponent(line.session);
    return line.where === "live" ? `#/s/${dir}` : `#/archive/${dir}`;
}

/** What a use's line says after its time and its session: the agent, and how. */
export function useWords(line: SkillUseLine): string {
    const how = line.how === "command" ? "by command" : "read";
    const places = { live: "", archived: ", archived", gone: ", deleted" };
    const where = places[line.where];
    return `${line.agent}, ${how}${where}`;
}

/** The agent's context line: `Skills read: a, b, c`. Null when it read none. */
export function skillsReadLine(names: readonly string[]): string | null {
    return names.length === 0 ? null : `Skills read: ${names.join(", ")}`;
}

/** What a used skill that is not installed says of where it was. */
export function usedSkillPlace(skill: UsedSkill): string {
    switch (skill.place) {
        case "user":
            return "was in your skills";
        case "agents":
            return "was in ~/.agents/skills";
        case "listed":
            return `was in ${skill.source}`;
        case "package":
            return `was in the package ${skill.source}`;
        case "session":
            return `a skill of the session ${skill.source}`;
        case "project":
            return `a skill of the project ${skill.source}`;
    }
}

/** True for a skill that was installed for the operator and is not now. */
export function wasInstalled(skill: UsedSkill): boolean {
    return skill.place !== "session" && skill.place !== "project";
}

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

export function matchesFilter(skill: InstalledSkill, filter: SkillFilter, now: Date): boolean {
    const query = filter.query.trim().toLowerCase();
    const text = `${skill.name}\n${skill.description}`.toLowerCase();
    const state = filter.state === "unused" ? isUnused(skill, now) : skill.state === filter.state;
    return (query === "" || text.includes(query))
        && (filter.state === "all" || state)
        && (filter.group === "all" || skill.group === filter.group);
}

export interface GroupRows {
    group: SkillGroup;
    skills: InstalledSkill[];
    /** Of the group's own skills, before the filter. */
    totals: SkillTotals;
    /** Set for the one list of a sort by use, which is no group of pi's. */
    title?: string;
}

/** The time the list's counts were made for: `new` and `unused` are told against it. */
export function listTime(response: SkillsResponse): Date {
    return new Date(response.usage.now);
}

/**
 * The groups in pi's order, each with its skills that pass the filter, sorted by name. A
 * group with no skill left is dropped while a filter is set, and kept without one, so an
 * empty location still shows where a skill would go.
 */
export function groupRows(response: SkillsResponse, filter: SkillFilter): GroupRows[] {
    const filtered = filter.query.trim() !== "" || filter.state !== "all";
    const now = listTime(response);
    if (filter.sort !== "name") {
        // A sort by use is one list over every source: the review is of the whole machine.
        const all = response.skills.filter((skill) => matchesFilter(skill, filter, now));
        const group: SkillGroup = { id: "sorted", kind: "user", label: "", path: null, note: null };
        const title = filter.sort === "least" ? "Least used first" : "Most used first";
        return all.length === 0
            ? []
            : [{ group, skills: sortSkills(all, filter.sort), totals: skillTotals(all), title }];
    }
    const rows: GroupRows[] = [];
    for (const group of response.groups) {
        if (filter.group !== "all" && filter.group !== group.id) {
            continue;
        }
        const own = response.skills.filter((skill) => skill.group === group.id);
        const skills = sortSkills(own.filter((skill) => matchesFilter(skill, filter, now)), "name");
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
    { value: "unused", label: "Not used in 30 days" },
];

export const SORTS: readonly { value: SkillSort; label: string }[] = [
    { value: "name", label: "By source and name" },
    { value: "least", label: "Least used first" },
    { value: "most", label: "Most used first" },
];
