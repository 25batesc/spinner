// Settings, as a page: a section list and the section. Every control saves at once.
import { useEffect, useState, type ReactNode } from "react";

import {
    THEME_SYSTEM,
    is_thinking_level,
    type HealthResponse,
    type IntegrationView,
    type ModelView,
    type ProjectView,
    type Settings,
    type ThemeEntry,
    type ThemesResponse,
} from "@spinner/protocol";

import { THINKING_LEVELS } from "./chat.ts";
import { fetchModels, fetchProjects } from "./events-client.ts";
import { fetchHealth, fetchIntegrations, useLoaded } from "./remote.ts";
import {
    AS_PI_DECIDES,
    SETTINGS_SECTIONS,
    linearSwitchOn,
    withDefaultModel,
    withDefaultProject,
    withDefaultThinking,
    withGithub,
    withLinearEnabled,
    withSpendLimit,
    withTheme,
    type SettingsSectionId,
} from "./settings-page.ts";
import type { CostFigures } from "./state.ts";
import { UsageSection } from "./UsageSection.tsx";
import "./hub-pages.css";

export interface SettingsPageProps {
    settings: Settings | null;
    themes: ThemesResponse | null;
    costs: CostFigures | null;
    onChange: (settings: Settings) => Promise<void>;
}

export function SettingsPage(props: SettingsPageProps) {
    const [section, setSection] = useState<SettingsSectionId>("general");
    const [note, setNote] = useState<string | null>(null);
    const save = (next: Settings) => {
        props.onChange(next).then(
            () => setNote("saved"),
            (failure: unknown) => setNote(String(failure)),
        );
    };
    return (
        <section className="set-page" aria-label="Settings">
            <label className="set-narrow">
                Section
                <select
                    className="ui-input"
                    aria-label="Settings section"
                    value={section}
                    onChange={(event) => {
                        const next = SETTINGS_SECTIONS.find(
                            (item) => item.id === event.target.value,
                        );
                        if (next !== undefined) {
                            setSection(next.id);
                        }
                    }}
                >
                    {SETTINGS_SECTIONS.map((item) => (
                        <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                </select>
            </label>
            <nav className="set-nav" aria-label="Settings sections">
                <h2>Settings</h2>
                {SETTINGS_SECTIONS.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        className="ui-row"
                        aria-current={section === item.id}
                        data-selected={section === item.id ? "" : undefined}
                        onClick={() => setSection(item.id)}
                    >
                        {item.label}
                    </button>
                ))}
            </nav>
            <div className="set-body">
                <p className={
                    note !== null && note !== "saved" ? "set-note needs-human" : "set-note muted"
                }>
                    {note ?? ""}
                </p>
                {props.settings === null && <p className="muted">Loading the settings…</p>}
                {props.settings !== null && section === "general" && (
                    <General settings={props.settings} themes={props.themes} save={save} />
                )}
                {props.settings !== null && section === "sessions" && (
                    <NewSessions settings={props.settings} save={save} />
                )}
                {props.settings !== null && section === "integrations" && (
                    <Integrations settings={props.settings} save={save} />
                )}
                {section === "usage" && (
                    <section className="set-section" aria-label="Usage and costs">
                        <h3 className="ui-label">Usage and costs</h3>
                        {props.settings !== null && (
                            <SpendLimitRow settings={props.settings} save={save} />
                        )}
                        <UsageSection live={props.costs} />
                    </section>
                )}
                {section === "about" && <About />}
            </div>
        </section>
    );
}

/** One setting: the label and hint on the left, the control on the right. */
function SettingRow(props: {
    title: string;
    hint?: string;
    switchRow?: boolean;
    children: ReactNode;
}) {
    const row = props.switchRow === true ? "set-row set-row-switch" : "set-row";
    return (
        <div className={row}>
            <div>
                <h4>{props.title}</h4>
                {props.hint !== undefined && <p>{props.hint}</p>}
            </div>
            {props.children}
        </div>
    );
}

function ThemeSwatch(props: {
    name: string;
    listed: ThemeEntry[];
    pressed: boolean;
    onPick: () => void;
}) {
    const palette = props.listed.find((entry) => entry.name === props.name)?.palette;
    const chrome = palette?.bg_chrome ?? palette?.bg ?? "var(--bg-chrome)";
    const pane = palette?.bg_pane ?? palette?.bg ?? "var(--bg-pane)";
    const raised = palette?.bg_raised ?? palette?.surface ?? "var(--bg-raised)";
    const accent = palette?.accent ?? "var(--accent)";
    return (
        <button
            type="button"
            className="set-swatch"
            aria-pressed={props.pressed}
            onClick={props.onPick}
        >
            <span className="set-swatch-tile" aria-hidden="true">
                <i style={{ background: chrome }} />
                <i style={{ background: pane }} />
                <i style={{ background: raised }} />
                <i style={{ background: accent }} />
            </span>
            {props.name}
        </button>
    );
}

function General({ settings, themes, save }: {
    settings: Settings;
    themes: ThemesResponse | null;
    save: (next: Settings) => void;
}) {
    const listed = themes?.themes ?? [];
    const names = [
        THEME_SYSTEM,
        ...listed.map((entry) => entry.name),
    ];
    return (
        <section className="set-section" aria-label="General">
            <h3 className="ui-label">General</h3>
            <SettingRow title="Theme">
                <span className="set-swatches">
                    {names.map((name) => (
                        <ThemeSwatch
                            key={name}
                            name={name}
                            listed={listed}
                            pressed={settings.theme === name}
                            onPick={() => save(withTheme(settings, name))}
                        />
                    ))}
                </span>
            </SettingRow>
            {themes !== null && themes.invalid.length > 0 && (
                <ul aria-label="Invalid themes">
                    {themes.invalid.map((entry) => (
                        <li key={entry.name} className="muted">
                            <s>{entry.name}</s>{" "}
                            {entry.missing.length > 0
                                ? `missing ${entry.missing.join(", ")}`
                                : entry.reason}
                        </li>
                    ))}
                </ul>
            )}
            <SettingRow title="GitHub" hint="What Spinner may do on GitHub">
                <select
                    aria-label="What Spinner may do on GitHub"
                    value={settings.agents?.github ?? "guarded"}
                    onChange={(event) => {
                        const github = event.target.value === "full" ? "full" : "guarded";
                        save(withGithub(settings, github));
                    }}
                >
                    <option value="guarded">guarded (you push, comment and merge)</option>
                    <option value="full">full (Spinner pushes, comments and merges)</option>
                </select>
            </SettingRow>
            <ThemeHint listed={listed} />
        </section>
    );
}

function ThemeHint({ listed }: { listed: ThemeEntry[] }) {
    const custom = listed.filter((entry) => entry.source === "user").length;
    return (
        <p className="muted">
            {custom === 0
                ? "Custom themes go in ~/.spinner/themes/<name>.json."
                : `${custom} custom theme${custom === 1 ? "" : "s"} in ~/.spinner/themes.`}
            {" "}System follows the appearance of this Mac.
        </p>
    );
}

function NewSessions({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    const models: ModelView[] = useLoaded("models", fetchModels).value ?? [];
    const projects: ProjectView[] = useLoaded("settings-projects", fetchProjects).value ?? [];
    return (
        <section className="set-section" aria-label="New sessions">
            <h3 className="ui-label">New sessions</h3>
            <SettingRow title="Default project">
                <select
                    aria-label="Default project"
                    value={settings.default_project ?? ""}
                    onChange={(event) => save(withDefaultProject(settings, event.target.value))}
                >
                    <option value="">none</option>
                    {projects.map((project) => (
                        <option key={project.path} value={project.path}>{project.name}</option>
                    ))}
                </select>
            </SettingRow>
            <SettingRow title="Default model">
                <select
                    aria-label="Default model"
                    value={settings.default_model ?? ""}
                    onChange={(event) => save(withDefaultModel(settings, event.target.value))}
                >
                    <option value="">{AS_PI_DECIDES}</option>
                    {models.map((model) => (
                        <option
                            key={`${model.provider}/${model.id}`}
                            value={`${model.provider}/${model.id}`}
                        >
                            {model.provider}/{model.id}
                        </option>
                    ))}
                </select>
            </SettingRow>
            <SettingRow title="Default thinking level">
                <select
                    aria-label="Default thinking level"
                    value={settings.default_thinking ?? ""}
                    onChange={(event) => {
                        const value = event.target.value;
                        if (value === "" || is_thinking_level(value)) {
                            save(withDefaultThinking(settings, value));
                        }
                    }}
                >
                    <option value="">{AS_PI_DECIDES}</option>
                    {THINKING_LEVELS.map((level) => (
                        <option key={level} value={level}>{level}</option>
                    ))}
                </select>
            </SettingRow>
            <p className="muted">
                A new session that names its own project or model uses that instead.
                The lead starts with these. Workers use the same defaults when they name none.
            </p>
        </section>
    );
}

function SpendLimitRow({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    const saved = settings.sessions?.spend_limit_usd;
    const [text, setText] = useState(saved === undefined ? "" : String(saved));
    useEffect(() => {
        setText(saved === undefined ? "" : String(saved));
    }, [saved]);
    const commit = () => {
        const trimmed = text.trim();
        if (trimmed === "") {
            save(withSpendLimit(settings, null));
            return;
        }
        const value = Number(trimmed);
        if (Number.isFinite(value) && value >= 0) {
            save(withSpendLimit(settings, value));
        }
    };
    return (
        <SettingRow
            title="Spending limit per session"
            hint="Agents pause when a session reaches it. Empty means no limit."
        >
            <input
                className="ui-input"
                aria-label="Spending limit per session"
                inputMode="decimal"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        commit();
                    }
                }}
            />
        </SettingRow>
    );
}

function Integrations({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    // The state line is the daemon's. Read it again when the switch changes, so
    // "off" replaces "on: team …" without waiting for another visit.
    const loaded = useLoaded(`integrations#${linearSwitchOn(settings)}`, fetchIntegrations);
    const rows = loaded.value ?? [];
    return (
        <section className="set-section" aria-label="Integrations">
            <h3 className="ui-label">Integrations</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {rows.map((row) => (
                <IntegrationRow
                    key={row.id}
                    row={row}
                    on={linearSwitchOn(settings)}
                    onToggle={(enabled) => save(withLinearEnabled(settings, enabled))}
                />
            ))}
            <p className="muted set-more">More integrations (Godot, others) will appear here.</p>
        </section>
    );
}

function IntegrationRow({ row, on, onToggle }: {
    row: IntegrationView;
    on: boolean;
    onToggle: (enabled: boolean) => void;
}) {
    return (
        <SettingRow title={row.name} hint={row.detail} switchRow>
            {row.id === "linear" && (
                <span className="set-switch">
                    <button
                        type="button"
                        className="ui-toggle"
                        aria-pressed={on}
                        aria-label="Linear"
                        onClick={() => onToggle(!on)}
                    />
                    <span>{on ? "On" : "Off"}</span>
                </span>
            )}
        </SettingRow>
    );
}

function About() {
    const health = useLoaded("health", fetchHealth).value;
    return (
        <section className="set-section" aria-label="About">
            <h3 className="ui-label">About</h3>
            <AboutRows health={health} />
        </section>
    );
}

function AboutRows({ health }: { health: HealthResponse | undefined }) {
    if (health === undefined) {
        return <p className="muted">Loading…</p>;
    }
    const version = health.build?.version ?? "not reported";
    const commit = health.build?.commit ?? "not reported";
    return (
        <dl className="hub-facts">
            <div><dt>Version</dt><dd>{version}</dd></div>
            <div><dt>Build</dt><dd>{commit}</dd></div>
            <div><dt>Home</dt><dd className="hub-path">{health.home}</dd></div>
        </dl>
    );
}
