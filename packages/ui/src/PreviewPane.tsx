import { useEffect, useMemo, useState } from "react";

import { preview_key, type ServiceView, type SessionView } from "@spinner/protocol";

import { CommentStrip } from "./CommentThreads.tsx";
import { opensOnChanges } from "./changes.ts";
import { ChangesRail, useOpenChange } from "./ChangesRail.tsx";
import { JobNotice, type JobNoticeProps } from "./JobNotice.tsx";
import { lacksProject, NoProject } from "./NoProject.tsx";
import type { IconButtonProps, IconName, RailView } from "./PaneHead.tsx";
import { Preview, type PopOutRequest } from "./Preview.tsx";
import {
    loadPreviewChoice,
    localChoiceStorage,
    savePreviewChoice,
    type PreviewChoice,
} from "./preview-choice.ts";
import { fetchComments, useLoaded } from "./remote.ts";
import type { RunAction } from "./SessionsPane.tsx";
import { Tabs } from "./Tabs.tsx";
import { ViewTabs } from "./ViewTabs.tsx";

export interface PreviewPaneProps {
    view: SessionView | undefined;
    busy: boolean;
    run: RunAction;
    /** Moves on `comment.updated` for the session: the preview comments reload (s054). */
    commentsRevision?: number | undefined;
    /** The job or the action the operator started, for the notice under the tabs. */
    notice?: JobNoticeProps | undefined;
    /** Moves on pipeline events: the Changes rail's post preview reloads. */
    pipelineRevision?: number | undefined;
    /**
     * A view the rail of the collapsed pane asked for. `seq` grows with each ask, so the same
     * view asked twice still switches after the operator went elsewhere in between.
     */
    ask?: { tab: string; seq: number } | undefined;
    /** Header icons; absent when the pane is rendered alone by the `?pane=` route. */
    controls?:
        | {
              /** Collapses the pane to its rail at the edge; absent while expanded. */
              onToggle?: (() => void) | undefined;
              expanded: boolean;
              onExpand: (expanded: boolean) => void;
              /** Pops the pane out; names the preview on show so the desktop moves that view. */
              onPopOut: (preview: PopOutRequest["preview"]) => void;
          }
        | undefined;
}

/** `unknown` is a running service with no healthcheck, so it is as live as the daemon can tell. */
function isLive(service: ServiceView): boolean {
    return service.status === "healthy" || service.status === "unknown";
}

/**
 * The pane's views. `changes` (the PR view, talk-change-ship.md 2.9) is offered for an
 * ordinary session whose daemon sends `SessionView.changes`. Its id stays `changes`, the one
 * a saved preview choice holds.
 */
const VIEWS = ["changes", "previews"] as const;

const VIEW_LABELS: Record<(typeof VIEWS)[number], string> = {
    changes: "PRs",
    previews: "previews",
};

const VIEW_ICONS: Record<(typeof VIEWS)[number], IconName> = {
    changes: "pull-request",
    previews: "globe",
};

/** The views a session has: the pane's tabs, and the icons of its rail when collapsed. */
export function viewTabs(view: SessionView | undefined): RailView[] {
    const has = {
        changes: view?.changes !== undefined,
        previews: true,
    };
    return VIEWS.filter((id) => has[id])
        .map((id) => ({ id, label: VIEW_LABELS[id], icon: VIEW_ICONS[id] }));
}

/** The preview the pane shows in the browser bar's place: what a pop-out takes along. */
function shownPreview(
    view: SessionView,
    service: ServiceView | undefined,
): PopOutRequest["preview"] {
    if (service?.url != null && isLive(service)) {
        return { key: preview_key(view.summary.dir, service.name), url: service.url };
    }
    return undefined;
}

export function PreviewPane(props: PreviewPaneProps) {
    const { view, busy, run, controls, commentsRevision = 0 } = props;
    const pipelineRevision = props.pipelineRevision ?? 0;
    // The tabs are remembered per session in localStorage, which a popped-out pane window
    // shares with the main window: the pop-out opens on the tab the operator was on.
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
    const [tabState, setTabState] = useState<string | undefined>(undefined);
    // With the stack down and a pull request open, the rail says more than an empty preview.
    const opening = view !== undefined && opensOnChanges(view) ? "changes" : "previews";
    const tabs = viewTabs(view);
    const chosen = tabState ?? saved.tab ?? opening;
    const tab = tabs.some((entry) => entry.id === chosen) ? chosen : "previews";
    const askSeq = props.ask?.seq;
    const askTab = props.ask?.tab;
    useEffect(() => {
        if (askTab !== undefined) {
            setTabState(askTab);
        }
    }, [askSeq, askTab]);
    const setTab = (name: string) => {
        setTabState(name);
        remember({ tab: name });
    };
    const notice = props.notice === undefined ? null : <JobNotice {...props.notice} />;
    // The PR chip of the context bar opens this tab on one change.
    const [focus, setFocus] = useState<{ change: string; seq: number } | undefined>(undefined);
    useOpenChange((detail) => {
        if (detail.dir === sessionDir) {
            setTab("changes");
            setFocus({ change: detail.change, seq: (focus?.seq ?? 0) + 1 });
        }
    });
    const services = (view?.stack.services ?? []).filter((service) => service.url !== null);
    const names = services.map((service) => service.name);
    const selected = picked !== undefined && names.includes(picked) ? picked : names[0];
    const service = services.find((candidate) => candidate.name === selected);
    const grey = services.filter((candidate) => !isLive(candidate)).map((c) => c.name);
    const shown = view === undefined ? undefined : shownPreview(view, service);
    const dir = view?.summary.dir ?? "";
    const loaded = useLoaded(`${dir}#${commentsRevision}`, (signal) =>
        dir === "" ? Promise.resolve({ comments: [] }) : fetchComments(dir, signal),
    );
    const comments = loaded.value?.comments ?? [];
    const agents = Object.keys(view?.summary.session.agents ?? {});
    const head: IconButtonProps[] | undefined =
        controls === undefined
            ? undefined
            : [
                  {
                      icon: controls.expanded ? "shrink" : "expand",
                      label: controls.expanded ? "Restore layout" : "Expand previews",
                      active: controls.expanded,
                      onClick: () => controls.onExpand(!controls.expanded),
                  },
                  {
                      icon: "pop-out",
                      label: "Pop out previews",
                      onClick: () => controls.onPopOut(shown),
                  },
                  ...(controls.onToggle === undefined ? [] : [{
                      icon: "panel-right" as const,
                      label: "Collapse previews",
                      onClick: controls.onToggle,
                  }]),
              ];

    if (tab === "changes" && view !== undefined) {
        return (
            <section className="pane preview-pane" aria-label="Previews">
                <ViewTabs
                    tabs={tabs}
                    shown={tab}
                    onSelect={setTab}
                    controls={head}
                    label="Preview views"
                />
                {notice}
                <ChangesRail
                    view={view}
                    busy={busy}
                    run={run}
                    revision={pipelineRevision}
                    focus={focus}
                />
            </section>
        );
    }
    return (
        <section className="pane preview-pane" aria-label="Previews">
            <ViewTabs
                tabs={tabs}
                shown="previews"
                onSelect={setTab}
                controls={head}
                label="Preview views"
            />
            {notice}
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
