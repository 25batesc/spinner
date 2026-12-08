// The New tab's page (`new-tab.ts` has the rules): a search box over the closed panels,
// the session's pull requests and its artifact files. A click or Enter on a row turns the
// tab into that content. Down and Up walk every row from the search box; Escape empties
// the search, then closes the tab. The keys are read on the page alone, so the chat box
// and a terminal keep theirs.
import {
    useEffect, useId, useLayoutEffect, useRef, useState,
    type KeyboardEvent, type ReactNode,
} from "react";

import type { SessionView } from "@spinner/protocol";

import { NEW_TAB, type PanelId } from "./dock.ts";
import { usePanelShown } from "./DockArea.tsx";
import { entryIcon } from "./FileBrowserIcons.tsx";
import {
    allFileEntries, entryName, fileEntries, holdsShells, libraryFileEntries, prEntries,
    searchEntries, searching, sectionRows, SECTION_ROWS, type NewTabEntry, type PanelEntry,
} from "./new-tab.ts";
import { Icon } from "./PaneHead.tsx";
import { PrLines } from "./PrMarks.tsx";
import { sessionLibraryBase } from "./project-library.ts";
import { fetchLibrary, fetchSessionFiles, useLoaded } from "./remote.ts";

import "./new-tab.css";

export interface NewTabProps {
    view: SessionView | undefined;
    panels: readonly PanelEntry[];
    /** Moves each time a `+` opens the tab: the page starts over with the search focused. */
    ask: number;
    /** The session has the PRs panel: the search names pull requests. */
    prs: boolean;
    onChoose: (entry: NewTabEntry) => void;
    /** `end` on the row of a closed Terminal panel that holds shells. */
    onEnd: (panel: PanelId) => void;
    /** Escape in an empty search. */
    onClose: () => void;
}

type Bounded = "prs" | "files";

function Section(props: { label: string; children: ReactNode }) {
    const id = useId();
    return (
        <>
            <p className="ui-label" id={id}>{props.label}</p>
            <ul className="nt-list ui-group" aria-labelledby={id}>{props.children}</ul>
        </>
    );
}

/** `n more`, and the count of what the bound leaves out. */
function Rest(props: { more: number; unshown: number; onMore: () => void }) {
    return (
        <>
            {props.more > 0 && (
                <li>
                    <button type="button" className="nt-more nt-step" onClick={props.onMore}>
                        {props.more} more
                    </button>
                </li>
            )}
            {props.unshown > 0 && <li className="nt-quiet">{props.unshown} more are not shown.</li>}
        </>
    );
}

export function NewTab(props: NewTabProps) {
    const { view, ask, onChoose } = props;
    const shown = usePanelShown(NEW_TAB);
    const dir = view?.summary.dir;
    const [query, setQuery] = useState("");
    const [expanded, setExpanded] = useState<readonly Bounded[]>([]);
    const page = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    // The section whose `n more` was pressed: the focus goes to the first row it added.
    const grown = useRef<Bounded | null>(null);
    // The Library reads its listing at a pace while it shows and has no signal of a change;
    // the tab reads it once each time it opens.
    const listing = useLoaded(`${dir ?? ""}#new-tab#${ask}`, (signal) => (
        dir === undefined || ask === 0
            ? Promise.resolve(undefined)
            : fetchSessionFiles(dir, signal)
    ));
    const hasLibrary = view?.library !== undefined;
    const libListing = useLoaded(`${dir ?? ""}#new-tab-lib#${ask}#${hasLibrary}`, (signal) => (
        dir === undefined || ask === 0 || !hasLibrary
            ? Promise.resolve(undefined)
            : fetchLibrary(sessionLibraryBase(dir), signal)
    ));
    useEffect(() => {
        if (ask > 0) {
            setQuery("");
            setExpanded([]);
            input.current?.focus();
        }
    }, [ask]);
    useLayoutEffect(() => {
        const section = grown.current;
        grown.current = null;
        if (section !== null) {
            const rows = page.current?.querySelectorAll<HTMLElement>(
                `[data-section="${section}"] .nt-row`,
            );
            rows?.[SECTION_ROWS]?.focus();
        }
    }, [expanded]);
    if (!shown) {
        return <section className="pane" aria-label="New tab" />;
    }

    const searchWords = props.prs
        ? "Search panels, pull requests and files"
        : "Search panels and files";
    const all = searching(query);
    const panels = searchEntries(props.panels, query);
    const prs = sectionRows(
        searchEntries(view === undefined ? [] : prEntries(view), query),
        all || expanded.includes("prs"),
    );
    const mergedFiles = allFileEntries(
        fileEntries(listing.value?.entries ?? []),
        view?.library === undefined
            ? []
            : libraryFileEntries(libListing.value?.entries ?? [], view.library),
    );
    const files = sectionRows(
        searchEntries(mergedFiles, query),
        all || expanded.includes("files"),
    );
    const none = panels.length + prs.rows.length + files.rows.length === 0;
    const grow = (section: Bounded) => {
        grown.current = section;
        setExpanded((old) => [...old, section]);
    };
    const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.altKey || event.metaKey || event.ctrlKey) {
            return;
        }
        if (event.key === "Escape") {
            // The window's own Escape restores a maximized group: not what he pressed it for.
            event.stopPropagation();
            if (query === "") {
                props.onClose();
            } else {
                setQuery("");
                input.current?.focus();
            }
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") {
            return;
        }
        // The Library's list reads the arrows and Enter on the window while it is mounted:
        // on this page they are this page's.
        event.stopPropagation();
        if (event.key === "Enter") {
            return;
        }
        event.preventDefault();
        const steps = [...event.currentTarget.querySelectorAll<HTMLElement>(".nt-step")];
        const at = steps.findIndex((step) => step === document.activeElement);
        const next = event.key === "ArrowDown" ? steps[at + 1] : at > 0 ? steps[at - 1] : undefined;
        if (next !== undefined) {
            next.focus();
        } else if (event.key === "ArrowUp") {
            input.current?.focus();
        }
    };
    return (
        <section className="pane" aria-label="New tab">
            <div ref={page} className="nt-page" onKeyDown={onKey}>
                <input
                    ref={input}
                    className="ui-input nt-search"
                    type="text"
                    value={query}
                    placeholder={searchWords}
                    aria-label={searchWords}
                    spellCheck={false}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {panels.length > 0 && (
                    <Section label="Panels">
                        {panels.map((entry) => (
                            <li key={entry.panel}>
                                <button
                                    type="button"
                                    className="nt-row nt-step"
                                    aria-label={entryName(entry)}
                                    onClick={() => onChoose(entry)}
                                >
                                    {entry.label}
                                </button>
                                {holdsShells(entry) && (
                                    <button
                                        type="button"
                                        className="nt-out nt-end"
                                        aria-label={`End ${entry.label}`}
                                        title="End its shells"
                                        onClick={() => props.onEnd(entry.panel)}
                                    >
                                        end
                                    </button>
                                )}
                            </li>
                        ))}
                    </Section>
                )}
                {prs.rows.length > 0 && (
                    <Section label="Pull requests">
                        {prs.rows.map((entry) => (
                            <li key={entry.row.ref} data-section="prs">
                                <button
                                    type="button"
                                    className="nt-row nt-row-pr nt-step"
                                    aria-label={entryName(entry)}
                                    onClick={() => onChoose(entry)}
                                >
                                    <PrLines row={entry.row} />
                                </button>
                                {entry.row.href !== null && (
                                    <a
                                        className="nt-out"
                                        href={entry.row.href}
                                        target="_blank"
                                        rel="noreferrer"
                                        aria-label={`${entry.row.ref} on GitHub`}
                                        title={`${entry.row.ref} on GitHub`}
                                    >
                                        ↗
                                    </a>
                                )}
                            </li>
                        ))}
                        <Rest more={prs.more} unshown={prs.unshown} onMore={() => grow("prs")} />
                    </Section>
                )}
                {files.rows.length > 0 && (
                    <Section label="Files">
                        {files.rows.map((entry) => (
                            <li
                                key={`${entry.kind}:${entry.entry.path}`}
                                data-section="files"
                            >
                                <button
                                    type="button"
                                    className="nt-row nt-step"
                                    aria-label={entryName(entry)}
                                    onClick={() => onChoose(entry)}
                                >
                                    <Icon name={entryIcon(entry.entry)} />
                                    <span className="nt-name">{entry.name}</span>
                                    <span className="nt-folder">{entry.folder}</span>
                                </button>
                            </li>
                        ))}
                        <Rest
                            more={files.more}
                            unshown={files.unshown}
                            onMore={() => grow("files")}
                        />
                    </Section>
                )}
                {listing.error !== null && (
                    <p className="nt-quiet">The session's files could not be listed.</p>
                )}
                {all && none && <p className="nt-quiet">Nothing matches "{query.trim()}"</p>}
            </div>
        </section>
    );
}
