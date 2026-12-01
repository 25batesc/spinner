// The UI half of the Linear plugin (docs/PLUGINS.md, "The UI seam"): what it puts in each
// slot the base draws. The base finds this file at build time and names nothing in it.
import type { UiPlugin } from "@spinner/ui/src/plugins.ts";

import { LINEAR_ID } from "../protocol/linear.ts";
import { LinearSwitch } from "./LinearSwitch.tsx";
import { SessionTickets } from "./SessionTickets.tsx";
import {
    TICKET_ICON, groupChips, linearSwitchOn, prChips, projectChips, projectFacts, searchTerms,
} from "./tickets.ts";
import { TicketsPane } from "./TicketsPane.tsx";

export const plugin: UiPlugin = {
    id: LINEAR_ID,
    enabled: linearSwitchOn,
    panels: [{
        id: "tickets",
        label: "Tickets",
        railLabel: "Linear tickets",
        icon: TICKET_ICON,
        Panel: TicketsPane,
    }],
    PrsSection: SessionTickets,
    prChips,
    groupChips,
    searchTerms,
    SettingsControl: LinearSwitch,
    projectChips,
    projectFacts,
};
