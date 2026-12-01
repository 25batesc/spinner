// A plugin that adds nothing, for the base's tests of the seam (`plugins.ts`). A test
// spreads it, sets the one point it is about and registers it with `setUiPlugins`.
import type { UiPlugin } from "./plugins.ts";

export const EMPTY_PLUGIN: UiPlugin = {
    id: "tracker",
    enabled: () => true,
    panels: [],
    PrsSection: () => null,
    prChips: () => ({ line: [], after: [] }),
    groupChips: () => [],
    searchTerms: () => [],
    SettingsControl: () => null,
    projectChips: () => [],
    projectFacts: () => [],
};
