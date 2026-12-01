// The spending-limit choices the operator sees. The daemon owns the rule; this file only
// names the amounts and the sentences the buttons and the card share.
import type { Session } from "@spinner/protocol";
import { SPEND_WARN_RATIO } from "@spinner/protocol";

import { formatUsd } from "./costs.ts";

/** The composer's placeholder while the session is paused at the limit. */
export const PAUSE_PLACEHOLDER = "Paused at the spending limit";

export function spendPaused(session: Session): boolean {
    return session.paused?.reason === "spend";
}

/** The larger of 25% of the limit and 5 USD, added to the limit and rounded to a dollar. */
export function raiseTo(limitUsd: number): number {
    const step = Math.max(limitUsd * 0.25, 5);
    return Math.round(limitUsd + step);
}

export function pauseSentence(costUsd: number, limitUsd: number): string {
    return `Paused at its spending limit: ${formatUsd(costUsd)} of ${formatUsd(limitUsd)}.`;
}

/** Line 3 while paused, in place of the plain cost. */
export function pausedCost(costUsd: number, limitUsd: number): string {
    return `paused · ${formatUsd(costUsd)} / ${formatUsd(limitUsd)}`;
}

/** True at 80% of the limit and below it. At the limit the pause line replaces this. */
export function atSpendWarn(costUsd: number, limitUsd: number | null | undefined): boolean {
    if (limitUsd === null || limitUsd === undefined || limitUsd <= 0) {
        return false;
    }
    return costUsd >= limitUsd * SPEND_WARN_RATIO && costUsd < limitUsd;
}
