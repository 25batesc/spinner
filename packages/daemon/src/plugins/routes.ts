// Mounts the routes of the plugins (docs/PLUGINS.md, "The daemon seam"). A plugin's route
// answers an error sentence or names a session; the base then answers that session's view,
// as its own routes do. The host has checked that each path is under the plugin's own
// `/sessions/:dir/<id>/`. A route of a plugin that is switched off answers 409 and a
// sentence; the plugin is not called. A project route (`/projects/:name/<id>/`) answers the
// plugin's own JSON, and 404 while the plugin is off. `POST /sessions/:dir/bash-guard` is
// the base's: the pi extension asks it about a command a plugin's trigger matched.
// `POST /sessions/:dir/plugin-tool` is the base's too: the extension calls it for a tool a
// plugin gave the session's agents.
import type { Context, Hono } from "hono";
import type {
    BashGuardResponse,
    ErrorResponse,
    PluginJson,
    PluginProjectRoute,
    PluginRoute,
    PluginToolResponse,
    SessionResponse,
    SessionSummary,
    SessionView,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { ProjectRefusal, find_project } from "../projects.js";
import { find_session } from "../store/session-store.js";
import type { PluginHost } from "./host.js";

export interface PluginRouteDeps {
    home: SpinnerHome;
    plugins: PluginHost;
    /** Called before the answer, so the view carries what the route just wrote. */
    refresh: (dir: string) => Promise<void>;
    view: (summary: SessionSummary) => SessionView;
    log: (line: string) => void;
}

function error_body(error: string): ErrorResponse {
    return { error };
}

/** The JSON body; undefined without one, null for a body that is not JSON. */
async function json_body(c: Context): Promise<PluginJson | undefined> {
    const text = await c.req.text();
    if (text.trim().length === 0) {
        return undefined;
    }
    try {
        // SAFETY: `JSON.parse` answers JSON or throws.
        return JSON.parse(text) as PluginJson;
    } catch {
        return null;
    }
}

interface Mounted {
    id: string;
    label: string;
    route: PluginRoute;
}

async function answer(c: Context, deps: PluginRouteDeps, mounted: Mounted): Promise<Response> {
    const { id, label, route } = mounted;
    // The switch is read on each request: a plugin that is off is not called.
    if (!deps.plugins.is_on(id)) {
        return c.json(error_body(`${label} is off. Turn it on in Settings › Integrations.`), 409);
    }
    const request = { params: c.req.param(), body: await json_body(c) };
    let response: Awaited<ReturnType<PluginRoute["handle"]>>;
    try {
        response = await route.handle(request);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deps.log(`plugin ${id}: ${route.method} ${route.path}: ${message}`);
        return c.json(error_body(`The ${id} plugin failed: ${message}`), 500);
    }
    if ("error" in response) {
        return c.json(error_body(response.error), response.status);
    }
    await deps.refresh(response.session);
    const fresh = find_session(deps.home, response.session);
    if (fresh === null) {
        return c.json(error_body(`no session ${response.session}`), 404);
    }
    const body: SessionResponse = { session: deps.view(fresh) };
    return c.json(body);
}

/** A project route: 404 while its plugin is off and for an unknown project. */
async function answer_project(
    c: Context,
    deps: PluginRouteDeps,
    id: string,
    route: PluginProjectRoute,
): Promise<Response> {
    if (!deps.plugins.is_on(id)) {
        return c.json(error_body(`no route ${c.req.path}`), 404);
    }
    const params = c.req.param();
    let project: { name: string; path: string };
    try {
        project = find_project(deps.home, params["name"] ?? "", deps.log);
    } catch (error) {
        const status = error instanceof ProjectRefusal ? error.status : 400;
        return c.json(error_body(error instanceof Error ? error.message : String(error)), status);
    }
    const body = route.method === "GET" ? undefined : await json_body(c);
    try {
        const response = await route.handle({
            project: { name: project.name, path: project.path }, params, body,
        });
        if ("error" in response) {
            return c.json(error_body(response.error), response.status);
        }
        // The body is the plugin's own JSON, written as text: `c.json` would have the
        // compiler walk the whole recursive type.
        return c.body(JSON.stringify(response.body), 200, { "content-type": "application/json" });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deps.log(`plugin ${id}: ${route.method} ${route.path}: ${message}`);
        return c.json(error_body(`The ${id} plugin failed: ${message}`), 500);
    }
}

/** `POST /sessions/:dir/bash-guard`: the plugins' verdict on one command of an agent. */
async function answer_bash_guard(c: Context, deps: PluginRouteDeps): Promise<Response> {
    const session = find_session(deps.home, c.req.param("dir") ?? "");
    if (session === null) {
        return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
    }
    const sent = await json_body(c);
    const command = typeof sent === "object" && sent !== null && !Array.isArray(sent)
        ? sent["command"]
        : undefined;
    if (typeof command !== "string") {
        return c.json(error_body("`command` is required: the command as text"), 400);
    }
    const refuse = deps.plugins.bash_guard(session, command);
    const body: BashGuardResponse = refuse === null ? {} : { refuse };
    return c.json(body);
}

/** `POST /sessions/:dir/plugin-tool`: one call of a plugin's tool by an agent. */
async function answer_tool(c: Context, deps: PluginRouteDeps): Promise<Response> {
    const session = find_session(deps.home, c.req.param("dir") ?? "");
    if (session === null) {
        return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
    }
    const sent = await json_body(c);
    const block = typeof sent === "object" && sent !== null && !Array.isArray(sent) ? sent : {};
    const { tool, agent, args } = block;
    if (typeof tool !== "string" || typeof agent !== "string") {
        return c.json(error_body("`tool` and `agent` are required"), 400);
    }
    const given = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
    const body: PluginToolResponse =
        await deps.plugins.run_tool(session, { tool, agent, args: given });
    return c.json(body);
}

export function mount_plugin_routes(app: Hono, deps: PluginRouteDeps): void {
    for (const mounted of deps.plugins.routes()) {
        const { route } = mounted;
        app.on(route.method, route.path, (c) => answer(c, deps, mounted));
    }
    for (const { id, route } of deps.plugins.project_routes()) {
        app.on(route.method, route.path, (c) => answer_project(c, deps, id, route));
    }
    app.post("/sessions/:dir/bash-guard", (c) => answer_bash_guard(c, deps));
    app.post("/sessions/:dir/plugin-tool", (c) => answer_tool(c, deps));
}
