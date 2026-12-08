// The Files viewers that are not Markdown or a plain image: a sandboxed HTML page, audio,
// video, the browser's PDF viewer, and a card for a binary file. The page's pop-out is
// `window.open` of the site URL. The preview pop-out takes a pane, not an arbitrary URL.
import { useState } from "react";

import { Icon } from "./PaneHead.tsx";
import { siteUrl } from "./file-viewers.ts";
import { sizeLabel, type FileViewer } from "./session-files.ts";

import "./file-viewers.css";

export interface FileViewerProps {
    viewer: FileViewer;
    dir: string;
    /** `SessionView.files_site_token`. The site URL is not served without it. */
    siteToken: string;
    path: string;
    bytes: number;
    /** True shows an HTML file as source through the text viewer, not the iframe. */
    source: boolean;
    onSource: () => void;
    onReveal: () => void;
    onDownload: () => void;
    /** Overrides the site route URL (used by the project library). */
    siteUrlOf?: ((path: string) => string) | undefined;
}

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

/** A new window of the site URL. The response stays sandboxed there too. */
function openSite(url: string): void {
    window.open(url, "_blank", "popup,width=960,height=720");
}

/**
 * The viewer for one file, or null when the parent draws the text or the image. A page iframe
 * is sandboxed without `allow-same-origin`, matching the response policy, so keys and clicks
 * reach the page and the page cannot read the daemon.
 */
export function FileViewerPane(props: FileViewerProps) {
    const {
        viewer, dir, siteToken, path, bytes, source, onSource, onReveal, onDownload, siteUrlOf,
    } = props;
    const [reload, setReload] = useState(0);
    const resolvedSite = siteUrlOf !== undefined ? siteUrlOf(path) : siteUrl(dir, path, siteToken);
    const url = `${resolvedSite}?r=${reload}`;
    if (viewer === "page" && !source) {
        return (
            <div className="sf-view">
                <div className="sf-view-bar ui-toolbar">
                    <button type="button" className="ui-btn" onClick={() => setReload(reload + 1)}>
                        reload
                    </button>
                    <button type="button" className="ui-btn" onClick={onSource}>source</button>
                    <button
                        type="button"
                        className="ui-btn"
                        onClick={() => openSite(resolvedSite)}
                    >
                        open in a window
                    </button>
                </div>
                <iframe
                    className="sf-frame"
                    title={path}
                    sandbox="allow-scripts allow-pointer-lock allow-downloads"
                    src={url}
                    onLoad={(event) => event.currentTarget.contentWindow?.focus()}
                />
            </div>
        );
    }
    if (viewer === "page" && source) {
        return (
            <div className="sf-view-bar ui-toolbar">
                <button type="button" className="ui-btn" onClick={onSource}>page</button>
            </div>
        );
    }
    if (viewer === "audio") {
        return (
            <div className="sf-stage">
                <article className="sf-card ui-card">
                    <Icon name="audio" />
                    <p className="sf-card-name">{nameOf(path)}</p>
                    <p className="muted">{sizeLabel(bytes)}</p>
                    <audio className="sf-audio" controls src={url} preload="metadata" />
                </article>
            </div>
        );
    }
    if (viewer === "video") {
        return (
            <div className="sf-stage">
                <video className="sf-video" controls src={url} />
            </div>
        );
    }
    if (viewer === "pdf") {
        // No sandbox attribute: Chrome's PDF viewer stays blank inside one. The response is
        // `application/pdf` with `nosniff` and no script, so it is not a page of this origin.
        return <iframe className="sf-frame" title={path} src={resolvedSite} />;
    }
    if (viewer === "model" || viewer === "binary") {
        const kind = viewer === "model" ? "3D model" : "Binary file";
        return (
            <div className="sf-stage">
                <article className="sf-card ui-card">
                    <Icon name={viewer === "model" ? "box" : "file"} />
                    <p className="sf-card-kind">{kind}</p>
                    <p className="sf-card-name">{nameOf(path)}</p>
                    <p className="muted">{sizeLabel(bytes)}</p>
                    <p>
                        <button type="button" className="ui-btn" onClick={onReveal}>
                            show in Finder
                        </button>
                        <button type="button" className="ui-btn" onClick={onDownload}>
                            download
                        </button>
                    </p>
                </article>
            </div>
        );
    }
    return null;
}
