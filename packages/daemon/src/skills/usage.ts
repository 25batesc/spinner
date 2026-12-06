// How often each skill is used in Spinner's sessions. A use is the load of a skill: one
// `read` of its `SKILL.md` by an agent of a session (pi tells the model to load a skill
// with the read tool: `core/skills.js`, `formatSkillsForPrompt`), or one `/skill:<name>`
// the operator sent, which pi expands into a user message that starts with a `skill` tag
// (`core/agent-session.js`, `_expandSkillCommand`). A read of another file of the skill is
// not a second use, and a `cat` in a shell is not counted.
//
// The ledger is `<home>/skill-usage.jsonl`, one line per use: the time, the session, the
// agent, the call's id, and the skill's name, directory and place as they were then, so a
// skill that is removed or renamed later keeps its history. No prompt text and no file
// content is written. A use arrives in two ways: live, as pi's `tool_execution_start` passes
// (`toolCallId`), and from pi's session files (`<session>/agents/<agent>/pi/*.jsonl` and the
// subagents' files the cost ledger lists), where the same call is a `toolCall` part with
// the same `id` (pi-agent-core `agent-loop.js` emits `toolCallId: toolCall.id`). The key of
// a use is session, agent, subagent and call id, so the two ways, a restart, a second read
// of a file, an archive and a restore count a use once: the session's directory name does
// not change when it moves to the archive and back.
import {
    appendFileSync, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type {
    PiEvent, SkillUsage, SkillUsageDetailResponse, SkillUsageOverview, SkillUseHow,
    SkillUseLine, SkillUsePlace, SkillUseSession, SkillsResponse, SpinnerEvent, UsedSkill,
} from "@spinner/protocol";
import {
    COSTS_REFOLD_INTERVAL_MS, SKILL_USAGE_FILE, SKILL_USAGE_LINES_MAX,
    SKILL_USAGE_OTHERS_MAX, SKILL_USAGE_RECENT_MAX, SKILL_USAGE_SESSIONS_MAX,
    SKILL_USAGE_TRANSCRIPT_BYTES_MAX, SKILLS_READ_MAX,
} from "@spinner/protocol";
import { CostLedger, type TranscriptRef } from "../costs/ledger.js";
import type { EventBus } from "../event-bus.js";
import type { SpinnerHome } from "../home.js";
import { list_archived } from "../store/archive.js";
import { list_sessions } from "../store/session-store.js";
import { discover_skills, is_within, type Discovery, type SkillPlaces } from "./discover.js";
import { is_pattern, read_skill_file, resolve_entry } from "./pi-rules.js";

/** Upper bound on entries one transcript is read for, as the cost ledger has it. */
const ENTRIES_MAX = 200_000;
/** How long one reading of the installed skills serves the live uses. */
const RESOLVER_FRESH_MS = 5_000;
/** A use older than this is history: no event tells the page about it. */
const EVENT_FRESH_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** One use, as a line of the ledger. */
export interface UseLine {
    ts: string;
    session: string;
    agent: string;
    /** `"<runId>/<step>"` when a subagent of the lead made the call. */
    child?: string;
    /** The tool call's id; for a command, `entry:` and the id of the message's entry. */
    call: string;
    how: SkillUseHow;
    name: string;
    dir: string;
    place: SkillUsePlace;
    source: string;
}

/** The folded uses of one skill in one month (`YYYY-MM`, UTC). */
interface MonthLine {
    month: string;
    dir: string;
    name: string;
    place: SkillUsePlace;
    source: string;
    uses: number;
    commands: number;
    last: string;
}

/** The skill a read path names. */
export interface ResolvedSkill {
    name: string;
    dir: string;
    place: SkillUsePlace;
    source: string;
}

function is_record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Which skill a path is, from the installed skills and the places pi loads skills from.
 * An agent reads its skills through its copy of pi's config directory
 * (`…/agents/<agent>/pi/idle-config/`, whose entries are links: `agents/harness.ts`,
 * `pi_idle_overlay`), so that part of a path is read as pi's own config directory. An
 * installed skill matches by its file, as written or by its real path. A `SKILL.md` that is
 * no installed skill counts when it is in a place pi loads skills from, with the name its
 * frontmatter has now, else its directory's. Any other `SKILL.md` (a file of some project)
 * is no skill of the machine and is not counted.
 */
export class SkillResolver {
    private readonly by_file = new Map<string, ResolvedSkill>();
    private readonly roots: { root: string; place: SkillUsePlace; source: string }[];

    constructor(private readonly places: SkillPlaces, discovery: Discovery) {
        for (const { skill } of discovery.found) {
            const group = discovery.response.groups.find((entry) => entry.id === skill.group);
            const resolved: ResolvedSkill = {
                name: skill.name, dir: skill.path, place: group?.kind ?? "user",
                source: group?.label ?? "",
            };
            for (const file of [skill.file, real_or_null(skill.file)]) {
                if (file !== null && !this.by_file.has(file)) {
                    this.by_file.set(file, resolved);
                }
            }
        }
        const { config_dir, user_home } = places;
        this.roots = [
            { root: join(config_dir, "skills"), place: "user", source: "Your skills" },
            {
                root: join(user_home, ".agents", "skills"), place: "agents",
                source: "~/.agents/skills",
            },
        ];
        for (const entry of discovery.settings.skills.filter((item) => !is_pattern(item))) {
            const root = resolve_entry(entry, config_dir, user_home);
            this.roots.push({ root, place: "listed", source: entry });
        }
    }

    resolve(path: string, cwd: string | null): ResolvedSkill | null {
        const file = this.as_written(path, cwd);
        if (file === null || !file.endsWith(".md")) {
            return null;
        }
        const installed = this.by_file.get(file) ?? this.by_file.get(real_or_null(file) ?? "");
        if (installed !== undefined) {
            return installed;
        }
        if (basename(file) !== "SKILL.md") {
            return null;
        }
        const located = this.located(file);
        if (located === null) {
            return null;
        }
        const read = existsSync(file) ? read_skill_file(file) : null;
        return { ...located, name: read?.name ?? basename(dirname(file)), dir: dirname(file) };
    }

    /** The absolute path, with an agent's config copy read as pi's config directory. */
    private as_written(path: string, cwd: string | null): string | null {
        const text = path.trim();
        const home = this.places.user_home;
        const expanded = text === "~" || text.startsWith("~/") ? join(home, text.slice(1)) : text;
        if (!isAbsolute(expanded) && cwd === null) {
            return null;
        }
        const absolute = resolve(cwd ?? "/", expanded);
        const copy = /\/agents\/[^/]+\/pi\/idle-config\/(.+)$/.exec(absolute);
        return copy === null ? absolute : join(this.places.config_dir, copy[1] ?? "");
    }

    private located(file: string): { place: SkillUsePlace; source: string } | null {
        const { config_dir, home } = this.places;
        const root = this.roots.find((entry) => is_within(entry.root, file));
        if (root !== undefined) {
            return { place: root.place, source: root.source };
        }
        for (const [prefix, base] of [["npm:", join(config_dir, "npm", "node_modules")],
            ["git:", join(config_dir, "git")]] as const) {
            if (is_within(base, file)) {
                const parts = file.slice(base.length + 1).split("/");
                const count = prefix === "git:" ? 3 : parts[0]?.startsWith("@") === true ? 2 : 1;
                return { place: "package", source: prefix + parts.slice(0, count).join("/") };
            }
        }
        for (const sessions of [home.sessions, home.archive]) {
            const own = is_within(sessions, file) ? file.slice(sessions.length + 1).split("/") : [];
            if (own[1] === "skills" && own[0] !== undefined) {
                return { place: "session", source: own[0] };
            }
        }
        const project = /^(.*)\/\.(?:pi|agents)\/skills\//.exec(file);
        return project === null ? null : { place: "project", source: project[1] ?? "" };
    }
}

function real_or_null(path: string): string | null {
    try {
        return realpathSync(path);
    } catch {
        return null;
    }
}

/** What a transcript holds of skill uses, before a path is resolved. */
export interface TranscriptUse {
    ts: string;
    call: string;
    how: SkillUseHow;
    path: string;
}

/**
 * Pure: the reads of a Markdown file and the skill commands of one pi session file, and the
 * `cwd` of its header. Only the lines that can hold one are parsed.
 */
export function transcript_uses(text: string): { cwd: string | null; uses: TranscriptUse[] } {
    const uses: TranscriptUse[] = [];
    let cwd: string | null = null;
    const lines = text.split("\n", ENTRIES_MAX);
    lines.forEach((line, index) => {
        const call = line.includes("\"toolCall\"") && line.includes(".md");
        if (index !== 0 && !call && !line.includes("<skill name=")) {
            return;
        }
        let entry: unknown;
        try {
            entry = JSON.parse(line);
        } catch {
            return;
        }
        if (!is_record(entry)) {
            return;
        }
        if (entry["type"] === "session" && typeof entry["cwd"] === "string") {
            cwd = entry["cwd"];
        }
        const message = entry["message"];
        if (entry["type"] !== "message" || !is_record(message)) {
            return;
        }
        const ts = time_of(entry["timestamp"], message["timestamp"]);
        if (ts === null) {
            return;
        }
        const content = message["content"];
        const parts: unknown[] = Array.isArray(content) ? content : [];
        if (message["role"] === "assistant") {
            for (const part of parts) {
                const read = read_call(part);
                if (read !== null) {
                    uses.push({ ts, how: "read", ...read });
                }
            }
        }
        if (message["role"] === "user" && typeof entry["id"] === "string") {
            const first = typeof content === "string" ? content : text_of(parts[0]);
            const location = command_location(first);
            if (location !== null) {
                uses.push({ ts, how: "command", call: `entry:${entry["id"]}`, path: location });
            }
        }
    });
    return { cwd, uses };
}

function text_of(part: unknown): string {
    return is_record(part) && part["type"] === "text" && typeof part["text"] === "string"
        ? part["text"]
        : "";
}

/** A `read` tool call's id and path, or null for any other part. */
function read_call(part: unknown): { call: string; path: string } | null {
    if (!is_record(part) || part["type"] !== "toolCall" || part["name"] !== "read") {
        return null;
    }
    const args = part["arguments"];
    const path = is_record(args) ? args["path"] : undefined;
    return typeof part["id"] === "string" && typeof path === "string"
        ? { call: part["id"], path }
        : null;
}

/**
 * The skill file of a message that pi made from `/skill:<name>`: the text starts with the
 * tag and the line pi writes after it (`_expandSkillCommand`). A message the operator
 * typed with that same start would count too; pi's file does not tell the two apart.
 */
function command_location(text: string): string | null {
    const match = /^<skill name="[^"\n]*" location="([^"\n]+)">\nReferences are relative to /
        .exec(text);
    return match?.[1] ?? null;
}

function time_of(entry_ts: unknown, message_ts: unknown): string | null {
    if (typeof entry_ts === "string" && !Number.isNaN(Date.parse(entry_ts))) {
        return new Date(entry_ts).toISOString();
    }
    if (typeof message_ts === "number" && Number.isFinite(message_ts)) {
        return new Date(message_ts).toISOString();
    }
    return null;
}

export interface SkillUsageOptions {
    places: () => SkillPlaces;
    /** The pi session files of the home; the cost ledger's list when absent. */
    transcripts?: () => TranscriptRef[];
    now?: () => Date;
    /** `SKILL_USAGE_LINES_MAX` unless a test lowers it. */
    lines_max?: number;
    log?: (line: string) => void;
    /** Called for each use that is new to the ledger. */
    on_use?: (use: UseLine) => void;
}

const NO_USAGE: SkillUsage = {
    days_7: 0, days_30: 0, days_90: 0, all: 0, commands: 0, last: null,
};

export class SkillUsageLedger {
    private uses: UseLine[] = [];
    private months: MonthLine[] = [];
    private readonly keys = new Set<string>();
    /** Uses up to this time were folded into months: one that is not in `keys` is not new. */
    private folded_through: string | null = null;
    private readonly seen = new Map<string, { size: number; mtime_ms: number }>();
    private resolver: { at: number; resolver: SkillResolver } | null = null;
    private backfilled = false;
    private folding: Promise<number> | null = null;
    private readonly file: string;
    private readonly now: () => Date;
    private readonly lines_max: number;
    private readonly log: (line: string) => void;
    private readonly list: () => TranscriptRef[];

    constructor(home: SpinnerHome, private readonly options: SkillUsageOptions) {
        this.file = join(home.root, SKILL_USAGE_FILE);
        this.now = options.now ?? (() => new Date());
        this.lines_max = options.lines_max ?? SKILL_USAGE_LINES_MAX;
        this.log = options.log ?? (() => undefined);
        const costs = new CostLedger(home, { log: this.log });
        this.list = options.transcripts ?? (() => costs.transcripts());
        this.load();
    }

    /** Reads the file. A line that does not parse is passed by; the next write drops it. */
    private load(): void {
        if (!existsSync(this.file)) {
            return;
        }
        for (const line of readFileSync(this.file, "utf8").split("\n")) {
            let parsed: unknown;
            try {
                parsed = JSON.parse(line);
            } catch {
                continue;
            }
            if (!is_record(parsed)) {
                continue;
            }
            if (typeof parsed["folded_through"] === "string") {
                this.folded_through = parsed["folded_through"];
            } else if (typeof parsed["month"] === "string") {
                // SAFETY: only this module writes the file; a month line has these fields.
                this.months.push(parsed as unknown as MonthLine);
            } else if (typeof parsed["call"] === "string" && typeof parsed["ts"] === "string") {
                // SAFETY: as above, for a use line.
                const use = parsed as unknown as UseLine;
                if (!this.keys.has(key_of(use))) {
                    this.keys.add(key_of(use));
                    this.uses.push(use);
                }
            }
        }
    }

    /** Uses the ledger holds, folded ones included. */
    recorded(): number {
        return this.uses.length + this.months.reduce((sum, month) => sum + month.uses, 0);
    }

    /** True once every stored transcript was read once since this daemon started. */
    backfill_done(): boolean {
        return this.backfilled;
    }

    private resolver_now(): SkillResolver {
        const at = Date.now();
        if (this.resolver === null || at - this.resolver.at > RESOLVER_FRESH_MS) {
            const places = this.options.places();
            this.resolver = { at, resolver: new SkillResolver(places, discover_skills(places)) };
        }
        return this.resolver.resolver;
    }

    /**
     * Adds one use and returns true, or false when the ledger has it already. A use from
     * before `folded_through` that is not among the kept lines was folded into a month.
     */
    private add(use: UseLine): boolean {
        const key = key_of(use);
        const folded = this.folded_through !== null && use.ts <= this.folded_through;
        if (this.keys.has(key) || folded) {
            return false;
        }
        this.keys.add(key);
        this.uses.push(use);
        appendFileSync(this.file, `${JSON.stringify(use)}\n`);
        this.options.on_use?.(use);
        return true;
    }

    /**
     * The bound: the oldest lines, down to half the bound, become one total per skill and
     * month, and the file is written anew. The count of all uses stays the same. The 7, 30
     * and 90 day counts read the kept lines only, so they stay exact while the kept half
     * reaches back 90 days. It runs only at the end of a pass over the transcripts: then
     * every stored use older than `folded_through` was seen, so one that comes again later
     * and is not among the kept lines is known to be folded. The lines can pass the bound
     * during one pass.
     */
    private fold_months(): void {
        this.uses.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
        const keep = Math.floor(this.lines_max / 2);
        const old = this.uses.slice(0, this.uses.length - keep);
        this.uses = this.uses.slice(this.uses.length - keep);
        for (const use of old) {
            const month = use.ts.slice(0, 7);
            let total = this.months.find((entry) => entry.month === month && entry.dir === use.dir);
            if (total === undefined) {
                const { dir, name, place, source } = use;
                total = { month, dir, name, place, source, uses: 0, commands: 0, last: use.ts };
                this.months.push(total);
            }
            total.uses += 1;
            total.commands += use.how === "command" ? 1 : 0;
            total.last = use.ts > total.last ? use.ts : total.last;
            this.folded_through = use.ts;
        }
        this.keys.clear();
        for (const use of this.uses) {
            this.keys.add(key_of(use));
        }
        const lines = [
            ...this.months, { folded_through: this.folded_through }, ...this.uses,
        ].map((line) => JSON.stringify(line));
        const temp = `${this.file}.${process.pid}.tmp`;
        writeFileSync(temp, `${lines.join("\n")}\n`);
        renameSync(temp, this.file);
        this.log(`skill usage: ${old.length} uses folded into monthly totals`);
    }

    /** A live event of an agent: a `read` whose path is a skill's file is a use. */
    on_event(session: string, agent: string, event: PiEvent, cwd: string | null): boolean {
        if (event.type !== "tool_execution_start" || event.toolName !== "read") {
            return false;
        }
        const path = is_record(event.args) ? event.args["path"] : undefined;
        if (typeof path !== "string" || !path.trim().endsWith(".md")) {
            return false;
        }
        const skill = this.resolver_now().resolve(path, cwd);
        if (skill === null) {
            return false;
        }
        const ts = this.now().toISOString();
        return this.add({ ts, session, agent, call: event.toolCallId, how: "read", ...skill });
    }

    /**
     * Reads every stored transcript that changed since it was last read, one file at a time
     * with a pause for the daemon's other work after each, and returns how many uses were
     * new. A second call while one runs joins it.
     */
    fold(): Promise<number> {
        this.folding ??= this.fold_files().finally(() => {
            this.folding = null;
        });
        return this.folding;
    }

    private async fold_files(): Promise<number> {
        let added = 0;
        // The installed skills are read once per pass, and only when a transcript has a
        // read to resolve: a home without one never has pi's directories read for this.
        let made: SkillResolver | null = null;
        const resolver = (): SkillResolver => {
            const places = this.options.places();
            made ??= new SkillResolver(places, discover_skills(places));
            return made;
        };
        for (const ref of this.list()) {
            if (ref.session === null) {
                continue;
            }
            added += this.fold_file(ref, ref.session, resolver);
            await new Promise<void>((done) => setImmediate(done));
        }
        this.backfilled = true;
        if (this.uses.length > this.lines_max) {
            this.fold_months();
        }
        return added;
    }

    private fold_file(
        ref: TranscriptRef, session: string, resolver: () => SkillResolver,
    ): number {
        let stat;
        try {
            stat = statSync(ref.path);
        } catch {
            return 0;
        }
        const seen = this.seen.get(ref.path);
        if (seen !== undefined && seen.size === stat.size && seen.mtime_ms === stat.mtimeMs) {
            return 0;
        }
        this.seen.set(ref.path, { size: stat.size, mtime_ms: stat.mtimeMs });
        if (stat.size > SKILL_USAGE_TRANSCRIPT_BYTES_MAX) {
            this.log(`skill usage: ${ref.path} is larger than the ledger reads; skipped`);
            return 0;
        }
        const text = readFileSync(ref.path, "utf8");
        if (!text.includes(".md")) {
            return 0;
        }
        let added = 0;
        const { cwd, uses } = transcript_uses(text);
        for (const use of uses) {
            const skill = use.path.trim().endsWith(".md")
                ? resolver().resolve(use.path, cwd)
                : null;
            if (skill === null) {
                continue;
            }
            const line: UseLine = {
                ts: use.ts, session, agent: ref.agent,
                ...(ref.child === undefined ? {} : { child: ref.child }),
                call: use.call, how: use.how, ...skill,
            };
            added += this.add(line) ? 1 : 0;
        }
        return added;
    }

    /** Each used skill's counts, by the directory the ledger recorded. */
    summary(now: Date = this.now()): Map<string, UsedSkill> {
        const cut = (days: number): string => new Date(now.getTime() - days * DAY_MS).toISOString();
        const [cut_7, cut_30, cut_90] = [cut(7), cut(30), cut(90)];
        const skills = new Map<string, UsedSkill>();
        const slot = (line: UseLine | MonthLine, last: string): UsedSkill => {
            let skill = skills.get(line.dir);
            if (skill === undefined) {
                const { dir, name, place, source } = line;
                skill = { dir, name, place, source, usage: { ...NO_USAGE } };
                skills.set(dir, skill);
            }
            if (skill.usage.last === null || last >= skill.usage.last) {
                skill.usage.last = last;
                skill.name = line.name;
                skill.place = line.place;
                skill.source = line.source;
            }
            return skill;
        };
        for (const month of this.months) {
            const { usage } = slot(month, month.last);
            usage.all += month.uses;
            usage.commands += month.commands;
        }
        for (const use of this.uses) {
            const { usage } = slot(use, use.ts);
            usage.all += 1;
            usage.commands += use.how === "command" ? 1 : 0;
            usage.days_7 += use.ts > cut_7 ? 1 : 0;
            usage.days_30 += use.ts > cut_30 ? 1 : 0;
            usage.days_90 += use.ts > cut_90 ? 1 : 0;
        }
        return skills;
    }

    /** The list with each installed skill's uses, and the used skills that are not in it. */
    with_usage(response: SkillsResponse, now: Date = this.now()): SkillsResponse {
        const summary = this.summary(now);
        const installed = new Set(response.skills.map((skill) => skill.path));
        const skills = response.skills.map((skill) => ({
            ...skill, usage: summary.get(skill.path)?.usage ?? NO_USAGE,
        }));
        const others = [...summary.values()]
            .filter((skill) => !installed.has(skill.dir))
            .sort((a, b) => ((a.usage.last ?? "") < (b.usage.last ?? "") ? 1 : -1))
            .slice(0, SKILL_USAGE_OTHERS_MAX);
        const usage: SkillUsageOverview = {
            recorded: this.recorded(), now: now.toISOString(),
            backfill: this.backfilled ? "done" : "running", others,
        };
        return { ...response, skills, usage };
    }

    /** `GET /skills/usage?dir=`: the last uses of one skill and the sessions that use it most. */
    detail(home: SpinnerHome, dir: string, now: Date = this.now()): SkillUsageDetailResponse {
        const lines = this.uses.filter((use) => use.dir === dir)
            .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
        const sessions = session_places(home);
        const place = (session: string): { title: string | null; where: SkillUseSession } =>
            sessions.get(session) ?? { title: null, where: "gone" };
        const recent: SkillUseLine[] = lines.slice(0, SKILL_USAGE_RECENT_MAX).map((use) => ({
            ts: use.ts, session: use.session, ...place(use.session), agent: use.agent,
            how: use.how,
        }));
        const counts = new Map<string, number>();
        for (const use of lines) {
            counts.set(use.session, (counts.get(use.session) ?? 0) + 1);
        }
        const most = [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
            .slice(0, SKILL_USAGE_SESSIONS_MAX)
            .map(([session, uses]) => ({ session, ...place(session), uses }));
        const usage = this.summary(now).get(dir)?.usage ?? NO_USAGE;
        return { dir, usage, recent, sessions: most };
    }

    /** The names of the skills one agent used in one session, in the order of first use. */
    skills_read(session: string, agent: string): string[] {
        const names: string[] = [];
        for (const use of this.uses) {
            const own = use.session === session && use.agent === agent && use.child === undefined;
            if (own && !names.includes(use.name) && names.length < SKILLS_READ_MAX) {
                names.push(use.name);
            }
        }
        return names;
    }
}

function key_of(use: UseLine): string {
    return [use.session, use.agent, use.child ?? "", use.call].join("\0");
}

/** Each session's title and where it is: the live ones, then the archive. */
function session_places(
    home: SpinnerHome,
): Map<string, { title: string; where: SkillUseSession }> {
    const places = new Map<string, { title: string; where: SkillUseSession }>();
    for (const summary of list_archived(home)) {
        places.set(summary.dir, { title: summary.session.title, where: "archived" });
    }
    for (const summary of list_sessions(home).sessions) {
        places.set(summary.dir, { title: summary.session.title, where: "live" });
    }
    return places;
}

export interface UsageLoopInput {
    home: SpinnerHome;
    bus: EventBus;
    places: () => SkillPlaces;
    /** A running agent's working directory, for a relative path of a live read. */
    cwd_of?: (session: string, agent: string) => string | null;
    log?: (line: string) => void;
}

export interface UsageLoop {
    ledger: SkillUsageLedger;
    stop(): void;
}

/**
 * The ledger and what feeds it. A live read is recorded as its event passes. The stored
 * transcripts are read after the daemon started (the first pass is the backfill: it runs
 * behind a timer of 0 ms, one file at a time, so the start does not wait for it), then
 * again on every `agent.settled` and every `interval_ms`, which also finds the commands
 * and the subagents' reads. A use that is new and recent is published as `skill.used`.
 */
export function start_skill_usage(
    input: UsageLoopInput, interval_ms = COSTS_REFOLD_INTERVAL_MS,
): UsageLoop {
    const log = input.log ?? (() => undefined);
    const ledger = new SkillUsageLedger(input.home, {
        places: input.places,
        log,
        on_use: (use) => {
            if (Date.now() - Date.parse(use.ts) < EVENT_FRESH_MS) {
                input.bus.publish({
                    type: "skill.used", ts: use.ts, session: use.session, agent: use.agent,
                    skill: use.name,
                });
            }
        },
    });
    let stopped = false;
    const failed = (error: unknown): void => {
        log(`skill usage: ${error instanceof Error ? error.message : String(error)}`);
    };
    const fold = (): void => {
        if (stopped) {
            return;
        }
        const started = Date.now();
        const first = !ledger.backfill_done();
        ledger.fold().then(
            (added) => {
                if (first) {
                    log(`skill usage: backfill read the stored transcripts in `
                        + `${Date.now() - started} ms, ${added} new uses`);
                }
            },
            failed,
        );
    };
    const unsubscribe = input.bus.subscribe((event: SpinnerEvent) => {
        if (event.type === "agent.event") {
            try {
                const cwd = input.cwd_of?.(event.session, event.agent) ?? null;
                ledger.on_event(event.session, event.agent, event.event, cwd);
            } catch (error) {
                failed(error);
            }
        } else if (event.type === "agent.settled") {
            fold();
        }
    });
    const first = setTimeout(fold, 0);
    const timer = setInterval(fold, interval_ms);
    return {
        ledger,
        stop: () => {
            stopped = true;
            clearTimeout(first);
            clearInterval(timer);
            unsubscribe();
        },
    };
}
