// The window's layout menu: presets, saved layouts, save and reset. It sits beside the
// session `…` menu, because a layout belongs to the window, not to the session.
import { useState } from "react";

import type { LayoutJson, LayoutSetting, Settings } from "@spinner/protocol";

import {
    defaultState,
    openTerminals,
    panelLabel,
    PRESET_NAMES,
    PRESETS,
    isOpen,
    parseState,
    sameLayout,
    serializeState,
    type DockLayout,
    type DockTree,
    type PanelId,
    type PresetName,
} from "./dock.ts";
import { putSettings } from "./events-client.ts";
import { Icon, IconButton } from "./PaneHead.tsx";
import { pluginPanels } from "./plugins.ts";
import { useMenu } from "./useMenu.ts";

export interface LayoutButtonProps {
    settings: Settings | null;
    tree: DockTree;
    minimized: readonly string[];
    /** The panels the open session does not have: the menu does not list them. */
    off: readonly PanelId[];
    onApply: (next: DockLayout) => void;
    onReset: () => void;
    onToggle: (panel: PanelId) => void;
    /** Opens the lowest unused Terminal panel and starts a shell in it. */
    onNewTerminal: () => void;
}

/** The base's panels the menu lists. Terminal panels are listed while open. */
const BASE_PANELS: readonly PanelId[] = [
    "agents", "library", "services", "prs", "previews", "database",
];

/** The tick's column, as the sessions' sort menu has it: every row's words share one edge. */
function Tick({ on }: { on: boolean }) {
    return <span className="sc-check">{on && <Icon name="check" />}</span>;
}

export function LayoutButton(props: LayoutButtonProps) {
    const menu = useMenu<HTMLSpanElement>();
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState<string | null>(null);
    const saved = props.settings?.layouts ?? [];
    // Every panel is a panel of the session. A plugin that is switched off has none to
    // open, and a session without a project has no PRs panel.
    const added = pluginPanels().map((panel) => panel.id);
    const panels = [...BASE_PANELS, ...added, ...openTerminals(props.tree)]
        .filter((panel) => !props.off.includes(panel));
    const applySaved = (entry: LayoutSetting) => {
        menu.close();
        const stored = parseState(entry.tree);
        props.onApply({ tree: stored.tree, minimized: stored.minimized });
    };
    return (
        <span className="toolbar-group toolbar-menu" ref={menu.ref}>
            <IconButton
                icon="grid"
                label="Layout"
                active={menu.open}
                onClick={menu.toggle}
            />
            {menu.open && (
                <div className="menu" role="menu" aria-label="Layout">
                    <p className="ui-label">Panels</p>
                    {panels.map((panel) => (
                        <button
                            key={panel}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={isOpen(props.tree, panel)}
                            onClick={() => props.onToggle(panel)}
                        >
                            <Tick on={isOpen(props.tree, panel)} />
                            {panelLabel(panel)}
                        </button>
                    ))}
                    <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                            menu.close();
                            props.onNewTerminal();
                        }}
                    >
                        <Tick on={false} />
                        New terminal panel
                    </button>
                    {PRESET_NAMES.map((name: PresetName) => (
                        <button
                            key={name}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                menu.close();
                                props.onApply({ tree: PRESETS[name] });
                            }}
                        >
                            <Tick on={sameLayout(props.tree, PRESETS[name])} />
                            {name}
                        </button>
                    ))}
                    {saved.map((entry) => (
                        <span key={entry.name} className="ui-row">
                            <button type="button" onClick={() => applySaved(entry)}>
                                <Tick on={sameLayout(props.tree, parseState(entry.tree).tree)} />
                                {entry.name}
                            </button>
                            <button
                                type="button"
                                aria-label={`Delete ${entry.name}`}
                                onClick={() => setDeleting(entry.name)}
                            >
                                Delete
                            </button>
                        </span>
                    ))}
                    <button type="button" onClick={() => { menu.close(); setSaving(true); }}>
                        <Tick on={false} />
                        Save layout as…
                    </button>
                    <button type="button" onClick={() => { menu.close(); props.onReset(); }}>
                        <Tick on={false} />
                        Reset to default
                    </button>
                </div>
            )}
            {saving && props.settings !== null && (
                <SaveDialog
                    settings={props.settings}
                    tree={props.tree}
                    minimized={props.minimized}
                    onClose={() => setSaving(false)}
                />
            )}
            {deleting !== null && props.settings !== null && (
                <DeleteDialog
                    settings={props.settings}
                    name={deleting}
                    onClose={() => setDeleting(null)}
                />
            )}
        </span>
    );
}

function SaveDialog(props: {
    settings: Settings;
    tree: DockTree;
    minimized: readonly string[];
    onClose: () => void;
}) {
    const [name, setName] = useState("");
    const [replace, setReplace] = useState(false);
    const existing = (props.settings.layouts ?? []).find(
        (entry) => entry.name.toLowerCase() === name.trim().toLowerCase(),
    );
    const save = () => {
        const trimmed = name.trim();
        if (trimmed.length === 0 || trimmed.length > 40) {
            return;
        }
        if (existing !== undefined && !replace) {
            setReplace(true);
            return;
        }
        const next = (props.settings.layouts ?? []).filter(
            (entry) => entry.name.toLowerCase() !== trimmed.toLowerCase(),
        );
        next.push({ name: trimmed, tree: asLayout(props) });
        void putSettings({ ...props.settings, layouts: next.slice(0, 20) }).then(props.onClose);
    };
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label="Save layout">
            <h3>Save layout as…</h3>
            {replace ? (
                <p>Replace {existing?.name}?</p>
            ) : (
                <input
                    className="ui-input"
                    value={name}
                    autoFocus
                    aria-label="Layout name"
                    onChange={(event) => setName(event.target.value)}
                    onKeyDown={(event) => {
                        // Enter saves and Escape leaves, as in the app's other dialogs.
                        if (event.key === "Enter") {
                            save();
                        } else if (event.key === "Escape") {
                            props.onClose();
                        }
                    }}
                />
            )}
            <div className="ui-dialog-actions">
                <button type="button" onClick={props.onClose}>Cancel</button>
                <button type="button" className="primary" onClick={save}>
                    {replace ? "Replace" : "Save"}
                </button>
            </div>
        </div>
    );
}

function DeleteDialog(props: { settings: Settings; name: string; onClose: () => void }) {
    const remove = () => {
        const layouts = (props.settings.layouts ?? []).filter((entry) => entry.name !== props.name);
        void putSettings({ ...props.settings, layouts }).then(props.onClose);
    };
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label="Delete layout">
            <h3>Delete {props.name}?</h3>
            <div className="ui-dialog-actions">
                <button type="button" onClick={props.onClose}>Cancel</button>
                <button type="button" className="danger" onClick={remove}>Delete</button>
            </div>
        </div>
    );
}

function asLayout(layout: DockLayout): LayoutJson {
    const state = serializeState({
        ...defaultState(),
        tree: layout.tree,
        minimized: [...(layout.minimized ?? [])],
    });
    // SAFETY: serializeState returns JSON; LayoutJson is that JSON.
    return JSON.parse(JSON.stringify(state)) as LayoutJson;
}
