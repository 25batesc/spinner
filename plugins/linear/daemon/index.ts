// The daemon half of the Linear plugin (docs/PLUGINS.md): the `plugin` the daemon finds
// through `spinner.plugin.daemon` of this package. It owns the key `linear` of
// `session.yaml` and `pipeline.linear` of a project's `spinner.yaml`, and reads
// `LINEAR_API_KEY`. Without the key it makes no call to Linear, whatever a project's block
// says. Its switch, `integrations.linear.enabled`, is the base's: no hook below is called
// while it is off.
import type { DaemonPlugin, PluginContext, PluginHooks } from "@spinner/protocol";
import {
    LINEAR_ID, linear_mapping_line, type ProjectLinear,
} from "../protocol/linear.js";
import { linear_client } from "./client.js";
import { linear_config } from "./config.js";
import { LINEAR_LABEL, linear_facts, linear_status } from "./integration.js";
import { release_round } from "./release.js";
import { linear_routes } from "./routes.js";
import { ticket_session, ticket_store } from "./store.js";
import { sync_round, type LinearApi } from "./sync.js";

/** Sentences about a spec that one daemon says once. A spec has one, so few are enough. */
const SPEC_NOTES_MAX = 100;

function start(ctx: PluginContext, given: LinearApi | undefined): PluginHooks {
    const key = ctx.env["LINEAR_API_KEY"];
    const api = given ?? (key === undefined ? undefined : linear_client(key));
    const store = ticket_store(ctx);
    const said = new Set<string>();
    // The spec is read at every round; what it has to say about itself is logged once.
    const note = (line: string): void => {
        if (!said.has(line) && said.size < SPEC_NOTES_MAX) {
            said.add(line);
            ctx.log(line);
        }
    };
    const config_of = (dir: string) => {
        const session = ctx.session(dir);
        return session === null ? undefined : linear_config(ctx.spec_block(session), note);
    };
    return {
        after_pr_sync: async (round) => {
            if (api === undefined) {
                return;
            }
            const deps = { store, api, log: ctx.log };
            // The releases first: a ticket found in production is moved by the sync below.
            const release = { ...deps, gh: round.gh, waiting: ctx.store, now: () => new Date() };
            await release_round(release, round.dirs, config_of);
            await sync_round(deps, round.dirs, config_of);
        },
        routes: linear_routes({ log: ctx.log, store, api }),
        integration_status: () => linear_status(linear_facts(ctx)),
        // The whole block: the UI half reads tickets, parents and linked tickets from it.
        session_view: (session) => ticket_session(session).linear,
        project_summary: (block) => {
            const config = linear_config(block);
            if (config === undefined) {
                return undefined;
            }
            const summary: ProjectLinear = {
                team: config.team, labels: config.labels, mapping: linear_mapping_line(config),
            };
            return summary;
        },
    };
}

/** The plugin. A test passes its own `LinearApi`; the daemon's is made from the key. */
export function linear_plugin(options: { api?: LinearApi } = {}): DaemonPlugin {
    return {
        id: LINEAR_ID,
        label: LINEAR_LABEL,
        env: ["LINEAR_API_KEY"],
        start: (ctx) => start(ctx, options.api),
    };
}

export const plugin: DaemonPlugin = linear_plugin();
