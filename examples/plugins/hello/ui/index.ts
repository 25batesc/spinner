// The UI half of the example plugin (docs/PLUGINS.md, "The UI seam"). The UI's build finds
// this file as `plugins/<id>/ui/index.ts` and reads its `plugin` export. A plugin states
// the slots it fills and the base skips the others. This one fills seven:
//   panels           a dock panel of a session, with its tab label
//   mainTabs         a page of the work area, with its label and its count
//   PrsSection       a section at the top of the PRs panel
//   searchTerms      more words the sessions search finds a session by
//   SettingsSection  its own setting, under its row in Settings, Integrations
//   ProjectSection   a section of a project's page
//   ServicesSection  a section of a session's Services panel, under the base's services
// The base draws none of them while the plugin is switched off.
import type { UiPlugin } from "@spinner/ui/plugin-kit";

import { HELLO_ID } from "../protocol/hello.ts";
import { noted, searchTerms } from "./hello.ts";
import { HelloNotes } from "./HelloNotes.tsx";
import { HelloPanel } from "./HelloPanel.tsx";
import { HelloProject } from "./HelloProject.tsx";
import { HelloPrs } from "./HelloPrs.tsx";
import { HelloServices } from "./HelloServices.tsx";
import { HelloSettings } from "./HelloSettings.tsx";

export const plugin: UiPlugin = {
    // The same id as the daemon half's: the base matches the two by it.
    id: HELLO_ID,
    panels: [{
        // A panel's id is one of every panel's of the dock, the base's seven among them.
        id: "hello",
        label: "Hello",
        Panel: HelloPanel,
    }],
    mainTabs: [{
        // A tab's id is its address, `#/hello`, so it is not one of the base's pages.
        id: "hello",
        label: "Hello",
        count: (sessions) => noted(sessions).length,
        Tab: HelloNotes,
    }],
    PrsSection: HelloPrs,
    searchTerms,
    SettingsSection: HelloSettings,
    ProjectSection: HelloProject,
    ServicesSection: HelloServices,
};
