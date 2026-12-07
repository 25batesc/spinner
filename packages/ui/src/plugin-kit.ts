// The UI kit of the plugin seam (docs/PLUGINS.md, "The public surface"): everything a
// plugin's UI half may import from the base UI, as `@spinner/ui/plugin-kit`. The package's
// `exports` map names this file and the fixture kit and nothing else, so no other module
// of the UI is reachable from a plugin. A name leaves this file only with a new
// `PLUGIN_API_VERSION`; a name can be added at any time. Each one is here because a plugin
// uses it: the types of the seam, the row a setting is drawn in, the words the base uses
// for the state of a change, and the calls to the daemon.
import type { IntegrationView, Job, PluginBlock, PluginJson } from "@spinner/protocol";

import { approvalAnchor } from "./approval.ts";
import { postAction, postAgent, sendJson } from "./events-client.ts";
import { fetchIntegrations, pluginProjectCall } from "./remote.ts";

export { changeStatus, type ChangeStatus } from "./changes.ts";
export { fetchProjects } from "./events-client.ts";
export type {
    UiChip, UiMainTab, UiMainTabProps, UiPanel, UiPanelProps, UiPlugin, UiProjectSectionProps,
    UiServicesSectionProps, UiSettingsProps,
} from "./plugins.ts";
export { SettingRow } from "./SettingRow.tsx";
export { StateMark } from "./StateMark.tsx";

function routePath(id: string, dir: string, rest: string): string {
    return `/sessions/${dir}/${id}/${rest}`;
}

/**
 * `POST /sessions/:dir/<id>/<rest>`: a route of the plugin's own daemon half. It resolves
 * when the daemon accepted it; the session's new view arrives on the event stream. It
 * rejects with the daemon's sentence. The request is made as the base makes its own, so
 * it carries what the daemon asks of every request, and a write the daemon accepted counts
 * as a change he made in the session: its row rises in the sessions list.
 */
export function pluginPost(
    id: string,
    dir: string,
    rest: string,
    body: PluginBlock,
): Promise<void> {
    return postAgent(routePath(id, dir, rest), body);
}

/** `DELETE /sessions/:dir/<id>/<rest>`, as `pluginPost`. */
export function pluginDelete(id: string, dir: string, rest: string): Promise<void> {
    return sendJson("DELETE", routePath(id, dir, rest));
}

/**
 * The plugin's row of `GET /integrations`: its switch as the daemon read it, and the state
 * and the line its daemon half answered. Undefined when the daemon does not list it.
 */
export async function fetchIntegration(
    id: string,
    signal: AbortSignal,
): Promise<IntegrationView | undefined> {
    return (await fetchIntegrations(signal)).find((row) => row.id === id);
}

function projectRoutePath(id: string, name: string, rest: string): string {
    return `/projects/${encodeURIComponent(name)}/${id}/${rest}`;
}

/** `GET /projects/:name/<id>/<rest>`: a project route of the plugin's own daemon half. */
export function pluginProjectGet(
    id: string,
    name: string,
    rest: string,
    signal?: AbortSignal,
): Promise<PluginJson> {
    return pluginProjectCall("GET", projectRoutePath(id, name, rest), undefined, signal);
}

/** `POST /projects/:name/<id>/<rest>`. It answers the plugin's JSON or rejects with a sentence. */
export function pluginProjectPost(
    id: string,
    name: string,
    rest: string,
    body: PluginBlock,
): Promise<PluginJson> {
    return pluginProjectCall("POST", projectRoutePath(id, name, rest), body);
}

/** `DELETE /projects/:name/<id>/<rest>`, as `pluginProjectPost`. */
export function pluginProjectDelete(id: string, name: string, rest: string): Promise<PluginJson> {
    return pluginProjectCall("DELETE", projectRoutePath(id, name, rest));
}

/**
 * Starts the fix of a line of the project's check as the base's `fix` job, for example
 * `<id>.<line>` of the plugin's own `project_checks`. The job arrives on the event stream.
 */
export function startCheckFix(name: string, line: string): Promise<Job> {
    return postAction(`/projects/${encodeURIComponent(name)}/check/${line}/fix`);
}

/**
 * Brings the operator to the base's card of an approval on the page he is on: the card is
 * scrolled into view and takes the focus. A plugin draws no approval of its own; its
 * `Review` button calls this. False when the page has no card for the id.
 */
export function reviewApproval(id: string): boolean {
    const card = document.getElementById(approvalAnchor(id));
    if (card === null) {
        return false;
    }
    card.scrollIntoView({ block: "center" });
    card.focus();
    return true;
}
