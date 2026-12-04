// The window's zoom, for the status strip (the operator, 2026-12-03: "can get a zoom level
// indicator so i know when i press shift + and zoom in or out"). The desktop app zooms the
// whole page with ⌘+ and ⌘- and shows nothing; a browser shows its own bubble, so the
// strip says it in the desktop app only. The page cannot ask for its zoom factor, but it can
// measure it: the window's outer width is in screen points and its inner width in CSS
// pixels, and zoom is what lies between them.
import { useEffect, useState } from "react";

/** A ratio outside these is a docked inspector or a broken measure, not a zoom. */
const ZOOM_PERCENT_MIN = 25;
const ZOOM_PERCENT_MAX = 500;
/** How long the strip keeps saying a zoom that went back to 100 %. */
export const ZOOM_SHOWN_MS = 2000;

/**
 * The zoom in whole percent, or null when it cannot be told. Widths are whole pixels, so a
 * ratio within one percent of 1 is no zoom.
 */
export function zoomPercent(outerWidth: number, innerWidth: number): number | null {
    if (!(outerWidth > 0) || !(innerWidth > 0)) {
        return null;
    }
    const percent = Math.round((outerWidth / innerWidth) * 100);
    if (percent < ZOOM_PERCENT_MIN || percent > ZOOM_PERCENT_MAX) {
        return null;
    }
    return Math.abs(percent - 100) <= 1 ? 100 : percent;
}

/** What the strip says: nothing at 100 %, unless the zoom has just changed. */
export function zoomLine(percent: number | null, justChanged: boolean): string | null {
    if (percent === null || (percent === 100 && !justChanged)) {
        return null;
    }
    return `zoom ${percent} %`;
}

/**
 * The strip's zoom line in the desktop app's main window, kept current as the window
 * resizes; null in a browser and in a pop-out (`mainWindow` false).
 */
export function useZoomLine(mainWindow: boolean): string | null {
    const [percent, setPercent] = useState<number | null>(null);
    const [justChanged, setJustChanged] = useState(false);
    const measure = mainWindow && window.spinnerDesktop !== undefined;
    useEffect(() => {
        if (!measure) {
            return;
        }
        let known: number | null = zoomPercent(window.outerWidth, window.innerWidth);
        setPercent(known);
        let timer: ReturnType<typeof setTimeout> | undefined;
        // A zoom changes the inner width, so the window says `resize`.
        const read = () => {
            const next = zoomPercent(window.outerWidth, window.innerWidth);
            if (next === known) {
                return;
            }
            known = next;
            setPercent(next);
            setJustChanged(true);
            clearTimeout(timer);
            timer = setTimeout(() => setJustChanged(false), ZOOM_SHOWN_MS);
        };
        window.addEventListener("resize", read);
        return () => {
            window.removeEventListener("resize", read);
            clearTimeout(timer);
        };
    }, [measure]);
    return zoomLine(percent, justChanged);
}
