// What the plugin's hooks share while the daemon runs: the `aws` runner, the store's
// document, and what the last looks at the machine found. Nothing here outlives the daemon
// but the document, which is the store's.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Job, PluginContext } from "@spinner/protocol";
import {
    REGION_PATTERN, agents_profile, aws_block, sign_in_command, type AwsBinding,
    type AwsSignIn, type AwsSignInKind, type AwsStatus,
} from "../protocol/aws.js";
import type { AwsPlanState } from "../protocol/plans.js";
import { check_account } from "./account.js";
import { NOT_BOUND, type AgentAccess } from "./agent.js";
import { Bindings } from "./bindings.js";
import {
    aws_runner, caller_identity, cli_version, profile_region, sign_in_again, sign_in_kind,
    type RunAws,
} from "./cli.js";
import { AwsDocument, profile_key } from "./document.js";

/** The empty file an agent without a binding has as its AWS config and credentials. */
const EMPTY_CONFIG = "empty-config";
/** A version looked up this long ago is looked up again when the row is drawn. */
const VERSION_AGE_MS = 60_000;
/** The region `aws login` is given when neither the profile nor the project names one. */
const SIGN_IN_REGION = "us-east-1";
/** How far `ps` may put an agent's start before its true second; see `agents_before`. */
const START_SLACK_MS = 2_000;
/** The states of a plan that a job of this daemon works on: no rename meanwhile. */
const RENAME_HOLDS: readonly AwsPlanState[] = ["planning", "approved", "applying"];

export class AwsState {
    readonly run: RunAws;
    /** The store's one document: the bindings, the plans and the last reads. */
    readonly document: AwsDocument;
    readonly bindings: Bindings;
    /** The first line of `aws --version` as last looked; undefined before the first look. */
    private version: string | null | undefined;
    private version_at = 0;
    /**
     * The profiles of projects (`profile_key`) that last answered with another account
     * than the bound one, with the sentence that says so. The project's agents get no AWS
     * until a check finds the bound account again: a session must not start on an account
     * he did not confirm.
     */
    private readonly mismatched = new Map<string, string>();

    constructor(private readonly ctx: PluginContext) {
        this.run = aws_runner(ctx.env);
        this.document = new AwsDocument(ctx.store);
        this.bindings = new Bindings(this.document);
    }

    /** `aws --version`, looked up now. */
    async look_for_cli(): Promise<string | null> {
        this.version = await cli_version(this.run);
        this.version_at = Date.now();
        return this.version;
    }

    /**
     * The version as last looked, for the row in Settings, which must not wait for a
     * process. An old or absent answer starts a look for the next time the row is drawn.
     */
    known_cli(): string | null | undefined {
        if (Date.now() - this.version_at > VERSION_AGE_MS) {
            this.version_at = Date.now();
            // The look never rejects: a command that fails is an answer (`cli.ts`).
            void this.look_for_cli();
        }
        return this.version;
    }

    /**
     * The account check of one profile of a project. A mismatch is remembered until the
     * same profile answers with the bound account again.
     */
    async check(
        project: string,
        bound: Pick<AwsBinding, "profile" | "account">,
    ): Promise<AwsSignIn> {
        const region = this.bindings.get(project)?.region ?? "";
        const found = await check_account(this.run, bound, region);
        const key = profile_key(project, bound.profile);
        if (found.state === "mismatch") {
            this.mismatched.set(key, found.detail);
            this.ctx.log(`aws: ${project}: ${found.detail}`);
        } else if (found.state === "live") {
            this.mismatched.delete(key);
        }
        // `unknown` may be a machine without the CLI, where every kind would read `other`.
        if (found.state !== "unknown") {
            await this.learn_kind(project, bound.profile);
        }
        return found;
    }

    /**
     * Looks up the kind of sign-in of a profile whose stored kind is a guess (a Spinner
     * before the kinds wrote `sso: false`), and writes it. A write that fails leaves the
     * guess, and the next check looks again.
     */
    private async learn_kind(project: string, profile: string): Promise<void> {
        const { guessed } = this.document.load();
        const key = profile_key(project, profile);
        if (!guessed.has(key) || this.bindings.problem() !== null) {
            return;
        }
        const kind = await sign_in_kind(this.run, profile);
        const binding = this.bindings.get(project);
        if (binding === null) {
            return;
        }
        try {
            if (binding.profile === profile) {
                this.bindings.set(project, { ...binding, kind });
            } else if (binding.agents?.profile === profile) {
                this.bindings.set(project, { ...binding, agents: { ...binding.agents, kind } });
            }
            guessed.delete(key);
        } catch (error) {
            this.ctx.log(`aws: ${project}: the kind of ${profile} was not written: ` +
                (error instanceof Error ? error.message : String(error)));
        }
    }

    /** Everything the project's section shows, with the account check of each profile. */
    async status(project: string): Promise<AwsStatus> {
        const cli = await this.look_for_cli();
        const bound = this.bindings.get(project);
        if (bound === null || cli === null) {
            return { cli, binding: bound };
        }
        const sign_in = await this.check(project, bound);
        const agents_sign_in = bound.agents === undefined
            ? undefined : await this.check(project, bound.agents);
        // A check may have learned a kind and written it: the binding is read again.
        const binding = this.bindings.get(project) ?? bound;
        const status: AwsStatus = { cli, binding, sign_in };
        if (agents_sign_in !== undefined) {
            status.agents_sign_in = agents_sign_in;
        }
        const before = this.agents_before(project, binding.bound);
        if (before > 0) {
            status.agents_before = before;
        }
        return status;
    }

    /**
     * How many agents of the sessions of `project` run now and started before `bound`. The
     * variables of each are the ones of its start (`agent_env`). The base records an agent's start
     * as `ps -o lstart=` prints it, to the second, in the daemon's time zone. So the
     * binding's time is cut to its second too. On Linux `ps` works the start out from the
     * machine's uptime at each call and can print it a second early: an agent started
     * just after a bind then read as started before it (the test failed so in CI,
     * 2026-12-07). So a start counts as before only when it is more than
     * `START_SLACK_MS` earlier; an agent started in the two seconds before a bind is not
     * named, which costs one line the operator would have read. A time that does not
     * read as one counts as not before.
     */
    private agents_before(project: string, bound: string): number {
        const since = Math.floor(Date.parse(bound) / 1000) * 1000 - START_SLACK_MS;
        return this.ctx.sessions()
            .filter(({ summary }) => summary.session.project === project)
            .flatMap(({ summary }) => Object.values(summary.session.agents))
            .filter((agent) => agent.process !== "exited" && agent.started !== undefined &&
                Date.parse(agent.started) < since)
            .length;
    }

    /**
     * The region `aws login` is run with, and whose it is: the binding's, else the
     * profile's own, else the project file's, else `SIGN_IN_REGION`. A value that is not
     * a region name is passed over: it would be an argument of the command.
     */
    private async sign_in_region(
        project: string,
        profile: string,
    ): Promise<{ region: string; whose: string }> {
        const bound = this.bindings.get(project)?.region ?? "";
        if (REGION_PATTERN.test(bound)) {
            return { region: bound, whose: "the region of the project's binding" };
        }
        const own = await profile_region(this.run, profile);
        if (REGION_PATTERN.test(own)) {
            return { region: own, whose: "the profile's own region" };
        }
        const block = aws_block(this.ctx.project(project)?.block, project).region;
        if (REGION_PATTERN.test(block)) {
            return { region: block, whose: "the region of the project file's `aws:` block" };
        }
        const whose = "the default, because neither the profile nor the project names one";
        return { region: SIGN_IN_REGION, whose };
    }

    /**
     * The repair of an ended sign-in, for both kinds and for a project with or without a
     * binding: the CLI's own sign-in command, its lines to `log`, and then AWS is asked
     * again who the profile is. Throws when the command fails or AWS still does not say.
     */
    async repair(
        project: string,
        profile: string,
        kind: Exclude<AwsSignInKind, "other">,
        log: (line: string) => void,
    ): Promise<void> {
        let region = "";
        if (kind === "login") {
            const found = await this.sign_in_region(project, profile);
            region = found.region;
            log(`${region} is ${found.whose}. \`aws login\` needs a region and does not ` +
                "keep it.");
        }
        log(`running ${sign_in_command(kind, profile, region)}`);
        await sign_in_again(this.run, kind, profile, region, log);
        const caller = await caller_identity(
            this.run, profile, this.bindings.get(project)?.region ?? "",
        );
        if (!caller.ok) {
            throw new Error(`the command ended well, but AWS still does not say who ` +
                `${profile} is: ${caller.detail}`);
        }
        log(`AWS says ${profile} is ${caller.arn} in account ${caller.account}`);
    }

    /**
     * The repair as a job of the plugin's own, for the section's button. The base runs one
     * job of the plugin per project at a time, so a second repair is refused while one
     * runs: this throws its sentence.
     */
    start_repair(project: string, profile: string, kind: Exclude<AwsSignInKind, "other">): Job {
        const title = `Sign in again: ${profile}`;
        // The section shows this job's log under its button, so the base draws no strip.
        return this.ctx.jobs.start({ project, title, in_section: true }, (job) =>
            this.repair(project, profile, kind, job.log));
    }

    /** A binding was written or removed: what was remembered of the old one is void. */
    forget(project: string): void {
        const { guessed } = this.document.load();
        for (const known of [this.mismatched, guessed]) {
            for (const key of [...known.keys()]) {
                if (key.startsWith(profile_key(project, ""))) {
                    known.delete(key);
                }
            }
        }
    }

    /** What the agents of a session of `project` may use of AWS now. */
    access(project: string | undefined): AgentAccess {
        const binding = project === undefined ? null : this.bindings.get(project);
        if (project === undefined || binding === null) {
            return NOT_BOUND;
        }
        const profile = agents_profile(binding);
        const mismatch = this.mismatched.get(profile_key(project, binding.profile)) ??
            this.mismatched.get(profile_key(project, profile));
        if (mismatch !== undefined) {
            const why = `${mismatch} Agents have no AWS access until the operator binds the ` +
                "project again on its page.";
            return { bound: false, why };
        }
        return { bound: true, profile, account: binding.account, region: binding.region };
    }

    /** The plugin's empty file, made when absent; its path. */
    empty_config(): string {
        const path = join(this.ctx.store.dir(), EMPTY_CONFIG);
        if (!existsSync(path)) {
            writeFileSync(path, "", { mode: 0o600 });
        }
        return path;
    }

    /**
     * Why `project` must not be renamed now, in a sentence; null when it may. A plan that
     * is being made or applied holds the name in a job. A project that has anything here
     * and writes no `aws.prefix` has cloud stacks named after itself: under a new name
     * Spinner would look for other stacks, so the prefix is written down first.
     */
    rename_blocker(project: string): string | null {
        const { bindings, plans, reads } = this.document.load();
        const own = plans.filter((plan) => plan.project === project);
        const busy = own.find((plan) => RENAME_HOLDS.includes(plan.state));
        if (busy !== undefined) {
            const doing = busy.state === "planning" ? "made" : "applied";
            return `AWS plan ${busy.id} for ${project} ${busy.environment} is being ${doing}; ` +
                "wait for it to end, then rename.";
        }
        const known = bindings.has(project) || own.length > 0 ||
            [...reads.keys()].some((key) => key.startsWith(`${project}/`));
        if (known && aws_block(this.ctx.project(project)?.block, "").prefix === "") {
            return `The cloud stacks of ${project} are named after the project, because its ` +
                `\`aws:\` block writes no \`prefix\`. Add \`prefix: ${project}\` to the ` +
                "block in the project file, then rename; else Spinner would look for cloud " +
                "stacks under the new name.";
        }
        return null;
    }

    /**
     * The project `from` is `to` from now: its binding, its pins, its last reads, its live
     * answer and its plans move, with what is remembered of its profiles. The order of
     * each list stays. All or nothing: for a store that already keeps something of `to`,
     * or that cannot be written, this throws and what is held is as it was.
     */
    rename_project(from: string, to: string): void {
        const known = this.document.load();
        const taken = (key: string): boolean => key === to || key.startsWith(`${to}/`);
        if ([...known.bindings.keys(), ...known.pins.keys(), ...known.live.keys(),
            ...known.reads.keys(), ...known.plans.map((plan) => plan.project)].some(taken)) {
            throw new Error(`its store keeps something of an earlier project "${to}"`);
        }
        const held = { ...known };
        const moved = known.plans.filter((plan) => plan.project === from);
        // A key is the project, or starts with it and `/` (a read) or a newline (a profile).
        const key = (old: string, cut: string): string =>
            old === from || (cut !== "" && old.startsWith(`${from}${cut}`))
                ? `${to}${old.slice(from.length)}` : old;
        const rekeyed = <T>(map: Map<string, T>, cut: string): Map<string, T> =>
            new Map([...map].map(([old, value]) => [key(old, cut), value]));
        known.bindings = rekeyed(known.bindings, "");
        known.pins = rekeyed(known.pins, "");
        known.live = rekeyed(known.live, "");
        known.reads = rekeyed(known.reads, "/");
        known.guessed = new Set([...known.guessed].map((old) => key(old, "\n")));
        for (const plan of moved) {
            plan.project = to;
        }
        try {
            this.document.save();
        } catch (error) {
            Object.assign(known, held);
            for (const plan of moved) {
                plan.project = from;
            }
            throw error;
        }
        const mismatched = [...this.mismatched];
        this.mismatched.clear();
        for (const [old, detail] of mismatched) {
            this.mismatched.set(key(old, "\n"), detail);
        }
    }
}
