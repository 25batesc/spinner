// The plugin's two routes: link a ticket to a session, and remove a linked one. Linking
// reads Linear and writes `session.yaml`. It never writes the ticket.
import type {
    PluginContext,
    PluginRequest,
    PluginResponse,
    PluginRoute,
} from "@spinner/protocol";
import {
    LINEAR_NO_KEY,
    link_ticket,
    unlink_ticket,
    type LinearApi,
    type LinearSyncDeps,
} from "./sync.js";
import type { TicketStore } from "./store.js";

const BAD_TICKET = "Give a ticket id like GKA-2688, or a Linear URL.";

function link_status(error: string): 400 | 404 | 409 | 502 {
    if (error.startsWith("Give a ticket")) {
        return 400;
    }
    if (error.startsWith("Linear has no ticket") || error.startsWith("no session")) {
        return 404;
    }
    if (error.startsWith("Linear did not answer")) {
        return 502;
    }
    return 409;
}

export interface LinearRouteDeps {
    ctx: Pick<PluginContext, "enabled" | "log">;
    store: TicketStore;
    /** Linear, when the daemon has `LINEAR_API_KEY`. Undefined: linking is refused. */
    api: LinearApi | undefined;
}

async function link(deps: LinearRouteDeps, request: PluginRequest): Promise<PluginResponse> {
    const { body } = request;
    if (body === null) {
        return { status: 400, error: "body must be JSON" };
    }
    if (body !== undefined && (typeof body !== "object" || Array.isArray(body))) {
        return { status: 400, error: "body must be a JSON object" };
    }
    const ticket = body?.["ticket"];
    if (typeof ticket !== "string" || ticket.trim() === "") {
        return { status: 400, error: BAD_TICKET };
    }
    const dir = request.params["dir"] ?? "";
    if (deps.store.read(dir) === null) {
        return { status: 404, error: `no session ${dir}` };
    }
    if (deps.api === undefined) {
        return { status: 409, error: LINEAR_NO_KEY };
    }
    const sync: LinearSyncDeps = { store: deps.store, api: deps.api, log: deps.ctx.log };
    const linked = await link_ticket(sync, dir, ticket, deps.ctx.enabled());
    if ("error" in linked) {
        return { status: link_status(linked.error), error: linked.error };
    }
    return { status: 200, session: dir };
}

function unlink(deps: LinearRouteDeps, request: PluginRequest): PluginResponse {
    const dir = request.params["dir"] ?? "";
    if (deps.store.read(dir) === null) {
        return { status: 404, error: `no session ${dir}` };
    }
    const reason = unlink_ticket(deps.store, dir, request.params["identifier"] ?? "");
    if (reason !== null) {
        return { status: reason.startsWith("no session") ? 404 : 409, error: reason };
    }
    return { status: 200, session: dir };
}

export function linear_routes(deps: LinearRouteDeps): PluginRoute[] {
    return [
        {
            method: "POST",
            path: "/sessions/:dir/linear/link",
            handle: (request) => link(deps, request),
        },
        {
            method: "DELETE",
            path: "/sessions/:dir/linear/link/:identifier",
            handle: (request) => Promise.resolve(unlink(deps, request)),
        },
    ];
}
