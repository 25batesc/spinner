// The daemon half of the Linear plugin (docs/PLUGINS.md): the `plugin` the daemon finds
// through `spinner.plugin.daemon` of this package. It owns the key `linear` of
// `session.yaml`, `integrations.linear` of `settings.yaml` and `pipeline.linear` of a
// project's `spinner.yaml`, and reads `LINEAR_API_KEY`. Without the key it makes no call
// to Linear, whatever a project's block says.
import type {
    DaemonPlugin,
    PluginBlock,
    PluginContext,
    PluginHooks,
    PluginJson,
} from "@spinner/protocol";
import { LINEAR_ID, linear_enabled, type ProjectLinear } from "../protocol/linear.js";
import { linear_client } from "./client.js";
import { linear_config } from "./config.js";
import { LINEAR_LABEL, linear_facts, linear_row } from "./integration.js";
import { linear_routes } from "./routes.js";
import { ticket_session, ticket_store } from "./store.js";
import { sync_round, type LinearApi } from "./sync.js";

const SETTINGS_KEYS = ["enabled"];

/**
 * `integrations.linear`: `{ enabled?: boolean }`. A key of another build in the file is
 * dropped so the file loads; a request that names one is refused, so a typo does not sit
 * in the file doing nothing.
 */
function check_settings(block: PluginJson, source: "file" | "request"): PluginBlock | string {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
        return "`integrations.linear` must be a mapping";
    }
    const stranger = Object.keys(block).find((key) => !SETTINGS_KEYS.includes(key));
    if (stranger !== undefined && source === "request") {
        const known = SETTINGS_KEYS.join(", ");
        return `unknown key "integrations.linear.${stranger}" (known: ${known})`;
    }
    const enabled = block["enabled"];
    if (enabled !== undefined && typeof enabled !== "boolean") {
        return "`integrations.linear.enabled` must be a boolean when given";
    }
    return enabled === undefined ? {} : { enabled };
}

function start(ctx: PluginContext, given: LinearApi | undefined): PluginHooks {
    const key = ctx.env["LINEAR_API_KEY"];
    const api = given ?? (key === undefined ? undefined : linear_client(key));
    const store = ticket_store(ctx);
    const config_of = (dir: string) => {
        const session = ctx.session(dir);
        return session === null ? undefined : linear_config(ctx.spec_block(session));
    };
    return {
        after_pr_sync: async (round) => {
            if (api !== undefined) {
                await sync_round({ store, api, log: ctx.log }, round.dirs, config_of);
            }
        },
        routes: linear_routes({ ctx, store, api }),
        integration_status: () => linear_row(linear_facts(ctx)),
        // The whole block: the UI half reads tickets, parents and linked tickets from it.
        session_view: (session) => ticket_session(session).linear,
        project_summary: (block) => {
            const config = linear_config(block);
            if (config === undefined) {
                return undefined;
            }
            const summary: ProjectLinear = { team: config.team, labels: config.labels };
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
        check_settings,
        enabled: linear_enabled,
        start: (ctx) => start(ctx, options.api),
    };
}

export const plugin: DaemonPlugin = linear_plugin();
