// The fixture kit of the plugin seam (docs/PLUGINS.md, "The public surface"), as
// `@spinner/ui/plugin-fixture`: the types a plugin's fixture part is written to, and a
// session's view as the fixture server builds one, for the tests of a plugin's UI helpers.
// It runs in Node only.
import type { SessionView } from "@spinner/protocol";

import { session, stackView, view } from "./data.ts";

export type {
    FixtureAnswer, FixturePlugin, FixtureProjectRequest, FixtureRequest,
} from "./plugins.ts";

/**
 * The view of a session without a stack, a change or a plugin's slice. `dir` is the
 * directory name, as `s17-refund`: the id before the first dash, then the slug.
 */
export function fixtureView(dir: string, title: string): SessionView {
    const dash = dir.indexOf("-");
    const id = dash === -1 ? dir : dir.slice(0, dash);
    const base = session({ id, slug: dash === -1 ? dir : dir.slice(dash + 1), title });
    return view(dir, base, stackView(id, "down"));
}
