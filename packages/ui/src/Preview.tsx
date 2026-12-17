// The only component that knows how a preview is shown, and the only file that talks to the
// desktop bridge (`window.spinnerDesktop`, typed in `@spinner/protocol`'s `desktop-bridge.ts`).
// In a browser it is an iframe. In the desktop app the preview is a native top-level view that
// the main process positions over an empty box rendered here; this file measures the box and
// sends the rectangle. Nothing else in the UI changes.
import {
    useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent,
} from "react";

import { addressParts, addressTitle } from "./address.ts";
import { DOCK_LAYOUT_EVENT } from "./dock-drag.ts";
import type {
    Comment,
    FindResult,
    PaneName,
    PoppedPane,
    PreviewCapture,
    PreviewKey,
    PreviewNavigation,
    PreviewRect,
    SpinnerDesktop,
    ZoomDirection,
} from "@spinner/protocol";

import { Icon, IconButton } from "./PaneHead.tsx";
import { firstAddress, isSignInAddress, type SignInOpen } from "./preview-login.ts";
import { PreviewComment } from "./PreviewComment.tsx";

export interface PreviewProps {
    /** `<session dir>/<service name>` from `preview_key`: the desktop keeps one view per key. */
    previewKey: PreviewKey;
    url: string;
    title: string;
    /** The service's `preview: top-level` flag: its login lives in cookies, a frame logs it out. */
    topLevel: boolean;
    /**
     * Give the frame the keyboard focus when it mounts, so a page with its own keys (the diff
     * viewer's `j`, `k`, `[`, `]`) gets them without a click. Browser path only: a native view
     * takes focus on its own.
     */
    focus?: boolean | undefined;
    /** What comment mode needs (s054); absent where a preview takes no comments. */
    comments?: PreviewComments | undefined;
    /**
     * False while the panel is behind another tab, collapsed, or covered by a maximized
     * group. The desktop hides the native view; the iframe stays mounted so a move does
     * not reload it.
     */
    shown?: boolean | undefined;
    /** What a service with a `login` whose account is entered adds; absent for any other. */
    login?: PreviewLoginProps | undefined;
}

/** Signing a preview in. The pane asks the daemon; the preview only loads what it is given. */
export interface PreviewLoginProps {
    /**
     * A sign-in address to load once, in place of `url`. The address dies with its first
     * load, so `url` stays what the bar shows, what a reload loads and what the desktop
     * keeps for the view.
     */
    signIn: SignInOpen | undefined;
    /** The preview handed the address to its frame or view. */
    onUsed: (seq: number) => void;
    /**
     * `Sign in again`, with the address the preview is at. Absent where the preview cannot
     * hold a login (a frame of an app that needs a top-level page).
     */
    onAgain: ((current: string) => void) | undefined;
    /** A browser tab opens the app directly when automatic sign-in is off. */
    tabAddress: ((current: string) => Promise<string>) | undefined;
}

/**
 * Opens `address` in a tab. With `signedIn`, the tab opens at once (a browser blocks one
 * opened after a wait) and goes to the sign-in address when the daemon answered it, or to
 * `address` when it refused.
 */
function openTab(address: string, signedIn: PreviewLoginProps["tabAddress"] | undefined): void {
    if (signedIn === undefined) {
        window.open(address, "_blank", "noreferrer");
        return;
    }
    const tab = window.open("about:blank", "_blank");
    if (tab === null) {
        return;
    }
    tab.opener = null;
    signedIn(address).then(
        (url) => tab.location.replace(url),
        () => tab.location.replace(address),
    );
}

/** The session facts comment mode needs: who can get a comment, and the open pins. */
export interface PreviewComments {
    dir: string;
    service: string;
    agents: string[];
    comments: Comment[];
}

/** Rounds a DOM rectangle to the integer CSS pixels a native view can be placed at. */
export function previewRect(rect: {
    left: number;
    top: number;
    width: number;
    height: number;
}): PreviewRect {
    return {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
    };
}

/** What a pane pop-out needs: the route for a browser window, the preview key for the bridge. */
export interface PopOutRequest {
    pane: PaneName;
    session: string | undefined;
    /** The preview the previews pane shows, if any; the desktop app pops out that view. */
    preview?: { key: PreviewKey; url: string } | undefined;
}

/** A popped-out pane. `dock` closes its window; `onDocked` fires once, for either close path. */
export interface PoppedOut {
    dock(): void;
}

/** The URL that renders one pane alone, with the same data flow as the main window. */
export function paneRoute(pane: PopOutRequest["pane"], session: string | undefined): string {
    const params = new URLSearchParams({ pane });
    if (session !== undefined) {
        params.set("session", session);
    }
    return `${window.location.pathname}?${params.toString()}`;
}

const POPUP_FEATURES = "popup,width=720,height=800";
/** How often the main window checks whether the operator closed a popped-out window. */
const CLOSED_POLL_MS = 500;

/**
 * The browser path: `window.open` of the `?pane=` route. A same-origin popup has no close
 * event, so a poll notices the close and reports it once.
 */
function popOutInBrowser(request: PopOutRequest, onDocked: () => void): PoppedOut | string {
    // A unique name: reusing a window this document did not open would make `close` a no-op.
    const name = `spinner-${request.pane}-${Date.now()}`;
    const popup = window.open(paneRoute(request.pane, request.session), name, POPUP_FEATURES);
    if (popup === null) {
        return "The browser blocked the pop-out window; allow popups for this site.";
    }
    let done = false;
    const settle = () => {
        if (!done) {
            done = true;
            clearInterval(timer);
            onDocked();
        }
    };
    const timer = setInterval(() => {
        if (popup.closed) {
            settle();
        }
    }, CLOSED_POLL_MS);
    return {
        dock: () => {
            popup.close();
            settle();
        },
    };
}

/** One `pane.docked` listener per pop-out: it fires once for `dockBack` or the close button. */
function watchDocked(
    bridge: SpinnerDesktop,
    popped: PoppedPane,
    dockBack: () => Promise<void>,
    onDocked: () => void,
): PoppedOut {
    let done = false;
    const unsubscribe = bridge.panes.subscribe((event) => {
        const same = event.pane === popped.pane && event.session === popped.session;
        if (same && event.key === popped.key && !done) {
            done = true;
            unsubscribe();
            onDocked();
        }
    });
    return { dock: () => void dockBack() };
}

/**
 * The desktop path. Every pane, the previews pane included, opens a `BrowserWindow` on the
 * `?pane=` route (`panes.popOut`). A previews pane window carries every tab of the session:
 * the desktop places the session's `WebContentsView`s in the window that renders them, so
 * the tabs switch there with no reload (2026-11-06; before, one view popped out alone and
 * the other tabs stayed behind).
 */
function popOutInDesktop(
    bridge: SpinnerDesktop,
    request: PopOutRequest,
    onDocked: () => void,
): PoppedOut | string {
    if (request.session === undefined) {
        return "Select a session before popping a pane out.";
    }
    const session = request.session;
    void bridge.panes.popOut(request.pane, session).catch(() => onDocked());
    const popped = { pane: request.pane, session };
    const dockBack = () => bridge.panes.dockBack(request.pane, session);
    return watchDocked(bridge, popped, dockBack, onDocked);
}

/**
 * Opens a pane in its own window. Returns the handle, or the reason it could not, as a
 * sentence for the operator.
 */
export function popOutPane(request: PopOutRequest, onDocked: () => void): PoppedOut | string {
    const bridge = window.spinnerDesktop;
    if (bridge !== undefined) {
        return popOutInDesktop(bridge, request, onDocked);
    }
    return popOutInBrowser(request, onDocked);
}

/**
 * The windows already popped out when this page loaded: a reloaded main window in the desktop
 * app shows their strips again. `adopt` is called once per window with an `attach` that takes
 * the page's docked callback and returns the handle. A browser has nothing to resume.
 */
export function resumePoppedOut(
    adopt: (entry: PoppedPane, attach: (onDocked: () => void) => PoppedOut) => void,
): void {
    const bridge = window.spinnerDesktop;
    if (bridge === undefined) {
        return;
    }
    void bridge.panes.list().then((popped) => {
        for (const entry of popped) {
            const key = entry.key;
            const dockBack =
                key === undefined
                    ? () => bridge.panes.dockBack(entry.pane, entry.session)
                    : () => bridge.previews.dockBack(key);
            adopt(entry, (onDocked) => watchDocked(bridge, entry, dockBack, onDocked));
        }
    });
}

function sameRect(a: PreviewRect | null, b: PreviewRect): boolean {
    return a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** What the browser bar can do; the parts a path cannot offer are left out and not drawn. */
export interface BrowserBarProps {
    nav: PreviewNavigation;
    onNavigate: (url: string) => void;
    onReload: () => void;
    onOpenExternal: () => void;
    onBack?: (() => void) | undefined;
    onForward?: (() => void) | undefined;
    onDevtools?: (() => void) | undefined;
    /** Freezes the page for a comment (s054). Desktop only, and only where comments go. */
    onComment?: (() => void) | undefined;
    /** `Sign in again`, for a service whose spec says how its login form is filled. */
    onSignIn?: (() => void) | undefined;
    /** The ellipsis menu: zoom, find in page, clear storage. Desktop only. */
    menu?:
        | {
              onZoom: (direction: ZoomDirection) => void;
              onFind: (text: string | null) => Promise<FindResult | null>;
              onClearStorage: () => void;
          }
        | undefined;
}

/** The inline find field: Enter finds (the same text again: the next match), Escape clears. */
function FindField({
    onFind,
    onClose,
}: {
    onFind: (text: string | null) => Promise<FindResult | null>;
    onClose: () => void;
}) {
    const [text, setText] = useState("");
    const [result, setResult] = useState<FindResult | null>(null);
    const close = () => {
        void onFind(null);
        onClose();
    };
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (text !== "") {
            void onFind(text).then(setResult);
        }
    };
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Escape") {
            close();
        }
    };
    return (
        <form className="find-field" onSubmit={submit} aria-label="Find in page">
            <input
                autoFocus
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Find in page"
                aria-label="Find text"
            />
            <span className="find-count muted">
                {result === null ? "" : `${result.active}/${result.matches}`}
            </span>
            <IconButton icon="close" label="Close find" onClick={close} />
        </form>
    );
}

/** The ellipsis menu of the browser bar. */
function BrowserMenu({
    menu,
    onFind,
}: {
    menu: NonNullable<BrowserBarProps["menu"]>;
    onFind: () => void;
}) {
    const [open, setOpen] = useState(false);
    const pick = (action: () => void) => () => {
        setOpen(false);
        action();
    };
    const clear = () => {
        if (window.confirm("Clear this app's cookies and storage? The page reloads.")) {
            menu.onClearStorage();
        }
    };
    const items: [string, () => void][] = [
        ["Zoom in", () => menu.onZoom("in")],
        ["Zoom out", () => menu.onZoom("out")],
        ["Reset zoom", () => menu.onZoom("reset")],
        ["Find in page", onFind],
        ["Clear this app's storage", clear],
    ];
    return (
        <span className="browser-menu">
            <IconButton icon="more" label="More" active={open} onClick={() => setOpen(!open)} />
            {open && (
                <div className="menu" role="menu">
                    {items.map(([label, action]) => (
                        <button key={label} role="menuitem" onClick={pick(action)}>
                            {label}
                        </button>
                    ))}
                </div>
            )}
        </span>
    );
}

/**
 * The browser bar above the preview content: back, forward, reload, the URL field (Enter
 * navigates; the whole address and the page title are its tooltip), open in the external
 * browser, devtools, and the ellipsis menu. A path that cannot do a thing passes no handler
 * and the button is not drawn; back and forward are drawn disabled so the bar keeps its
 * shape.
 */
export function BrowserBar(props: BrowserBarProps) {
    const { nav, onNavigate, onReload, onOpenExternal, onBack, onForward, onDevtools } = props;
    const { menu, onComment, onSignIn } = props;
    const [draft, setDraft] = useState(nav.url);
    const [editing, setEditing] = useState(false);
    const [finding, setFinding] = useState(false);
    // The field follows the page while the operator is not typing in it.
    useEffect(() => {
        if (!editing) {
            setDraft(nav.url);
        }
    }, [nav.url, editing]);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const url = draft.trim();
        if (url !== "") {
            onNavigate(url);
        }
        setEditing(false);
    };
    // A narrow bar cuts a service's address in its middle: the field holds the whole
    // address (what a copy gives), and these parts lie over it while nobody types in it.
    const cut = editing || draft !== nav.url ? null : addressParts(nav.url);
    return (
        <div className="browser-bar ui-toolbar">
            <button
                type="button"
                className="icon-button"
                title="Back"
                aria-label="Back"
                disabled={onBack === undefined || !nav.canGoBack}
                onClick={onBack}
            >
                <Icon name="back" />
            </button>
            <button
                type="button"
                className="icon-button"
                title="Forward"
                aria-label="Forward"
                disabled={onForward === undefined || !nav.canGoForward}
                onClick={onForward}
            >
                <Icon name="forward" />
            </button>
            <IconButton icon="reload" label="Reload" onClick={onReload} />
            <form className="url-form" onSubmit={submit} data-cut={cut === null ? undefined : ""}>
                <input
                    className="url-field ui-input"
                    value={draft}
                    data-as-saved={draft === nav.url ? "" : undefined}
                    title={addressTitle(nav.url, nav.title)}
                    aria-label="Address"
                    spellCheck={false}
                    onFocus={() => setEditing(true)}
                    onBlur={() => setEditing(false)}
                    onChange={(event) => setDraft(event.target.value)}
                />
                {cut !== null && (
                    <span className="url-cut ui-input" aria-hidden="true">
                        <span className="url-cut-scheme">{cut.scheme}</span>
                        <span>{cut.label}</span>
                        <span className="url-cut-mid">{cut.middle}</span>
                        <span>{cut.end}</span>
                        <span className="url-cut-rest">{cut.rest}</span>
                    </span>
                )}
            </form>
            {onSignIn !== undefined && (
                <button type="button" className="browser-signin ui-btn" onClick={onSignIn}>
                    Sign in again
                </button>
            )}
            {onComment !== undefined && (
                <IconButton icon="comment" label="Comment on this page" onClick={onComment} />
            )}
            <IconButton icon="globe" label="Open in the browser" onClick={onOpenExternal} />
            {onDevtools !== undefined && (
                <IconButton icon="devtools" label="Developer tools" onClick={onDevtools} />
            )}
            {menu !== undefined && <BrowserMenu menu={menu} onFind={() => setFinding(true)} />}
            {menu !== undefined && finding && (
                <FindField onFind={menu.onFind} onClose={() => setFinding(false)} />
            )}
        </div>
    );
}

function initialNavigation(url: string): PreviewNavigation {
    return { url, title: "", canGoBack: false, canGoForward: false, loading: false };
}

/**
 * The bridge path: an empty box whose rectangle follows the pane. The box resizes on a window
 * resize and on a drag of the preview pane's handle (the pane is pinned to the window's right
 * edge, so the other handle does not move it); `ResizeObserver` reports both. Scrolling any
 * ancestor moves the box without resizing it, so scroll is observed in the capture phase.
 * `set` shows the view (contract rule 1); `hide` on unmount keeps its page alive for the next
 * tab switch (rule 2). The browser bar follows the view's `navigated` events.
 */
function BridgePreview({
    bridge,
    previewKey,
    url,
    comments,
    shown = true,
    login,
}: Pick<PreviewProps, "previewKey" | "url" | "comments" | "shown" | "login"> & {
    bridge: SpinnerDesktop;
}) {
    const box = useRef<HTMLDivElement>(null);
    const [nav, setNav] = useState(() => initialNavigation(url));
    // Comment mode (s054): the page as a still picture while the native view is hidden.
    const [frozen, setFrozen] = useState<PreviewCapture | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const isFrozen = frozen !== null;

    useEffect(() => {
        const element = box.current;
        if (isFrozen || !shown) {
            // Hidden behind a tab, or the UI draws over the picture: the live view must
            // not cover the window. `hide` keeps the page for the next show.
            void bridge.previews.hide(previewKey);
            return;
        }
        if (element === null) {
            return;
        }
        let last: PreviewRect | null = null;
        // The page's zoom (Cmd +/-) shows as the pixel ratio. The desktop scales the
        // rectangle by the zoom, so a zoom change sends again even for an equal rectangle.
        let lastRatio = 0;
        let frame = 0;
        const measure = () => {
            frame = 0;
            const rect = previewRect(element.getBoundingClientRect());
            const ratio = window.devicePixelRatio;
            if (sameRect(last, rect) && ratio === lastRatio) {
                return;
            }
            last = rect;
            lastRatio = ratio;
            void bridge.previews.set(previewKey, url, rect);
        };
        // Many events arrive per frame during a drag; one measurement per frame is enough.
        const schedule = () => {
            if (frame === 0) {
                frame = requestAnimationFrame(measure);
            }
        };
        measure();
        const observer = new ResizeObserver(schedule);
        observer.observe(element);
        window.addEventListener("resize", schedule);
        // The dock moves a group without resizing it; it says so with this event.
        window.addEventListener(DOCK_LAYOUT_EVENT, schedule);
        document.addEventListener("scroll", schedule, true);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", schedule);
            window.removeEventListener(DOCK_LAYOUT_EVENT, schedule);
            document.removeEventListener("scroll", schedule, true);
            if (frame !== 0) {
                cancelAnimationFrame(frame);
            }
            void bridge.previews.hide(previewKey);
        };
    }, [bridge, previewKey, url, isFrozen, shown]);

    // Subscribe before navigating. If the sign-in page itself fails, its script cannot
    // fall back to manual sign-in. Open the service once, not the same one-use address.
    useEffect(() => {
        setNav(initialNavigation(url));
        return bridge.previews.subscribe((event) => {
            if (event.key !== previewKey) {
                return;
            }
            if (event.type === "failed" && isSignInAddress(event.url, url)) {
                setNote("Automatic sign-in did not load. Sign in on the app’s own page.");
                void bridge.previews.navigate(previewKey, url);
            } else if (event.type === "navigated") {
                const { url: at, title, canGoBack, canGoForward, loading } = event;
                setNav({ url: at, title, canGoBack, canGoForward, loading });
            }
        });
    }, [bridge, previewKey, url]);

    // After the effect above made the view at `url`: the sign-in address loads in it once.
    const signIn = login?.signIn;
    const onUsed = login?.onUsed;
    const onAgain = login?.onAgain;
    useEffect(() => {
        if (signIn === undefined || isFrozen || !shown) {
            return;
        }
        void bridge.previews.navigate(previewKey, signIn.url);
        onUsed?.(signIn.seq);
    }, [bridge, previewKey, signIn?.seq, isFrozen, shown]);

    useEffect(() => {
        if (note === null) {
            return;
        }
        const timer = setTimeout(() => setNote(null), NOTE_MS);
        return () => clearTimeout(timer);
    }, [note]);

    const temporary = isSignInAddress(nav.url, url);

    const call = (method: (key: PreviewKey) => Promise<unknown>) => () => void method(previewKey);
    const capture = bridge.previews.capture;
    const inspect = bridge.previews.inspect;
    const canComment = comments !== undefined && capture !== undefined && inspect !== undefined;
    const freeze = () => {
        void capture?.(previewKey).then((picture) => {
            setNote(picture === null ? "The page could not be captured; reload, try again." : null);
            setFrozen(picture);
        });
    };
    return (
        <>
            <BrowserBar
                nav={temporary ? { ...nav, url } : nav}
                onNavigate={(to) => void bridge.previews.navigate(previewKey, to)}
                onReload={temporary
                    ? () => void bridge.previews.navigate(previewKey, url)
                    : call((key) => bridge.previews.reload(key))}
                onOpenExternal={temporary
                    ? () => openTab(url, undefined)
                    : call((key) => bridge.previews.openExternal(key))}
                onBack={call((key) => bridge.previews.back(key))}
                onForward={call((key) => bridge.previews.forward(key))}
                onDevtools={call((key) => bridge.previews.devtools(key))}
                onComment={canComment && !isFrozen ? freeze : undefined}
                onSignIn={onAgain === undefined ? undefined : () => onAgain(nav.url)}
                menu={{
                    onZoom: (direction) => void bridge.previews.zoom(previewKey, direction),
                    onFind: (text) => bridge.previews.find(previewKey, text),
                    onClearStorage: call((key) => bridge.previews.clearStorage(key)),
                }}
            />
            {note !== null && (
                <p className="preview-note comment-note ui-notice">{note}</p>
            )}
            {frozen !== null && comments !== undefined && inspect !== undefined ? (
                <PreviewComment
                    dir={comments.dir}
                    service={comments.service}
                    agents={comments.agents}
                    comments={comments.comments}
                    capture={frozen}
                    onInspect={(point) => inspect(previewKey, point)}
                    onClose={(sent) => {
                        setFrozen(null);
                        setNote(sent);
                    }}
                />
            ) : (
                <div ref={box} className="preview-frame preview-box" data-preview={previewKey} />
            )}
        </>
    );
}

/** How long the line about a sent comment stays under the bar. */
const NOTE_MS = 6000;

/**
 * The iframe path. The bar's URL field starts at the URL Spinner set; Enter reloads the frame
 * at the typed URL. The frame's own history and title are out of reach across origins, so
 * back and forward stay disabled and the menu is absent.
 */
function FramePreview(props: Omit<PreviewProps, "previewKey">) {
    const { url, title, topLevel, focus, login } = props;
    const [address, setAddress] = useState(url);
    const [reloads, setReloads] = useState(0);
    // The sign-in address this frame was given. The pane forgets it once it is handed over
    // (it must not load twice), so the frame keeps it: its `src` must not change under it.
    const given = login?.signIn;
    const [signIn, setSignIn] = useState(given);
    // The sign-in address a reload or a typed address replaced: it loads once, never again.
    const [used, setUsed] = useState(0);
    const frame = useRef<HTMLIFrameElement>(null);
    useEffect(() => setAddress(url), [url]);
    useEffect(() => {
        if (given !== undefined) {
            setSignIn(given);
            login?.onUsed(given.seq);
        }
    }, [given?.seq]);
    const leaveSignIn = () => setUsed(signIn?.seq ?? 0);
    const tabAddress = login?.tabAddress;
    const onAgain = login?.onAgain;
    // The frame is keyed on the address, so a navigation mounts a new one and focuses it too.
    useEffect(() => {
        if (focus === true) {
            frame.current?.focus();
        }
    }, [focus, address, reloads]);
    return (
        <>
            <BrowserBar
                nav={initialNavigation(address)}
                onNavigate={(to) => {
                    leaveSignIn();
                    setAddress(to);
                    setReloads((count) => count + 1);
                }}
                onReload={() => {
                    leaveSignIn();
                    setReloads((count) => count + 1);
                }}
                onOpenExternal={() => openTab(address, tabAddress)}
                onSignIn={onAgain === undefined ? undefined : () => onAgain(address)}
            />
            {topLevel && <TopLevelNote url={url} tabAddress={tabAddress} />}
            <iframe
                ref={frame}
                className="preview-frame"
                key={`${address}#${reloads}#${signIn?.seq ?? 0}#${used}`}
                src={firstAddress(address, signIn, used)}
                title={title}
            />
        </>
    );
}

function TopLevelNote({ url, tabAddress }: Pick<PreviewProps, "url"> & {
    tabAddress: PreviewLoginProps["tabAddress"] | undefined;
}) {
    const open = (event: MouseEvent) => {
        if (tabAddress !== undefined) {
            event.preventDefault();
            openTab(url, tabAddress);
        }
    };
    return (
        <p className="preview-note ui-notice ui-notice-warn">
            This app keeps its login in cookies and needs a top-level page; inside this frame it
            logs out again.{" "}
            <a href={url} target="_blank" rel="noreferrer" onClick={open}>Open it in a tab</a>{" "}
            or use the desktop app. The frame below is for a look only.
        </p>
    );
}

export function Preview({
    previewKey, url, title, topLevel, focus, comments, shown = true, login,
}: PreviewProps) {
    const bridge = window.spinnerDesktop;
    if (bridge !== undefined) {
        return (
            <BridgePreview
                bridge={bridge}
                previewKey={previewKey}
                url={url}
                comments={comments}
                shown={shown}
                login={login}
            />
        );
    }
    return (
        <FramePreview url={url} title={title} topLevel={topLevel} focus={focus} login={login} />
    );
}
