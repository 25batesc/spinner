// The window's layout menu: presets, saved layouts, save and reset. It sits beside the
// session `…` menu, because a layout belongs to the window, not to the session.
import { useState } from "react";

import type { LayoutJson, LayoutSetting, Settings } from "@spinner/protocol";

import {
    BUILD_TREE,
    DEFAULT_TREE,
    PRESETS,
    REVIEW_TREE,
    sameLayout,
    serialize,
    parse,
    type DockTree,
} from "./dock.ts";
import { putSettings } from "./events-client.ts";
import { IconButton } from "./PaneHead.tsx";
import { useMenu } from "./useMenu.ts";

export interface LayoutButtonProps {
    settings: Settings | null;
    tree: DockTree;
    onApply: (tree: DockTree) => void;
    onReset: () => void;
}

const PRESET_TREES = { Default: DEFAULT_TREE, Build: BUILD_TREE, Review: REVIEW_TREE };

export function LayoutButton(props: LayoutButtonProps) {
    const menu = useMenu<HTMLSpanElement>();
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState<string | null>(null);
    const saved = props.settings?.layouts ?? [];
    const applySaved = (entry: LayoutSetting) => {
        menu.close();
        props.onApply(parse(entry.tree));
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
                    {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((name) => (
                        <button
                            key={name}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                menu.close();
                                props.onApply(PRESET_TREES[name]);
                            }}
                        >
                            {sameLayout(props.tree, PRESET_TREES[name]) ? "✓ " : ""}{name}
                        </button>
                    ))}
                    {saved.map((entry) => (
                        <span key={entry.name} className="ui-row">
                            <button type="button" onClick={() => applySaved(entry)}>
                                {sameLayout(props.tree, parse(entry.tree)) ? "✓ " : ""}{entry.name}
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
                        Save layout as…
                    </button>
                    <button type="button" onClick={() => { menu.close(); props.onReset(); }}>
                        Reset to default
                    </button>
                </div>
            )}
            {saving && props.settings !== null && (
                <SaveDialog
                    settings={props.settings}
                    tree={props.tree}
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

function SaveDialog(props: { settings: Settings; tree: DockTree; onClose: () => void }) {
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
        next.push({ name: trimmed, tree: asLayout(props.tree) });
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

function asLayout(tree: DockTree): LayoutJson {
    // SAFETY: serialize returns JSON; LayoutJson is that JSON.
    return JSON.parse(JSON.stringify(serialize(tree))) as LayoutJson;
}
