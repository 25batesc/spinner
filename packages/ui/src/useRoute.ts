// The window's place as React state, kept in step with the hash of its URL (`route.ts`).
// A move writes the hash, so the browser's history and a reload both know it; a hash that
// changes under the page (the back button, a pasted link) moves the window.
import { useCallback, useEffect, useState } from "react";

import { formatRoute, parseRoute, type Route } from "./route.ts";

export function useRoute(): [Route, (next: Route) => void] {
    const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
    useEffect(() => {
        const sync = () => setRoute(parseRoute(window.location.hash));
        window.addEventListener("hashchange", sync);
        return () => window.removeEventListener("hashchange", sync);
    }, []);
    const go = useCallback((next: Route) => {
        const hash = formatRoute(next);
        if (window.location.hash !== hash) {
            window.location.hash = hash;
        }
        setRoute(next);
    }, []);
    return [route, go];
}
