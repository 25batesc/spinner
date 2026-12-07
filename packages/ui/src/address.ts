// A service's address as the UI says it (docs/DESIGN.md, "Addresses"): the parts the
// preview bar keeps when it is narrow, and the words of the short name's control in the
// Services panel. Pure; `Preview.tsx` and `ShortName.tsx` draw them.
import type { StackStateName, StackView } from "@spinner/protocol";

/** An address in the parts the bar cuts between: only `middle` and `rest` give way. */
export interface AddressParts {
    /** `http://`: the first part a narrow bar leaves out. */
    scheme: string;
    /** The service's label and its dot: `web.`. */
    label: string;
    /** The session's part: `feasbot-evals.atlas`, or `s039`. */
    middle: string;
    /** `.localhost` and the port. */
    end: string;
    /** The path, the query and the fragment. */
    rest: string;
}

/**
 * The parts of a service's address, or null for any other address (the preview has gone to
 * another site): that one is shown whole and cut at its end, as a field cuts.
 */
export function addressParts(url: string): AddressParts | null {
    const match = /^(https?:\/\/)([^./:]+\.)([^/:]+)(\.localhost(?::\d+)?)(.*)$/.exec(url);
    if (match === null) {
        return null;
    }
    const [, scheme = "", label = "", middle = "", end = "", rest = ""] = match;
    return { scheme, label, middle, end, rest };
}

/** The bar's tooltip: the whole address, and the page's title under it when it has one. */
export function addressTitle(url: string, title: string): string {
    return title === "" ? url : `${url}\n${title}`;
}

/** Why the short name cannot change now, as one sentence, or null when it can. */
export function shortNameOff(state: StackStateName): string | null {
    if (state !== "up" && state !== "starting") {
        return null;
    }
    const word = state === "up" ? "up" : "spinning up";
    return `The stack is ${word} and its addresses carry the name: spin it down to change it.`;
}

/** What the control says beside the field while nothing is refused. */
export function shortNameLine(
    shortName: string | undefined,
    stack: Pick<StackView, "services" | "shown_address">,
): string {
    const hosted = stack.services.find((service) => service.host !== null);
    if (shortName === undefined) {
        return "Given from the title at the first spin up.";
    }
    if (hosted?.host == null) {
        return "";
    }
    const other = hosted.other_hosts?.[0];
    if (stack.shown_address === "id") {
        return other === undefined
            ? "The addresses use the session's id."
            : `The addresses use the session's id; ${other} answers too.`;
    }
    return `In the addresses: ${hosted.host}`;
}

/** The tooltip of a service's address in the Services panel: the other name it answers on. */
export function otherAddressTitle(other: readonly string[] | undefined): string | undefined {
    return other === undefined || other.length === 0
        ? undefined
        : `Also answers at ${other.join(" and ")}`;
}
