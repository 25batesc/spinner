// The Skills routes (docs/DAEMON_API.md "Skills"), behind the gate like every route. A read
// answers with what is on disk now; nothing is cached, so the list follows a change made in
// a terminal. A refusal is a 4xx with one sentence the page shows. Three calls are jobs,
// because they wait on git or on pi: a source's refresh and a package's install and remove.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { Context, Hono } from "hono";
import type {
    ErrorResponse, JobResponse, SkillAddRequest, SkillAddResponse, SkillRemoveResponse,
    SkillsChangedResponse, SkillSourcesResponse, SkillsResponse,
} from "@spinner/protocol";
import { SKILL_SOURCES_DEFAULT, SKILL_SOURCES_MAX } from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import { reveal_in_file_manager, type FileHooks } from "../files/routes.js";
import type { SpinnerHome } from "../home.js";
import type { JobRunner, JobWork } from "../jobs/jobs.js";
import { read_settings, write_settings, type SettingsPlugin } from "../settings.js";
import {
    find_skill, read_skill_file_text, remove_skill, skill_detail, switch_skill,
} from "./actions.js";
import { discover_skills, skill_places, type SkillPlaces } from "./discover.js";
import {
    checked_package_source, configured_package_source, list_packages, run_pi_package,
} from "./packages.js";
import { backup_path, SkillRefusal } from "./pi-settings.js";
import { SkillUsageLedger } from "./usage.js";
import {
    add_source_skill, CLONE_BOUNDS, find_source, forget_source, list_source_skills,
    normalize_source, origin_differs, refresh_source, review_source_skill, source_file_text,
    source_id, source_of, with_updates,
    type CloneBounds,
} from "./sources.js";

export interface SkillRouteDeps {
    home: SpinnerHome;
    jobs: JobRunner;
    bus: EventBus;
    /** The pi executable, for a package's install and remove. */
    pi: () => string;
    /** pi's config directory and the operator's home; the daemon's environment when absent. */
    places?: SkillPlaces | undefined;
    /** The operator's home directory when `places` is absent; the system's when absent too. */
    user_home?: string | undefined;
    files?: FileHooks | undefined;
    settings_plugins?: readonly SettingsPlugin[] | undefined;
    /** The ledger of uses; one over the home, fed by nothing, when absent (a route test). */
    usage?: SkillUsageLedger | undefined;
    /** A test passes small bounds for a clone and a short one for pi. */
    clone_bounds?: CloneBounds | undefined;
    pi_ms_max?: number | undefined;
}

function error_body(error: string): ErrorResponse {
    return { error };
}

function sentence(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function body_of(c: Context): Promise<Record<string, unknown>> {
    const parsed: unknown = await c.req.json().catch(() => null);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new SkillRefusal("The request body must be a JSON object.", 400);
    }
    return parsed as Record<string, unknown>;
}

export function mount_skill_routes(app: Hono, deps: SkillRouteDeps): void {
    const places = (): SkillPlaces =>
        deps.places ?? skill_places(deps.home, process.env, deps.user_home ?? homedir());
    const answered = async (
        c: Context, answer: () => Response | Promise<Response>,
    ): Promise<Response> => {
        try {
            return await answer();
        } catch (error) {
            const status = error instanceof SkillRefusal ? error.status : 500;
            return c.json(error_body(sentence(error)), status);
        }
    };
    const source_urls = (): string[] =>
        read_settings(deps.home, deps.settings_plugins).settings.skill_sources
        ?? [...SKILL_SOURCES_DEFAULT];
    const save_sources = (urls: string[]): void => {
        const { settings } = read_settings(deps.home, deps.settings_plugins);
        const written = write_settings(
            deps.home, { ...settings, skill_sources: urls }, deps.settings_plugins,
        );
        if (typeof written === "string") {
            throw new SkillRefusal(written, 400);
        }
        deps.bus.publish({
            type: "settings", ts: new Date().toISOString(), session: null,
            settings: written.settings,
        });
    };
    const sources = (): SkillSourcesResponse => ({
        sources: source_urls().map((url) => source_of(places(), url)),
    });
    const job = (c: Context, work: JobWork): Response => {
        try {
            const body: JobResponse = { job: deps.jobs.start("skills", null, work) };
            return c.json(body, 202);
        } catch (error) {
            return c.json(error_body(sentence(error)), 409);
        }
    };
    // The list as every route answers it: with what each skill's source has new.
    const usage = deps.usage ?? new SkillUsageLedger(deps.home, { places });
    const listed = (): SkillsResponse => {
        const here = places();
        return usage.with_usage(with_updates(here, source_urls(), discover_skills(here)));
    };
    const changed = (backup: string | null): SkillsChangedResponse => ({
        skills: listed(),
        backup,
    });

    app.get("/skills", (c) => answered(c, () => c.json(listed())));

    app.get("/skills/usage", (c) =>
        answered(c, () => c.json(usage.detail(deps.home, c.req.query("dir") ?? ""))),
    );

    app.get("/skills/installed/:id", (c) =>
        answered(c, () => {
            const here = places();
            const urls = source_urls();
            const discovery = discover_skills(here);
            const detail = skill_detail(
                discovery, c.req.param("id"), (found) => origin_differs(here, urls, found),
            );
            const skill = usage.with_usage(with_updates(here, urls, discovery)).skills
                .find((entry) => entry.id === detail.skill.id);
            return c.json({ ...detail, skill: skill ?? detail.skill });
        }),
    );

    app.get("/skills/installed/:id/file", (c) =>
        answered(c, () => {
            const { skill } = find_skill(discover_skills(places()), c.req.param("id"));
            return c.json(read_skill_file_text(skill.path, c.req.query("path") ?? ""));
        }),
    );

    app.post("/skills/installed/:id/switch", (c) =>
        answered(c, async () => {
            const on = (await body_of(c))["on"];
            if (typeof on !== "boolean") {
                throw new SkillRefusal("`on` must be true or false.", 400);
            }
            const discovery = discover_skills(places());
            await switch_skill(discovery, c.req.param("id"), on);
            const backup = backup_path(discovery.settings.path);
            return c.json(changed(existsSync(backup) ? backup : null));
        }),
    );

    app.post("/skills/installed/:id/remove", (c) =>
        answered(c, () => {
            const { moved_to } = remove_skill(places(), c.req.param("id"));
            const answer: SkillRemoveResponse = { skills: listed(), moved_to };
            return c.json(answer);
        }),
    );

    app.post("/skills/installed/:id/reveal", (c) =>
        answered(c, async () => {
            const { skill } = find_skill(discover_skills(places()), c.req.param("id"));
            await (deps.files?.reveal ?? reveal_in_file_manager)(skill.file);
            return c.json({ ok: true });
        }),
    );

    app.get("/skills/sources", (c) => answered(c, () => c.json(sources())));

    app.post("/skills/sources", (c) =>
        answered(c, async () => {
            const input = (await body_of(c))["url"];
            const url = normalize_source(typeof input === "string" ? input : "");
            const urls = source_urls();
            if (urls.includes(url)) {
                throw new SkillRefusal(`${url} is in the list already.`);
            }
            if (urls.length >= SKILL_SOURCES_MAX) {
                throw new SkillRefusal(`The list holds at most ${SKILL_SOURCES_MAX} sources.`);
            }
            save_sources([...urls, url]);
            return c.json(sources());
        }),
    );

    app.delete("/skills/sources/:id", (c) =>
        answered(c, () => {
            const id = c.req.param("id");
            const urls = source_urls();
            find_source(places(), urls, id);
            save_sources(urls.filter((url) => source_id(url) !== id));
            forget_source(places(), id);
            return c.json(sources());
        }),
    );

    app.post("/skills/sources/:id/refresh", (c) =>
        answered(c, () => {
            const here = places();
            const source = find_source(here, source_urls(), c.req.param("id"));
            return job(c, (log) =>
                refresh_source(here, source, log, deps.clone_bounds ?? CLONE_BOUNDS));
        }),
    );

    app.get("/skills/sources/:id/skills", (c) =>
        answered(c, () => {
            const here = places();
            const source = find_source(here, source_urls(), c.req.param("id"));
            return c.json(list_source_skills(here, source));
        }),
    );

    app.get("/skills/sources/:id/review", (c) =>
        answered(c, () => {
            const here = places();
            const source = find_source(here, source_urls(), c.req.param("id"));
            const path = c.req.query("path") ?? "";
            return c.json(review_source_skill(here, source, path).response);
        }),
    );

    app.get("/skills/sources/:id/file", (c) =>
        answered(c, () => {
            const here = places();
            const source = find_source(here, source_urls(), c.req.param("id"));
            const skill = c.req.query("skill") ?? "";
            return c.json(source_file_text(here, source, skill, c.req.query("path") ?? ""));
        }),
    );

    app.post("/skills/sources/:id/add", (c) =>
        answered(c, async () => {
            const here = places();
            const source = find_source(here, source_urls(), c.req.param("id"));
            const body = await body_of(c);
            const { path, commit, read } = body;
            if (typeof path !== "string" || typeof commit !== "string") {
                throw new SkillRefusal("`path` and `commit` are required.", 400);
            }
            const { replace, name } = body;
            const ids = replace === undefined ? [] : replace;
            if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
                throw new SkillRefusal("`replace` must be a list of skill ids.", 400);
            }
            if (name !== undefined && typeof name !== "string") {
                throw new SkillRefusal("`name` must be a string.", 400);
            }
            const request: SkillAddRequest = {
                path, commit, read: read === true, replace: ids,
                ...(name === undefined ? {} : { name }),
            };
            const done = add_source_skill(here, source, request);
            const answer: SkillAddResponse = { ...changed(null), ...done };
            return c.json(answer);
        }),
    );

    app.get("/skills/packages", (c) => answered(c, () => c.json(list_packages(places()))));

    app.post("/skills/packages/install", (c) =>
        answered(c, async () => {
            const body = await body_of(c);
            const source = checked_package_source(body["source"]);
            if (body["understood"] !== true) {
                throw new SkillRefusal(
                    "A package can carry extensions, which are code that runs inside pi. "
                    + "Say that you know, then install.",
                    400,
                );
            }
            const here = places();
            const pi = deps.pi();
            return job(c, (log) =>
                run_pi_package(pi, "install", source, here, log, deps.pi_ms_max));
        }),
    );

    app.post("/skills/packages/remove", (c) =>
        answered(c, async () => {
            const here = places();
            const source = configured_package_source(here, (await body_of(c))["source"]);
            const pi = deps.pi();
            return job(c, (log) =>
                run_pi_package(pi, "remove", source, here, log, deps.pi_ms_max));
        }),
    );
}
