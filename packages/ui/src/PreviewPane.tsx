// The PRs panel and the previews panel. They used to share one pane and one tab row;
// the dock's group tab row is that row now. The open change, the notice and which
// tab opens first live in App.
import { useEffect, useMemo, useState } from "react";

import { preview_key, type ServiceView, type SessionView } from "@spinner/protocol";

import { CommentStrip } from "./CommentThreads.tsx";
import { ChangesRail } from "./ChangesRail.tsx";
import { lacksProject, NoProject } from "./NoProject.tsx";
import { Preview, type PopOutRequest } from "./Preview.tsx";
import { usePanelShown } from "./DockArea.tsx";
import {
    loadPreviewChoice,
    localChoiceStorage,
    savePreviewChoice,
    type PreviewChoice,
} from "./preview-choice.ts";
import { fetchComments, useLoaded } from "./remote.ts";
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
    linearOff?: boolean | undefined;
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
                linearOff={props.linearOff}
            />
        </section>
    );
}

export interface PreviewsPanelProps {
    view: SessionView | undefined;
    busy: boolean;
    run: RunAction;
    commentsRevision?: number | undefined;
    /** The preview on show, so the group's pop-out takes that view. */
    onPreview?: ((preview: PopOutRequest["preview"]) => void) | undefined;
}

export function PreviewsPanel(props: PreviewsPanelProps) {
    const { view, busy, run, commentsRevision = 0, onPreview } = props;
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
            {view !== undefined && service?.url != null && isLive(service) ? (
                <>
                    <CommentStrip dir={dir} service={service.name} comments={comments} />
                    <Preview
                        key={service.url}
                        previewKey={preview_key(view.summary.dir, service.name)}
                        url={service.url}
                        title={service.name}
                        topLevel={service.preview === "top-level"}
                        shown={shown}
                        comments={{ dir, service: service.name, agents, comments }}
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
