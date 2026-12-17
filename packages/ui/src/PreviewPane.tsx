// The PRs panel and the previews panel. They used to share one pane and one tab row;
// the dock's group tab row is that row now. The open change, the notice and which
// tab opens first live in App.
import { useEffect, useMemo, useRef, useState } from "react";

import {
    preview_key, type PreviewKey, type ServiceView, type SessionView,
} from "@spinner/protocol";

import { CommentStrip } from "./CommentThreads.tsx";
import { ChangesRail } from "./ChangesRail.tsx";
import { lacksProject, NoProject } from "./NoProject.tsx";
import { Preview, type PopOutRequest, type PreviewLoginProps } from "./Preview.tsx";
import {
    asksSignIn, holdsLogin, nextPath, signInLine, type PreviewLoginEnd, type SignIn,
} from "./preview-login.ts";
import { daemonSentence } from "./session-cards.ts";
import { usePanelShown } from "./DockArea.tsx";
import {
    loadPreviewChoice,
    localChoiceStorage,
    savePreviewChoice,
    type PreviewChoice,
} from "./preview-choice.ts";
import { fetchComments, postPreviewLogin, useLoaded } from "./remote.ts";
import type { RunAction } from "./SessionsPane.tsx";
import { Tabs } from "./Tabs.tsx";

/** `unknown` is a running service with no healthcheck, so it is as live as the daemon can tell. */
function isLive(service: ServiceView): boolean {
    return service.status === "healthy" || service.status === "unknown";
}

function shownPreview(
    view: SessionView,
    service: ServiceView | undefined,
): PopOutRequest["preview"] {
    if (service?.url != null && isLive(service)) {
        return { key: preview_key(view.summary.dir, service.name), url: service.url };
    }
    return undefined;
}

export interface PrsPanelProps {
    view: SessionView | undefined;
    busy: boolean;
    run: RunAction;
    pipelineRevision?: number | undefined;
    focus?: { change: string; seq: number } | undefined;
}

export function PrsPanel(props: PrsPanelProps) {
    const { view, busy, run } = props;
    if (view === undefined) {
        return (
            <section className="pane preview-pane" aria-label="PRs">
                <p className="muted">No session selected.</p>
            </section>
        );
    }
    return (
        <section className="pane preview-pane" aria-label="PRs">
            <ChangesRail
                view={view}
                busy={busy}
                run={run}
                revision={props.pipelineRevision ?? 0}
                focus={props.focus}
            />
        </section>
    );
}

export interface PreviewsPanelProps {
    view: SessionView | undefined;
    autoSignIn: boolean;
    busy: boolean;
    run: RunAction;
    commentsRevision?: number | undefined;
    /** The preview on show, so the group's pop-out takes that view. */
    onPreview?: ((preview: PopOutRequest["preview"]) => void) | undefined;
    /** How the last sign-in of each preview ended, by preview key. */
    logins?: Readonly<Record<PreviewKey, PreviewLoginEnd>> | undefined;
}

/**
 * The previews this window signed in by itself. A window signs each in once: the app keeps
 * its session in cookies after that, and `Sign in again` is there when it does not.
 */
const signedInHere = new Set<PreviewKey>();

/**
 * A service's sign-in, for the pane: what it knows per preview, the line it says, and what
 * the preview needs to load an address once. One place decides when the daemon is asked.
 */
function usePreviewSignIn(
    view: SessionView | undefined,
    service: ServiceView | undefined,
    shown: boolean,
    automatic: boolean,
    ends: Readonly<Record<PreviewKey, PreviewLoginEnd>>,
) {
    type Attempt = SignIn & { automatic: boolean };
    const [signIns, setSignIns] = useState<Record<PreviewKey, Attempt>>({});
    const seq = useRef(0);
    const live = view !== undefined && service?.url != null && isLive(service);
    const dir = view?.summary.dir ?? "";
    const key = service === undefined ? "" : preview_key(dir, service.name);
    const ask = (next: string, fromAuto: boolean) => {
        if (service === undefined) {
            return;
        }
        const at = new Date().toISOString();
        const put = (signIn: SignIn) => setSignIns((old) => {
            // A manual retry may have replaced an earlier automatic attempt.
            if (signIn.phase !== "asking" && old[key]?.at !== at) {
                return old;
            }
            return { ...old, [key]: { ...signIn, automatic: fromAuto } };
        });
        signedInHere.add(key);
        put({ phase: "asking", at });
        postPreviewLogin(dir, service.name, next).then(
            (url) => {
                seq.current += 1;
                put({ phase: "open", at, open: { url, seq: seq.current } });
            },
            (failure: unknown) => put({ phase: "refused", at, why: daemonSentence(failure) }),
        );
    };
    const native = window.spinnerDesktop !== undefined;
    const due = automatic && live && service !== undefined
        && asksSignIn(service, key, signedInHere, shown, native);
    useEffect(() => {
        if (due && !signedInHere.has(key)) {
            ask("/", true);
        }
        // `ask` is a fresh closure on every render; `due` and the key say when to ask.
    }, [due, key]);
    // A late automatic response must not navigate a preview switched to manual sign-in.
    const attempt = signIns[key];
    const signIn = !automatic && attempt?.automatic ? undefined : attempt;
    if (!live || service === undefined || service.url === null) {
        return { asking: false, line: null, login: undefined };
    }
    const serviceUrl = service.url;
    const login: PreviewLoginProps | undefined =
        service.login?.entered !== true
            ? undefined
            : {
                signIn: signIn?.phase === "open" ? signIn.open : undefined,
                onUsed: (used) => {
                    setSignIns((old) => {
                        const now = old[key];
                        if (now?.phase !== "open" || now.open.seq !== used) {
                            return old;
                        }
                        const done: Attempt = {
                            phase: "used", at: now.at, automatic: now.automatic,
                        };
                        return { ...old, [key]: done };
                    });
                },
                onAgain: holdsLogin(service, native)
                    ? (current) => ask(nextPath(current, serviceUrl), false)
                    : undefined,
                tabAddress: automatic
                    ? (current) => postPreviewLogin(
                        dir, service.name, nextPath(current, serviceUrl),
                    )
                    : undefined,
            };
    return {
        // Asked in this render's effect, or in flight: the app's page would only flash.
        asking: due || signIn?.phase === "asking",
        line: automatic || signIn !== undefined
            ? signInLine(service, view?.summary.session.project, signIn, ends[key])
            : null,
        login,
    };
}

export function PreviewsPanel(props: PreviewsPanelProps) {
    const { view, busy, run, commentsRevision = 0, onPreview, logins = {} } = props;
    const shown = usePanelShown("previews");
    const sessionDir = view?.summary.dir;
    const saved = useMemo(
        () => (sessionDir === undefined ? {} : loadPreviewChoice(localChoiceStorage(), sessionDir)),
        [sessionDir],
    );
    const remember = (patch: PreviewChoice) => {
        if (sessionDir !== undefined) {
            savePreviewChoice(localChoiceStorage(), sessionDir, patch);
        }
    };
    const [pickedState, setPickedState] = useState<string | undefined>(undefined);
    const picked = pickedState ?? saved.service;
    const setPicked = (name: string) => {
        setPickedState(name);
        remember({ service: name });
    };
    const services = (view?.stack.services ?? []).filter((service) => service.url !== null);
    const names = services.map((service) => service.name);
    const selected = picked !== undefined && names.includes(picked) ? picked : names[0];
    const service = services.find((candidate) => candidate.name === selected);
    const grey = services.filter((candidate) => !isLive(candidate)).map((c) => c.name);
    const preview = view === undefined ? undefined : shownPreview(view, service);
    useEffect(() => {
        onPreview?.(preview);
    }, [onPreview, preview?.key, preview?.url]);
    const dir = view?.summary.dir ?? "";
    const loaded = useLoaded(`${dir}#${commentsRevision}`, (signal) =>
        dir === "" ? Promise.resolve({ comments: [] }) : fetchComments(dir, signal),
    );
    const comments = loaded.value?.comments ?? [];
    const agents = Object.keys(view?.summary.session.agents ?? {});
    const signIn = usePreviewSignIn(view, service, shown, props.autoSignIn, logins);
    return (
        <section className="pane preview-pane" aria-label="previews">
            <div className="preview-tabs">
                <Tabs
                    labels={names}
                    selected={selected}
                    onSelect={setPicked}
                    grey={grey}
                    dots={Object.fromEntries(services.map((s) => [s.name, s.status]))}
                />
            </div>
            {view !== undefined && service?.url != null && isLive(service) && signIn.asking ? (
                <p className="muted preview-signing" role="status">
                    Signing in to {service.name}…
                </p>
            ) : view !== undefined && service?.url != null && isLive(service) ? (
                <>
                    <CommentStrip dir={dir} service={service.name} comments={comments} />
                    {signIn.line !== null && (
                        <p className="preview-note preview-signin ui-notice" role="status">
                            {signIn.line.href === undefined
                                ? signIn.line.text
                                : <a href={signIn.line.href}>{signIn.line.text}</a>}
                        </p>
                    )}
                    <Preview
                        key={service.url}
                        previewKey={preview_key(view.summary.dir, service.name)}
                        url={service.url}
                        title={service.name}
                        topLevel={service.preview === "top-level"}
                        shown={shown}
                        comments={{ dir, service: service.name, agents, comments }}
                        login={signIn.login}
                    />
                </>
            ) : view !== undefined && lacksProject(view) ? (
                <NoProject view={view} busy={busy} run={run} />
            ) : (
                <p className="muted">
                    {view === undefined
                        ? "No session selected."
                        : service === undefined
                          ? `Stack ${view.stack.state}: no previews.`
                          : `${service.name} is ${service.status}.`}
                </p>
            )}
        </section>
    );
}
