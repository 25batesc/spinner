// Mounts the routes of the plugins (docs/PLUGINS.md, "The daemon seam"). A plugin's route
// answers an error sentence or names a session; the base then answers that session's view,
// as its own routes do. The host has checked that each path is under the plugin's own
// `/sessions/:dir/<id>/`.
import type { Context, Hono } from "hono";
import type {
    ErrorResponse,
    PluginJson,
    PluginRoute,
    SessionResponse,
    SessionSummary,
    SessionView,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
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

async function answer(
    c: Context,
    deps: PluginRouteDeps,
    id: string,
    route: PluginRoute,
): Promise<Response> {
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

export function mount_plugin_routes(app: Hono, deps: PluginRouteDeps): void {
    for (const { id, route } of deps.plugins.routes()) {
        app.on(route.method, route.path, (c) => answer(c, deps, id, route));
    }
}
