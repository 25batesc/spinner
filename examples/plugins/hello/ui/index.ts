// The UI half of the example plugin (docs/PLUGINS.md, "The UI seam"). The UI's build finds
// this file as `plugins/<id>/ui/index.ts` and reads its `plugin` export. A plugin states
// the slots it fills and the base skips the others. This one fills four:
//   panels           a dock panel, with its tab label and its rail icon
//   PrsSection       a section at the top of the PRs panel
//   searchTerms      more words the sessions search finds a session by
//   SettingsSection  its own setting, under its row in Settings, Integrations
// The base draws none of them while the plugin is switched off.
import type { UiPlugin } from "@spinner/ui/plugin-kit";

import { HELLO_ID } from "../protocol/hello.ts";
import { HELLO_ICON, searchTerms } from "./hello.ts";
import { HelloPanel } from "./HelloPanel.tsx";
import { HelloPrs } from "./HelloPrs.tsx";
import { HelloSettings } from "./HelloSettings.tsx";

export const plugin: UiPlugin = {
    // The same id as the daemon half's: the base matches the two by it.
    id: HELLO_ID,
    panels: [{
        // A panel's id is one of every panel's of the app, the base's nine among them.
        id: "hello",
        label: "Hello",
        railLabel: "Hello notes",
        icon: HELLO_ICON,
        Panel: HelloPanel,
    }],
    PrsSection: HelloPrs,
    searchTerms,
    SettingsSection: HelloSettings,
};
