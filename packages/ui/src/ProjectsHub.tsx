// The projects page: a header and a grid of cards. A card opens the project's page.
// Creating a project stays with Spinner; this page does not edit a spec.
import { useState } from "react";

import type { ProjectView, SessionView } from "@spinner/protocol";

import { filterCards, projectCards, usesOf, type ProjectCard } from "./projects-hub.ts";
import "./hub-pages.css";

export interface ProjectsHubProps {
    projects: readonly ProjectView[];
    sessions: readonly [string, SessionView][];
    error: string | null;
    now: Date;
    onOpen: (name: string) => void;
    /** Opens the new-session screen. The draft is filled by the caller. */
    onAsk: () => void;
}

export function ProjectsHub(props: ProjectsHubProps) {
    const [query, setQuery] = useState("");
    const cards = filterCards(
        projectCards(props.projects, usesOf(props.sessions), props.now),
        query,
    );
    return (
        <section className="hub-page" aria-label="Projects">
            <header className="hub-head ui-pane-head">
                <h2>Projects</h2>
                {props.projects.length > 0 && (
                    <span className="muted hub-count">{props.projects.length}</span>
                )}
                <input
                    className="hub-search ui-input"
                    type="search"
                    placeholder="Search projects"
                    aria-label="Search projects"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                <p className="hub-ask muted">
                    Ask Spinner to set up a project
                    <button type="button" className="ui-btn" onClick={props.onAsk}>
                        New session
                    </button>
                </p>
            </header>
            <div className="hub-body">
                {props.error !== null && <p className="needs-human">{props.error}</p>}
                {props.projects.length === 0 && props.error === null && (
                    <p className="muted">
                        No project yet. Ask Spinner to set up a project: it writes the
                        spinner.yaml, the repos and the stack.
                    </p>
                )}
                {props.projects.length > 0 && cards.length === 0 && (
                    <p className="muted">No project matches “{query.trim()}”.</p>
                )}
                <ul className="hub-grid">
                    {cards.map((card) => (
                        <li key={card.name}>
                            <ProjectCardView card={card} onOpen={() => props.onOpen(card.name)} />
                        </li>
                    ))}
                </ul>
            </div>
        </section>
    );
}

function ProjectCardView({ card, onOpen }: { card: ProjectCard; onOpen: () => void }) {
    return (
        <button
            type="button"
            className="hub-card ui-card"
            onClick={onOpen}
            data-project={card.name}
        >
            <span className="hub-card-name">
                <span className="hub-letter ui-avatar" aria-hidden="true">{card.letter}</span>
                <strong>{card.name}</strong>
            </span>
            {card.repos.length > 0 && (
                <span className="hub-chips">
                    {card.repos.map((repo) => (
                        <span key={repo.key} className="hub-chip ui-badge">
                            {repo.key}{repo.base === "" ? "" : ` ${repo.base}`}
                        </span>
                    ))}
                </span>
            )}
            {card.plugins.length > 0 && (
                <span className="hub-chips">
                    {card.plugins.map((plugin) => (
                        <span key={plugin} className="hub-chip ui-badge">{plugin}</span>
                    ))}
                </span>
            )}
            <dl className="hub-facts">
                <div><dt>Stack</dt><dd>{card.servicesLabel}</dd></div>
                <div><dt>Sessions</dt><dd>{card.sessions}</dd></div>
                <div><dt>Used</dt><dd>{card.lastUsedLabel}</dd></div>
            </dl>
        </button>
    );
}
