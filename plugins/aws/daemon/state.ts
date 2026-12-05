// What the plugin's hooks share while the daemon runs: the `aws` runner, the store's
// document, and what the last looks at the machine found. Nothing here outlives the daemon
// but the document, which is the store's.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginContext } from "@spinner/protocol";
import {
    agents_profile, type AwsBinding, type AwsSignIn, type AwsStatus,
} from "../protocol/aws.js";
import { check_account } from "./account.js";
import { NOT_BOUND, type AgentAccess } from "./agent.js";
import { Bindings } from "./bindings.js";
import { aws_runner, cli_version, type RunAws } from "./cli.js";
import { AwsDocument } from "./document.js";

/** The empty file an agent without a binding has as its AWS config and credentials. */
const EMPTY_CONFIG = "empty-config";
/** A version looked up this long ago is looked up again when the row is drawn. */
const VERSION_AGE_MS = 60_000;

/** A project name holds no newline, so the key of one project is no prefix of another's. */
function mismatch_key(project: string, profile: string): string {
    return `${project}\n${profile}`;
}

export class AwsState {
    readonly run: RunAws;
    /** The store's one document: the bindings, the plans and the last reads. */
    readonly document: AwsDocument;
    readonly bindings: Bindings;
    /** The first line of `aws --version` as last looked; undefined before the first look. */
    private version: string | null | undefined;
    private version_at = 0;
    /**
     * The profiles of projects (`mismatch_key`) that last answered with another account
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
        const key = mismatch_key(project, bound.profile);
        if (found.state === "mismatch") {
            this.mismatched.set(key, found.detail);
            this.ctx.log(`aws: ${project}: ${found.detail}`);
        } else if (found.state === "live") {
            this.mismatched.delete(key);
        }
        return found;
    }

    /** Everything the project's section shows, with the account check of each profile. */
    async status(project: string): Promise<AwsStatus> {
        const cli = await this.look_for_cli();
        const binding = this.bindings.get(project);
        if (binding === null || cli === null) {
            return { cli, binding };
        }
        const status: AwsStatus = { cli, binding, sign_in: await this.check(project, binding) };
        if (binding.agents !== undefined) {
            status.agents_sign_in = await this.check(project, binding.agents);
        }
        return status;
    }

    /** A binding was written or removed: what was remembered of the old one is void. */
    forget(project: string): void {
        for (const key of [...this.mismatched.keys()]) {
            if (key.startsWith(mismatch_key(project, ""))) {
                this.mismatched.delete(key);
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
        const mismatch = this.mismatched.get(mismatch_key(project, binding.profile)) ??
            this.mismatched.get(mismatch_key(project, profile));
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
}
