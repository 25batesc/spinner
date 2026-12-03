// The project of a new session, in the start box's footer row: the picker menu
// (`PickerMenu.tsx`) with `No project`, the projects (the last used first) and, at its
// foot, the two ways to a project that is not there yet.
import { PickerButton, PickerMenu, type PickerAction } from "./PickerMenu.tsx";
import type { PickerList } from "./picker-menu.ts";
import { boundRows, filterRows, pickerLabel, type PickerRow } from "./project-picker.ts";
import { useMenu } from "./useMenu.ts";
import "./project-picker.css";

export interface ProjectPickerProps {
    rows: readonly PickerRow[];
    /** The draft's project: a spec's path, or "" for none. */
    value: string;
    onChange: (value: string) => void;
    /** The menu closed: the caller puts the focus back in the text. */
    onDone: () => void;
    onImport: () => void;
    /** Asks Spinner to set up a project, as the Projects page does. */
    onAsk: () => void;
}

/** The rows whose name holds the search, up to the bound, and one line for what is left. */
function projectList(rows: readonly PickerRow[], query: string): PickerList<PickerRow> {
    const { shown, hidden } = boundRows(filterRows(rows, query));
    const notes: string[] = [];
    if (shown.length === 0) {
        notes.push(`No project matches “${query.trim()}”.`);
    }
    if (hidden > 0) {
        notes.push(`${hidden} more not shown. Type to find one.`);
    }
    return { groups: [{ label: null, rows: shown }], notes };
}

export function ProjectPicker(props: ProjectPickerProps) {
    const menu = useMenu<HTMLSpanElement>(props.onDone);
    const leave = (then: () => void) => () => {
        menu.close();
        then();
    };
    const actions: PickerAction[] = [
        { key: "import", label: "Import a project file…", run: leave(props.onImport) },
        { key: "ask", label: "Ask Spinner to set up a project", run: leave(props.onAsk) },
    ];
    const label = pickerLabel(props.rows, props.value);
    return (
        <PickerButton
            name="pp"
            menu={menu}
            label={label}
            ariaLabel={`Project: ${label}`}
            title="Project"
        >
            <PickerMenu
                name="pp"
                label="Project"
                find="Find a project"
                list={(query) => projectList(props.rows, query)}
                rowKey={(row) => row.value}
                chosen={(row) => row.value === props.value}
                row={(row) => (
                    <>
                        <span className="pp-name">{row.name}</span>
                        <span className="pp-fact">{row.fact}</span>
                    </>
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
    );
}
