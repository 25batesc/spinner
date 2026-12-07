// What the Database panel draws of rows: the grid (a sticky header with each column's name,
// type and marks, one line per row) and an opened row as a list of column and value. Both
// only draw; the rules are in `database.ts`. Nothing here edits: a cell is text, a link to
// the row its foreign key names, or `hidden`.
import { useEffect, useRef, type KeyboardEvent } from "react";

import { DATABASE_COLUMNS_MAX } from "@spinner/protocol";
import type {
    DatabaseCell, DatabaseReference, DatabaseValueKind,
} from "@spinner/protocol";

import { copyText, drawCell, sortMark, wholeValue, type GridSort } from "./database.ts";
import { Icon, IconButton, type IconPath } from "./PaneHead.tsx";

/** A column as the grid draws it: a table's, or a query result's (which has no type). */
export interface GridColumn {
    name: string;
    kind: DatabaseValueKind;
    secret: boolean;
    type?: string;
    primary?: boolean;
    references?: DatabaseReference | null;
}

/** A table past this many columns keeps its first column in place while the rest scroll. */
const STICKY_COLUMNS_MIN = 50;

const KEY_MARK: IconPath = {
    path: "M5.5 6a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5M8 8.5h6M12 8.5V11M14 8.5v2",
};
const LINK_MARK: IconPath = { path: "M6.5 4.5h5v5M11.5 4.5L4.5 11.5" };
const EYE: IconPath = {
    path:
        "M1.5 8c2-3.3 4.2-4.5 6.5-4.5s4.5 1.2 6.5 4.5c-2 3.3-4.2 4.5-6.5 4.5S3.5 11.3 1.5 8" +
        "M8 6.2a1.8 1.8 0 1 0 0 3.6a1.8 1.8 0 0 0 0-3.6",
};

/** The cell under a foreign key: its value is the way to the row it names. */
function Value(props: {
    cell: DatabaseCell;
    hidden: boolean;
    reference: DatabaseReference | null | undefined;
    onFollow: ((reference: DatabaseReference, value: string) => void) | undefined;
}) {
    const drawn = drawCell(props.cell, props.hidden);
    const { reference, onFollow } = props;
    if (drawn.dim) {
        return <span className="db-dim">{drawn.text}</span>;
    }
    const value = copyText(props.cell);
    if (reference != null && onFollow !== undefined && value !== null && !drawn.cut) {
        return (
            <button
                type="button"
                className="ui-link db-follow"
                title={`Go to ${reference.table} where ${reference.column} is ${value}`}
                onClick={(event) => {
                    event.stopPropagation();
                    onFollow(reference, value);
                }}
            >
                {drawn.text}
            </button>
        );
    }
    return <>{drawn.text}</>;
}

/** The arrow keys move between the rows while one of them holds the focus. */
function rowKey(event: KeyboardEvent<HTMLTableRowElement>, open: () => void): void {
    const row = event.currentTarget;
    const next = event.key === "ArrowDown"
        ? row.nextElementSibling
        : event.key === "ArrowUp" ? row.previousElementSibling : null;
    if (next instanceof HTMLElement) {
        event.preventDefault();
        next.focus();
    } else if (event.key === "Enter") {
        event.preventDefault();
        open();
    }
}

export function RowsGrid(props: {
    label: string;
    columns: readonly GridColumn[];
    rows: readonly DatabaseCell[][];
    sort?: GridSort | null;
    onSort?: (column: string) => void;
    revealed: ReadonlySet<string>;
    onReveal: (column: string) => void;
    onOpen: (index: number) => void;
    onFollow?: (reference: DatabaseReference, value: string) => void;
}) {
    const { columns, rows, onSort } = props;
    const hidden = (column: GridColumn) => column.secret && !props.revealed.has(column.name);
    return (
        <table
            className="ui-table db-grid"
            aria-label={props.label}
            data-wide={columns.length > STICKY_COLUMNS_MIN ? "" : undefined}
        >
            <thead>
                <tr>
                    {columns.map((column) => (
                        <th
                            key={column.name}
                            aria-sort={sortMark(props.sort ?? null, column.name) === ""
                                ? undefined
                                : props.sort?.descending === true ? "descending" : "ascending"}
                        >
                            <span className="db-th">
                                <button
                                    type="button"
                                    className="db-col"
                                    disabled={onSort === undefined}
                                    title={onSort === undefined ? undefined : "Sort by this column"}
                                    onClick={() => onSort?.(column.name)}
                                >
                                    <span className="db-col-name">
                                        {column.name}
                                        {column.primary === true && (
                                            <span className="db-mark" title="Primary key">
                                                <Icon name={KEY_MARK} />
                                            </span>
                                        )}
                                        {column.references != null && (
                                            <span
                                                className="db-mark"
                                                title={`Foreign key to ${column.references.table}` +
                                                    `.${column.references.column}`}
                                            >
                                                <Icon name={LINK_MARK} />
                                            </span>
                                        )}
                                        {sortMark(props.sort ?? null, column.name)}
                                    </span>
                                    {column.type !== undefined && (
                                        <span className="db-type">{column.type}</span>
                                    )}
                                </button>
                                {column.secret && (
                                    <IconButton
                                        icon={EYE}
                                        className="db-eye"
                                        label={hidden(column)
                                            ? `Show ${column.name}`
                                            : `Hide ${column.name}`}
                                        active={!hidden(column)}
                                        onClick={() => props.onReveal(column.name)}
                                    />
                                )}
                            </span>
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((row, index) => (
                    <tr
                        // The rows of a page have no name of their own: a table may have no key.
                        key={index}
                        tabIndex={index === 0 ? 0 : -1}
                        onClick={() => props.onOpen(index)}
                        onKeyDown={(event) => rowKey(event, () => props.onOpen(index))}
                    >
                        {columns.map((column, at) => (
                            <td key={column.name} data-kind={column.kind}>
                                <Value
                                    cell={row[at] ?? null}
                                    hidden={hidden(column)}
                                    reference={column.references}
                                    onFollow={props.onFollow}
                                />
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/** One row as a list of column and value: long text and JSON whole, each value to copy. */
export function RowSheet(props: {
    title: string;
    columns: readonly GridColumn[];
    cells: readonly DatabaseCell[];
    revealed: ReadonlySet<string>;
    onReveal: (column: string) => void;
    onClose: () => void;
    onFollow?: (reference: DatabaseReference, value: string) => void;
}) {
    const sheet = useRef<HTMLDivElement>(null);
    useEffect(() => {
        sheet.current?.focus();
    }, []);
    const shown = props.columns.slice(0, DATABASE_COLUMNS_MAX);
    return (
        <div
            className="db-sheet"
            ref={sheet}
            tabIndex={-1}
            role="group"
            aria-label={props.title}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.stopPropagation();
                    props.onClose();
                }
            }}
        >
            <div className="ui-toolbar db-sheet-head">
                <button type="button" className="ui-btn" onClick={props.onClose}>
                    Back to rows
                </button>
                <span className="db-sheet-title">{props.title}</span>
            </div>
            <dl className="db-fields">
                {shown.map((column, index) => {
                    const cell = props.cells[index] ?? null;
                    const hidden = column.secret && !props.revealed.has(column.name);
                    const drawn = hidden ? drawCell(cell, true) : wholeValue(cell, column.kind);
                    const text = hidden ? null : copyText(cell);
                    const reference = column.references;
                    return (
                        <div className="db-field" key={column.name}>
                            <dt>
                                {column.name}
                                {column.type !== undefined && (
                                    <span className="db-type">{column.type}</span>
                                )}
                            </dt>
                            <dd>
                                <pre className={drawn.dim ? "db-value db-dim" : "db-value"}>
                                    {drawn.text}
                                </pre>
                                <span className="db-field-actions">
                                    {reference != null && text !== null
                                        && props.onFollow !== undefined && (
                                        <IconButton
                                            icon={LINK_MARK}
                                            label={`Go to ${reference.table} where ` +
                                                `${reference.column} is ${text}`}
                                            onClick={() => props.onFollow?.(reference, text)}
                                        />
                                    )}
                                    {column.secret && cell !== null && (
                                        <IconButton
                                            icon={EYE}
                                            label={hidden
                                                ? `Show ${column.name}`
                                                : `Hide ${column.name}`}
                                            active={!hidden}
                                            onClick={() => props.onReveal(column.name)}
                                        />
                                    )}
                                    {text !== null && (
                                        <IconButton
                                            icon="copy"
                                            label={`Copy ${column.name}`}
                                            onClick={() => {
                                                void navigator.clipboard.writeText(text);
                                            }}
                                        />
                                    )}
                                </span>
                            </dd>
                        </div>
                    );
                })}
            </dl>
        </div>
    );
}
