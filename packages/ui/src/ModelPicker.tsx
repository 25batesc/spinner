// The model of an agent: the picker menu (`PickerMenu.tsx`) over pi's list. The chat box's
// footer, the add-agent form and Settings' default model each draw one; all read the one
// list of `model-store.ts`. The menu's groups, rows, search and foot are `model-picker.ts`.
import { useEffect } from "react";

import { PickerButton, PickerMenu, type PickerAction } from "./PickerMenu.tsx";
import { footLine, modelMenu, type ModelRow } from "./model-picker.ts";
import { forgetRefresh, loadModels, refreshModelList, useModels } from "./model-store.ts";
import { useMenu } from "./useMenu.ts";
import "./model-picker.css";

export interface ModelPickerProps {
    /** `provider/id`, or "" when none is chosen. */
    value: string;
    /** What the button reads. */
    label: string;
    /** The button's tooltip. */
    title: string;
    /** For a screen reader: `Model`, `Default model`. */
    ariaLabel: string;
    /** `quiet` in the chat box's footer; `field` where a form's select stood. */
    look: "quiet" | "field";
    /** The row that chooses no model (`default model`); the chat box has none. */
    none?: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    /** The menu closed. Without it the focus returns to the button. */
    onDone?: () => void;
}

function ModelRowText({ row }: { row: ModelRow }) {
    return (
        <>
            <span className="mp-what">
                <span className="mp-id">{row.text}</span>
                {row.name !== "" && <span className="mp-name">{row.name}</span>}
                {!row.listed && <span className="mp-name">not in the list</span>}
                {row.fresh && <span className="mp-new">new</span>}
            </span>
            <span className="mp-facts">
                <span>{row.window}</span>
                <span className="mp-reasoning">{row.reasoning ? "reasoning" : ""}</span>
            </span>
        </>
    );
}

export function ModelPicker(props: ModelPickerProps) {
    const store = useModels();
    useEffect(loadModels, []);
    const menu = useMenu<HTMLSpanElement>(() => {
        forgetRefresh();
        if (props.onDone !== undefined) {
            props.onDone();
        } else {
            menu.ref.current?.querySelector("button")?.focus();
        }
    });
    // A list the daemon read again since the page loaded is seen when the menu opens.
    useEffect(() => {
        if (menu.open) {
            loadModels();
        }
    }, [menu.open]);
    const input = {
        models: store.models, current: props.value, uses: store.uses, fresh: store.fresh,
        none: props.none ?? null,
    };
    const line = footLine(store.models.length, store.readAt, store.outcome, new Date());
    const actions: PickerAction[] = [{
        key: "refresh",
        label: store.refreshing ? "Refreshing…" : "Refresh the model list",
        disabled: store.refreshing,
        run: refreshModelList,
    }];
    return (
        <span className="mp-place" data-look={props.look}>
            <PickerButton
                name="mp"
                menu={menu}
                label={props.label}
                ariaLabel={`${props.ariaLabel}: ${props.label}`}
                title={props.title}
                disabled={props.disabled === true}
            >
                <PickerMenu
                    name="mp"
                    label={props.ariaLabel}
                    find="Find a model"
                    list={(query) => modelMenu(input, query)}
                    rowKey={(row) => row.key}
                    chosen={(row) => row.value === props.value}
                    row={(row) => <ModelRowText row={row} />}
                    title={(row) => row.value}
                    status={(
                        <p className="mp-status" data-tone={line.warn ? "warn" : undefined}>
                            {line.text}
                        </p>
                    )}
                    actions={actions}
                    anchor={menu.ref}
                    onClose={menu.close}
                    onPick={(row) => {
                        props.onChange(row.value);
                        menu.close();
                    }}
                />
            </PickerButton>
        </span>
    );
}
