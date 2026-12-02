// The window's place as React state, kept in step with the hash of its URL (`route.ts`).
// A move writes the hash, so the browser's history and a reload both know it; a hash that
// changes under the page (the back button, a pasted link) moves the window.
import { useCallback, useEffect, useState } from "react";

import { lastOpened, type Opened } from "./opened.ts";
import { formatRoute, isLaunch, launchRoute, parseRoute, type Route } from "./route.ts";

/**
 * The place the window starts at. A launch is decided here, before the first render, from
 * the stored record alone: Home's box is never drawn on the way into the session. The
 * address takes the place in the same history entry, so Back does not return to the launch.
 */
function startRoute(opened: Opened | undefined): Route {
    const hash = window.location.hash;
    if (opened === undefined || !isLaunch(hash)) {
        return parseRoute(hash);
    }
    const start = launchRoute(lastOpened(opened));
    window.history.replaceState(null, "", formatRoute(start));
    return start;
}

/**
 * `opened` is read once, at the start. A pop-out window passes none: it has no place, and
 * its address stays as it is. `replace` moves without a new history entry: a fallback from
 * an address that names nothing must not be where Back returns to.
 */
export function useRoute(
    opened: Opened | undefined,
): [Route, (next: Route, replace?: boolean) => void] {
    const [route, setRoute] = useState<Route>(() => startRoute(opened));
    useEffect(() => {
        const sync = () => setRoute(parseRoute(window.location.hash));
        window.addEventListener("hashchange", sync);
        return () => window.removeEventListener("hashchange", sync);
    }, []);
    const go = useCallback((next: Route, replace = false) => {
        const hash = formatRoute(next);
        if (replace) {
            window.history.replaceState(null, "", hash);
        } else if (window.location.hash !== hash) {
            window.location.hash = hash;
        }
        setRoute(next);
    }, []);
    return [route, go];
}
