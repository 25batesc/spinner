// What a projects-hub card says, the order, and the search. The page draws the result.
// Last used comes from the live sessions: the daemon's project list has no clock of its own.
import type { ProjectView, SessionView } from "@spinner/protocol";

import { avatarOf } from "./agent-rows.ts";
import { pluginProjectChips } from "./plugins.ts";
import { agoText } from "./state.ts";

export interface ProjectUse {
    project: string | undefined;
    /** ISO time the session was last spoken to, else when it was created. */
    at: string;
}

export interface ProjectCard {
    name: string;
    path: string;
    letter: string;
    repos: { key: string; base: string }[];
    services: number;
    /** Null when an older daemon did not say which services preview. */
    previews: number | null;
    sessions: number;
    /** What the plugins of the build say of the spec, one chip each (`plugins.ts`). */
    plugins: string[];
    lastUsed: string | null;
    lastUsedLabel: string;
    servicesLabel: string;
}

export function usesOf(sessions: readonly [string, SessionView][]): ProjectUse[] {
    return sessions.map(([, view]) => {
        const session = view.summary.session;
        return { project: session.project, at: session.last_interaction ?? session.created };
    });
}

/** False on a first run: every project is one of `examples/`, which comes with Spinner. */
export function ownProject(projects: readonly ProjectView[]): boolean {
    return projects.some((project) => project.source !== "examples");
}

/** Cards, last used first. A project no session uses yet sorts after those, by name. */
export function projectCards(
    projects: readonly ProjectView[],
    uses: readonly ProjectUse[],
    now: Date,
): ProjectCard[] {
    return projects.map((project) => cardOf(project, uses, now)).sort(byLastUsed);
}

/** A case-insensitive match on the name, a repo, a service, or a plugin chip. */
export function filterCards(cards: readonly ProjectCard[], query: string): ProjectCard[] {
    const needle = query.trim().toLowerCase();
    if (needle === "") {
        return [...cards];
    }
    return cards.filter((card) => haystack(card).includes(needle));
}

function cardOf(project: ProjectView, uses: readonly ProjectUse[], now: Date): ProjectCard {
    const own = uses.filter((use) => use.project === project.name);
    const last = own.map((use) => use.at).sort().at(-1) ?? null;
    const repos = (project.repo_bases ?? project.repos.map((key) => ({ key, base: "" })))
        .map((repo) => ({ key: repo.key, base: repo.base }));
    const plugins = pluginProjectChips(project);
    const previews = project.preview_services === undefined
        ? null
        : project.preview_services.length;
    return {
        name: project.name,
        path: project.path,
        letter: avatarOf(project.name, "worker").initials.slice(0, 1).toUpperCase(),
        repos,
        services: project.services.length,
        previews,
        sessions: own.length,
        plugins,
        lastUsed: last,
        lastUsedLabel: last === null
            ? "Not used yet"
            : `Last used ${agoText(last, now) ?? "earlier"}`,
        servicesLabel: servicesLabel(project.services.length, previews),
    };
}

function servicesLabel(services: number, previews: number | null): string {
    if (services === 0) {
        return "No services";
    }
    const noun = services === 1 ? "service" : "services";
    if (previews === null) {
        return `${services} ${noun}`;
    }
    if (previews === 0) {
        return `${services} ${noun}, no preview`;
    }
    const preview = previews === 1 ? "1 preview" : `${previews} previews`;
    return `${services} ${noun}, ${preview}`;
}

function byLastUsed(a: ProjectCard, b: ProjectCard): number {
    if (a.lastUsed === null || b.lastUsed === null) {
        if (a.lastUsed === b.lastUsed) {
            return a.name.localeCompare(b.name);
        }
        return a.lastUsed === null ? 1 : -1;
    }
    return b.lastUsed.localeCompare(a.lastUsed) || a.name.localeCompare(b.name);
}

function haystack(card: ProjectCard): string {
    return [card.name, ...card.repos.map((repo) => `${repo.key} ${repo.base}`), ...card.plugins]
        .join(" ")
        .toLowerCase();
}
