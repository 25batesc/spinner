// The UI half of the Linear plugin (docs/PLUGINS.md, "The UI seam"): what it puts in each
// slot the base draws. The base finds this file at build time and names nothing in it. The
// row in Settings and its switch are the base's; the plugin has no setting of its own.
import type { UiPlugin } from "@spinner/ui/plugin-kit";

import { LINEAR_ID } from "../protocol/linear.ts";
import { SessionTickets } from "./SessionTickets.tsx";
import {
    groupChips, openTicketCount, prChips, projectChips, projectFacts, searchTerms,
} from "./tickets.ts";
import { TicketsPane } from "./TicketsPane.tsx";

export const plugin: UiPlugin = {
    id: LINEAR_ID,
    // Every ticket across the sessions is about the app, not about one session: a page
    // of the work area, and no dock panel.
    mainTabs: [{ id: "tickets", label: "Tickets", count: openTicketCount, Tab: TicketsPane }],
    PrsSection: SessionTickets,
    prChips,
    groupChips,
    searchTerms,
    projectChips,
    projectFacts,
};
