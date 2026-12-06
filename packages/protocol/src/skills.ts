// The Skills page (`#/skills`, docs/DAEMON_API.md "Skills"): the pi skills of this machine as
// pi itself finds them, the sources a skill can be added from, and pi's packages. The daemon
// reads pi's own configuration (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`) and writes only
// `skills` and `packages` of its `settings.json`. Every list here has a bound.

/** Skills one answer lists. A machine with more gets the first ones and `truncated`. */
export const SKILLS_MAX = 500;
/** Files of one skill that are listed, copied or hashed. A skill with more is not added. */
export const SKILL_FILES_MAX = 400;
/** Directory levels below a skill's own directory that are read. */
export const SKILL_FILE_DEPTH_MAX = 4;
/** Bytes of one `SKILL.md` that are read. The specification asks for far less. */
export const SKILL_MD_BYTES_MAX = 256 * 1024;
/** Bytes of one file of a skill that the page shows as text. A longer file is cut there. */
export const SKILL_FILE_TEXT_BYTES_MAX = 256 * 1024;
/** Bytes of all files of one skill that an add copies. */
export const SKILL_BYTES_MAX = 20 * 1024 * 1024;
/** Directory entries one walk of a skills location or a source reads. */
export const SKILL_WALK_ENTRIES_MAX = 20_000;
/** Sources in the operator's list. */
export const SKILL_SOURCES_MAX = 20;
/** Characters of a source's URL. */
export const SKILL_SOURCE_URL_MAX = 300;
/** Bytes a source's shallow clone may take on disk. */
export const SKILL_CLONE_BYTES_MAX = 200 * 1024 * 1024;
/** Seconds a source's clone may take. */
export const SKILL_CLONE_SECONDS_MAX = 120;
/** Packages of pi's settings that are listed. */
export const SKILL_PACKAGES_MAX = 64;
/** Names of one kind (extensions, prompts, themes) listed for one package. */
export const SKILL_PACKAGE_ITEMS_MAX = 50;
/** Seconds one `pi install` or `pi remove` may take. */
export const SKILL_PI_SECONDS_MAX = 600;
/** The name and the description of the Agent Skills specification, in characters. */
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;

/** The ledger of skill uses, in Spinner's home: one line per use (docs/DAEMON_API.md). */
export const SKILL_USAGE_FILE = "skill-usage.jsonl";
/**
 * Use lines the ledger keeps. Past it the oldest half folds into one total per skill and
 * month, so the count of all uses stays true and the file stays small.
 */
export const SKILL_USAGE_LINES_MAX = 50_000;
/** Bytes of one transcript the ledger reads for uses. A larger file is skipped, with a log line. */
export const SKILL_USAGE_TRANSCRIPT_BYTES_MAX = 256 * 1024 * 1024;
/** The last uses one skill's detail lists, and the sessions that use it most. */
export const SKILL_USAGE_RECENT_MAX = 10;
export const SKILL_USAGE_SESSIONS_MAX = 5;
/** Skills of the ledger that are not installed now and are listed. */
export const SKILL_USAGE_OTHERS_MAX = 200;
/** Skill names one agent's `Skills read` line holds. */
export const SKILLS_READ_MAX = 50;
/** Days without a use after which a skill that is on is called not used. */
export const SKILL_UNUSED_DAYS = 30;

/** The file an add writes into the skill: where it came from. */
export const SKILL_ORIGIN_FILE = ".spinner-origin.json";

/** The sources a new home starts with: the two collections pi's documentation names. */
export const SKILL_SOURCES_DEFAULT: readonly string[] = [
    "https://github.com/anthropics/skills",
    "https://github.com/badlogic/pi-skills",
];

/** pi's gallery of packages. The page links to it; it does not read it. */
export const PI_PACKAGE_GALLERY_URL = "https://pi.dev/packages";

/**
 * `on`: pi loads it. `off`: pi's settings exclude it. `shadowed`: a skill of the same name
 * that pi finds earlier is on, so pi drops this one. `not_loaded`: pi cannot load the file.
 */
export type SkillState = "on" | "off" | "shadowed" | "not_loaded";

/**
 * Where pi finds a group of skills: the `skills/` of pi's config directory, one entry of
 * `settings.skills`, `~/.agents/skills`, or one package.
 */
export type SkillGroupKind = "user" | "listed" | "agents" | "package";

export interface SkillGroup {
    id: string;
    kind: SkillGroupKind;
    /** What the page calls it: `Your skills`, the entry as written, the package's source. */
    label: string;
    /** The absolute directory or file; null for a package that is not installed. */
    path: string | null;
    /** A sentence the page shows under the label, or null. */
    note: string | null;
}

/** What an add recorded in the skill's directory (`SKILL_ORIGIN_FILE`). */
export interface SkillOrigin {
    /** The source's URL. */
    source: string;
    /** The skill's directory in the source, `/` separated. */
    path: string;
    /** The commit the files were copied from. */
    commit: string;
    /** ISO 8601. */
    added: string;
    /** The name the skill had in the source. A copy added under a new name differs from it. */
    name?: string;
    /** A hash of the source's files at that commit: the source moved on when its is another. */
    tree?: string;
}

/**
 * What pi adds to the system prompt for one skill, in characters, by part. `markup` is the
 * tags and the line breaks around the three values.
 */
export interface SkillCostParts {
    name: number;
    description: number;
    path: number;
    markup: number;
}

/**
 * How a skill was used. `read`: an agent read its `SKILL.md`, which is how the model loads
 * a skill. `command`: the operator called it with `/skill:<name>` in a message.
 */
export type SkillUseHow = "read" | "command";

/**
 * Where a used skill was: one of the places of the installed list, the session's own
 * `skills/` that Spinner passes with `--skill`, or a project's `.pi/skills` or
 * `.agents/skills`.
 */
export type SkillUsePlace = SkillGroupKind | "session" | "project";

/**
 * How often one skill was used in Spinner's sessions: uses in the last 7, 30 and 90 days
 * and in all, how many of all were by command, and the time of the last use (ISO 8601).
 */
export interface SkillUsage {
    days_7: number;
    days_30: number;
    days_90: number;
    all: number;
    commands: number;
    last: string | null;
}

/** A skill the ledger has uses of and the installed list does not have now. */
export interface UsedSkill {
    /** The skill's directory as the ledger recorded it: the key of its detail. */
    dir: string;
    /** Its name at the time of its last use. */
    name: string;
    place: SkillUsePlace;
    /** What the place was called then: a listed entry, a package's source, a session. */
    source: string;
    usage: SkillUsage;
}

/** The ledger as a whole, with the list. */
export interface SkillUsageOverview {
    /** Uses the ledger holds, of every skill. */
    recorded: number;
    /** The time the counts were made for (ISO 8601): the windows end here. */
    now: string;
    /** `running` until the stored transcripts of every session were read once. */
    backfill: "running" | "done";
    /** Used skills that are not installed now, the last used first. Bounded. */
    others: UsedSkill[];
}

/** A newer version of an installed skill in the source it came from. */
export interface SkillUpdate {
    /** The source's id, for the review and the add. */
    source: string;
    label: string;
    /** The commit the source is at now. */
    commit: string;
}

/**
 * What `remove` does to a skill. `move`: its directory goes to `removed-skills`. `link`: it
 * is a symlink, and only the link goes there. `none`: it is not the operator's own alone.
 */
export type SkillRemoval = "move" | "link" | "none";

export interface InstalledSkill {
    /** Stable while the skill's file stays where it is. */
    id: string;
    group: string;
    name: string;
    /** As the model reads it. "" when the file has none. */
    description: string;
    /** The skill's directory; for a loose Markdown file, the file. */
    path: string;
    /** `SKILL.md`, or the loose Markdown file. */
    file: string;
    state: SkillState;
    /** Why it is `shadowed` or `not_loaded`, as a sentence; null otherwise. */
    reason: string | null;
    /**
     * Characters pi adds to the system prompt for this skill while it is on: its name, its
     * description, the path of its file and the markup around them, as pi in a terminal
     * writes them. 0 for a skill with `disable-model-invocation`, which pi leaves out.
     */
    cost: number;
    /** The same number by part. All 0 with `disable-model-invocation`. */
    cost_parts: SkillCostParts;
    /**
     * True when a Spinner agent reads this skill through its own copy of pi's config
     * directory, so its path is longer there by `SkillsResponse.agent_config.extra` and the
     * lengths of the two names.
     */
    cost_differs_in_agent: boolean;
    /** Set when the source this skill came from has other files for it now. */
    update: SkillUpdate | null;
    /** Its uses in Spinner's sessions. */
    usage: SkillUsage;
    /**
     * Since when the skill is here (ISO 8601): the time of its add by the page, else the
     * older of the birth and the last change of its file. Null when the file has no times.
     */
    added: string | null;
    disable_model_invocation: boolean;
    /** Where the directory points when it is a symlink; null otherwise. */
    link_target: string | null;
    removal: SkillRemoval;
    /** Why `removal` is `none`, as a sentence; null otherwise. */
    removal_note: string | null;
    origin: SkillOrigin | null;
    /** What the specification asks for and this skill does not do, one sentence each. */
    notes: string[];
}

/** `GET /skills`. */
export interface SkillsResponse {
    /** pi's config directory, and its settings file. */
    config_dir: string;
    settings_path: string;
    /** Why `settings.json` cannot be read; the page then offers no switch. Null when fine. */
    settings_error: string | null;
    groups: SkillGroup[];
    skills: InstalledSkill[];
    /** True when the machine has more than `SKILLS_MAX` skills. */
    truncated: boolean;
    /** Where a removed skill goes. */
    removed_dir: string;
    /**
     * Characters of the text pi writes around the list of skills, once, while at least one
     * skill is in the prompt. The total is this plus the cost of each skill that is on.
     */
    cost_frame: number;
    /**
     * A Spinner agent's copy of pi's config directory: its path with `<session>` and
     * `<agent>` for the two names, and how many characters the path without the two names
     * is longer than pi's own config directory. Negative when it is shorter.
     */
    agent_config: { pattern: string; extra: number };
    usage: SkillUsageOverview;
}

/** Where a session of a use is now: among the live ones, in the archive, or deleted. */
export type SkillUseSession = "live" | "archived" | "gone";

/** One use, as a skill's detail lists it. */
export interface SkillUseLine {
    ts: string;
    /** The session's directory name, and its title when the session still exists. */
    session: string;
    title: string | null;
    where: SkillUseSession;
    /** The agent; a subagent of the lead reads `lead` here. */
    agent: string;
    how: SkillUseHow;
}

/** `GET /skills/usage?dir=`: one skill's uses, by the directory the ledger recorded. */
export interface SkillUsageDetailResponse {
    dir: string;
    usage: SkillUsage;
    /** The last uses, the newest first, at most `SKILL_USAGE_RECENT_MAX`. */
    recent: SkillUseLine[];
    /** The sessions with the most uses among the kept lines, at most `SKILL_USAGE_SESSIONS_MAX`. */
    sessions: { session: string; title: string | null; where: SkillUseSession; uses: number }[];
}

/** What a file of a skill is. A `script` can run: it is executable or has a script's name. */
export type SkillFileKind = "file" | "script" | "link" | "link_outside";

export interface SkillFile {
    /** Relative to the skill's directory, `/` separated. */
    path: string;
    kind: SkillFileKind;
    /** 0 for a link. */
    bytes: number;
    /** A link's target as written; null otherwise. */
    target: string | null;
}

/** The parts of a skill that the list does not carry. */
export interface SkillContent {
    /** The `SKILL.md` after its frontmatter, at most `SKILL_MD_BYTES_MAX`. */
    body: string;
    body_truncated: boolean;
    license: string | null;
    compatibility: string | null;
    /** `allowed-tools`, as written. */
    allowed_tools: string | null;
    files: SkillFile[];
    files_truncated: boolean;
    /** Bytes of the listed files. */
    bytes: number;
}

/**
 * `GET /skills/installed/:id/file?path=` and `GET /skills/sources/:id/file?skill=&path=`:
 * one file of a skill as text. `text` is null for a file that is not text; `note` then says
 * its size and kind. `truncated` with a `note` for a file longer than
 * `SKILL_FILE_TEXT_BYTES_MAX`.
 */
export interface SkillFileTextResponse {
    path: string;
    kind: SkillFileKind;
    bytes: number;
    text: string | null;
    truncated: boolean;
    note: string | null;
}

/** `GET /skills/installed/:id`. */
export interface SkillDetailResponse {
    skill: InstalledSkill;
    content: SkillContent;
    /**
     * True when the skill's source is cached and its copy there differs, false when it is
     * the same, null when the skill has no origin or the source is not cached.
     */
    origin_differs: boolean | null;
}

/** `POST /skills/installed/:id/switch`. */
export interface SkillSwitchRequest {
    on: boolean;
}

/** The answer of a switch and of an add: the list after it. */
export interface SkillsChangedResponse {
    skills: SkillsResponse;
    /** The copy of `settings.json` made before the page's first write; null when none. */
    backup: string | null;
}

/** `POST /skills/installed/:id/remove`. */
export interface SkillRemoveResponse {
    skills: SkillsResponse;
    /** Where the directory, or the link, is now. */
    moved_to: string;
}

/** A source's cached clone. */
export interface SkillSourceCache {
    commit: string;
    /** ISO 8601: when the clone ended. */
    fetched: string;
    skills: number;
}

export interface SkillSource {
    id: string;
    url: string;
    /** `owner/repo` for a GitHub URL, else the URL. */
    label: string;
    /** Null until the first refresh. */
    cache: SkillSourceCache | null;
}

/** `GET /skills/sources`. */
export interface SkillSourcesResponse {
    sources: SkillSource[];
}

/** `POST /skills/sources`: a URL, a local path, or `owner/repo` of GitHub. */
export interface SkillSourceAddRequest {
    url: string;
}

/** A source's skill against the machine: not here, here and equal, here and not equal. */
export type SourceSkillStatus = "new" | "installed" | "different";

export interface SourceSkill {
    /** The skill's directory in the source, `/` separated. */
    path: string;
    name: string;
    description: string;
    cost: number;
    status: SourceSkillStatus;
    /** Why pi would not load it, or null. */
    problem: string | null;
}

/** `GET /skills/sources/:id/skills`. */
export interface SourceSkillsResponse {
    source: SkillSource;
    skills: SourceSkill[];
    truncated: boolean;
}

/**
 * What an installed skill does to an add of the same name or directory. `replace`: it is in
 * his `skills/`, where the added one goes. `shadowed`: pi reads it before his `skills/`, so
 * the added skill would not load. `shadows`: pi reads it after, so it would not load.
 */
export type SkillConflictEffect = "replace" | "shadowed" | "shadows";

export interface SkillConflict {
    /** The installed skill's id; null when a directory that is no skill is in the way. */
    skill: string | null;
    name: string;
    path: string;
    place: SkillGroupKind;
    effect: SkillConflictEffect;
    /** True when an override can move it to `removed-skills`. */
    replaceable: boolean;
    /** The exact reason, as a sentence. */
    reason: string;
}

/** The files of the source's skill against an installed copy, as relative paths. */
export interface SkillDiff {
    added: string[];
    removed: string[];
    changed: string[];
}

/** An installed skill that was added from this skill of this source. */
export interface SkillCopy {
    id: string;
    name: string;
    path: string;
    /** The commit it was copied from. */
    commit: string;
    diff: SkillDiff;
}

/** `GET /skills/sources/:id/review?path=`: what he reads before an add. */
export interface SkillReviewResponse {
    source: SkillSource;
    skill: SourceSkill;
    /** The commit the review shows. The add names it, so he adds what he read. */
    commit: string;
    /** The whole `SKILL.md`, frontmatter included, at most `SKILL_MD_BYTES_MAX`. */
    text: string;
    text_truncated: boolean;
    content: SkillContent;
    /** Where the add puts it. */
    target: string;
    /** Why this skill cannot be added at all, one sentence each. Empty: it can. */
    blockers: string[];
    /**
     * The installed skills an add as it is would collide with. Empty: a plain add works.
     * Otherwise the add names what it replaces, or a new name.
     */
    conflicts: SkillConflict[];
    /** The installed skills that were added from this skill, each with what differs. */
    copies: SkillCopy[];
}

/**
 * `POST /skills/sources/:id/add`. `read` must be true: he pressed the button that says so.
 * `replace` names installed skills of his `skills/` that move to `removed-skills` first (an
 * override, or an update). `name` adds the copy under a new name, in `skills/<name>/`.
 */
export interface SkillAddRequest {
    path: string;
    commit: string;
    read: boolean;
    replace?: string[];
    name?: string;
}

/** The answer of an add: the list after it, where the copy is and where what it replaced is. */
export interface SkillAddResponse extends SkillsChangedResponse {
    added: string;
    replaced: string[];
}

export type PiPackageKind = "npm" | "git" | "local";

export interface PiPackage {
    /** The source as `settings.packages` has it. */
    source: string;
    kind: PiPackageKind;
    /** True for an entry in the object form, which narrows what loads. */
    filtered: boolean;
    /** Null when pi has not installed it yet. */
    path: string | null;
    /** What it carries, as paths relative to the package. Each list is bounded. */
    skills: string[];
    extensions: string[];
    prompts: string[];
    themes: string[];
}

/** `GET /skills/packages`. */
export interface PiPackagesResponse {
    packages: PiPackage[];
    gallery: string;
}

/** `POST /skills/packages/install`. `understood` must be true: a package can carry code. */
export interface PiPackageInstallRequest {
    source: string;
    understood: boolean;
}

/** `POST /skills/packages/remove`. */
export interface PiPackageRemoveRequest {
    source: string;
}
