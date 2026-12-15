// Settings, as a page: a section list and the section. Every control saves at once.
import { useEffect, useState } from "react";

import {
    PLUGIN_STATE_FAILED,
    THEME_SYSTEM,
    is_thinking_level,
    type HealthResponse,
    type IntegrationView,
    type ProjectView,
    type Settings,
    type ThemeEntry,
    type ThemesResponse,
} from "@spinner/protocol";

import { THINKING_LEVELS } from "./chat.ts";
import { fetchProjects } from "./events-client.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import {
    agentsAdded, pluginOwnBlock, uiPlugins, withPluginBlock, withPluginSwitch,
} from "./plugins.ts";
import { fetchHealth, fetchIntegrations, useLoaded } from "./remote.ts";
import { SettingRow } from "./SettingRow.tsx";
import {
    AS_PI_DECIDES,
    settingsSections,
    withDefaultModel,
    withDefaultProject,
    withDefaultThinking,
    withGithub,
    withMotion,
    withSpendLimit,
    withSubagentModel,
    withSubagentThinking,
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
    /** The section the window's address names (`#/settings/<section>`); General without. */
    section: string | undefined;
    onSection: (section: SettingsSectionId) => void;
}

export function SettingsPage(props: SettingsPageProps) {
    const sections = settingsSections(uiPlugins().length);
    const section = sections.find((item) => item.id === props.section)?.id ?? "general";
    const setSection = props.onSection;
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
                        const next = sections.find(
                            (item) => item.id === event.target.value,
                        );
                        if (next !== undefined) {
                            setSection(next.id);
                        }
                    }}
                >
                    {sections.map((item) => (
                        <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                </select>
            </label>
            <nav className="set-nav" aria-label="Settings sections">
                <h2>Settings</h2>
                {sections.map((item) => (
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
                {props.settings !== null && section === "sessions" && (
                    <Subagents settings={props.settings} save={save} />
                )}
                {props.settings !== null && section === "integrations" && (
                    <Integrations settings={props.settings} save={save} />
                )}
                {section === "usage" && (
                    <section className="set-section" aria-label="Usage and costs">
                        <h3 className="ui-label">Usage and costs</h3>
                        {props.settings !== null && (
                            <div className="set-rows ui-group">
                                <SpendLimitRow settings={props.settings} save={save} />
                            </div>
                        )}
                        <UsageSection live={props.costs} />
                    </section>
                )}
                {section === "about" && <About />}
            </div>
        </section>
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
            <div className="set-rows ui-group">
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
                <MotionRow settings={settings} save={save} />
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
            </div>
            <ThemeHint listed={listed} />
        </section>
    );
}

/**
 * The one switch for the machine marks' motion (docs/DESIGN.md, "The machine marks"). Off is the
 * look the system's reduced motion gives: every mark is there and still.
 */
function MotionRow({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    const on = settings.motion !== false;
    return (
        <SettingRow
            title="Motion"
            hint="The blade turns while an agent works, the press runs while one compacts"
            switchRow
        >
            <span className="set-switch">
                <button
                    type="button"
                    className="ui-toggle"
                    aria-pressed={on}
                    aria-label="Motion"
                    onClick={() => save(withMotion(settings, !on))}
                />
                <span>{on ? "On" : "Off"}</span>
            </span>
        </SettingRow>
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
    const projects: ProjectView[] = useLoaded("settings-projects", fetchProjects).value ?? [];
    return (
        <section className="set-section" aria-label="New sessions">
            <h3 className="ui-label">New sessions</h3>
            <div className="set-rows ui-group">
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
                    <ModelPicker
                        look="field"
                        value={settings.default_model ?? ""}
                        label={settings.default_model ?? AS_PI_DECIDES}
                        title="The model of a new session's agents"
                        ariaLabel="Default model"
                        none={AS_PI_DECIDES}
                        onChange={(value) => save(withDefaultModel(settings, value))}
                    />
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
            </div>
            <p className="muted">
                A new session that names its own project or model uses that instead.
                The lead starts with these. Workers take the subagent settings below first.
            </p>
        </section>
    );
}

/** The model and thinking level of the agents a lead starts. Absent: the defaults above. */
function Subagents({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    return (
        <section className="set-section" aria-label="Subagents">
            <h3 className="ui-label">Subagents</h3>
            <div className="set-rows ui-group">
                <SettingRow title="Subagent model">
                    <ModelPicker
                        look="field"
                        value={settings.subagent_model ?? ""}
                        label={settings.subagent_model ?? AS_DEFAULT}
                        title="The model of the agents a lead starts"
                        ariaLabel="Subagent model"
                        none={AS_DEFAULT}
                        onChange={(value) => save(withSubagentModel(settings, value))}
                    />
                </SettingRow>
                <SettingRow title="Subagent thinking level">
                    <select
                        aria-label="Subagent thinking level"
                        value={settings.subagent_thinking ?? ""}
                        onChange={(event) => {
                            const value = event.target.value;
                            if (value === "" || is_thinking_level(value)) {
                                save(withSubagentThinking(settings, value));
                            }
                        }}
                    >
                        <option value="">{AS_DEFAULT}</option>
                        {THINKING_LEVELS.map((level) => (
                            <option key={level} value={level}>{level}</option>
                        ))}
                    </select>
                </SettingRow>
            </div>
            <p className="muted">
                The builders and scouts a lead starts with its subagent tool, and the workers
                it adds, use these when the lead names no model. A change reaches a running
                session at its next subagent. Empty: workers use the defaults above, and
                subagents use your pi settings.
            </p>
        </section>
    );
}

/** The choice that leaves a subagent setting empty. */
const AS_DEFAULT = "as the default";

function SpendLimitRow({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    const saved = settings.sessions?.spend_limit_usd;
    const savedText = saved === undefined ? "" : String(saved);
    const [text, setText] = useState(savedText);
    useEffect(() => {
        setText(savedText);
    }, [savedText]);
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
                data-as-saved={text === savedText ? "" : undefined}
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
    // The state line is the daemon's. Read it again when a plugin's block changes, so the
    // line of a plugin that was switched shows without waiting for another visit.
    const key = `integrations#${JSON.stringify(settings.integrations ?? {})}`;
    const loaded = useLoaded(key, fetchIntegrations);
    const rows = loaded.value ?? [];
    return (
        <section className="set-section" aria-label="Integrations">
            <h3 className="ui-label">Integrations</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {rows.length > 0 && (
                <div className="set-rows ui-group">
                    {rows.map((row) => (
                        <IntegrationRow key={row.id} row={row} settings={settings} save={save} />
                    ))}
                </div>
            )}
            <p className="muted set-more">
                An integration is a plugin. docs/PLUGINS.md says how to add one.
            </p>
        </section>
    );
}

/**
 * One plugin's row, drawn by the base from the daemon's `GET /integrations`: the name, the
 * plugin's one line, and the switch. A plugin that did not load has its failure and no
 * switch. A plugin that is on can draw its own settings under the row.
 */
function IntegrationRow({ row, settings, save }: {
    row: IntegrationView;
    settings: Settings;
    save: (next: Settings) => void;
}) {
    if (row.state === PLUGIN_STATE_FAILED) {
        return <SettingRow title={row.name} hint={row.detail}>{null}</SettingRow>;
    }
    const plugin = uiPlugins().find((entry) => entry.id === row.id);
    const Own = row.enabled ? plugin?.SettingsSection : undefined;
    return (
        <>
            <SettingRow title={row.name} hint={row.detail} switchRow>
                <span className="set-switch">
                    <button
                        type="button"
                        className="ui-toggle"
                        aria-pressed={row.enabled}
                        aria-label={row.name}
                        onClick={() => save(withPluginSwitch(settings, row.id, !row.enabled))}
                    />
                    <span>{row.enabled ? "On" : "Off"}</span>
                </span>
            </SettingRow>
            {row.enabled && <AgentsAdded row={row} />}
            {Own !== undefined && (
                <Own
                    block={pluginOwnBlock(settings, row.id)}
                    save={(next) => save(withPluginBlock(settings, row.id, next))}
                />
            )}
        </>
    );
}

/**
 * What the plugin adds to an agent, under its row: the operator pays for prompt text, and
 * a variable changes what an agent can reach, so both are shown and neither is a setting.
 */
function AgentsAdded({ row }: { row: IntegrationView }) {
    const facts = agentsAdded(row.agents);
    if (facts.length === 0) {
        return null;
    }
    const lines = row.agents?.prompt?.lines ?? [];
    return (
        <div className="set-agents" aria-label={`What ${row.name} adds to an agent`}>
            <dl className="hub-facts">
                {facts.map((fact) => (
                    <div key={fact.label}>
                        <dt>{fact.label}</dt>
                        <dd>{fact.text}</dd>
                    </div>
                ))}
            </dl>
            {lines.length > 0 && (
                <details>
                    <summary>Show the prompt lines</summary>
                    <pre className="hub-spec">{lines.join("\n")}</pre>
                </details>
            )}
        </div>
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
