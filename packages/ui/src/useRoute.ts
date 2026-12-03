// The window's place as React state, kept in step with the hash of its URL (`route.ts`).
// A move writes the hash, so the browser's history and a reload both know it; a hash that
// changes under the page (the back button, a pasted link) moves the window.
import { useCallback, useEffect, useState } from "react";

import { loadLastSession } from "./last-session.ts";
import { formatRoute, isLaunch, launchRoute, parseRoute, type Route } from "./route.ts";
import { storageOrUndefined } from "./useDock.ts";

/**
 * The place the window starts at. A launch is decided here, before the first render, from
 * the stored value alone: Home's box is never drawn on the way into the session. The
 * address takes the place in the same history entry, so Back does not return to the launch.
 */
function startRoute(launches: boolean): Route {
    const hash = window.location.hash;
    if (!launches || !isLaunch(hash)) {
        return parseRoute(hash);
    }
    const start = launchRoute(loadLastSession(storageOrUndefined())?.dir);
    window.history.replaceState(null, "", formatRoute(start));
    return start;
}

/**
 * `launches` is false for a pop-out window: it has no place, and its address stays as it
 * is. `replace` moves without a new history entry: a fallback from an address that names
 * nothing must not be where Back returns to.
 */
export function useRoute(launches: boolean): [Route, (next: Route, replace?: boolean) => void] {
    const [route, setRoute] = useState<Route>(() => startRoute(launches));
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
