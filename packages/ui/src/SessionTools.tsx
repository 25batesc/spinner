// The row above a list of sessions: a search box, and the sort and the filter behind one
// small icon (the operator's word of 2026-12-01: two selects took a row of their own for
// choices he rarely changes). The icon is lit while a choice is not the default, so a
// filtered list never looks like the whole list. Under the two is `Group by project`, which
// hides nothing and so does not light the icon. The sessions list draws it in its head.
import type { Ref } from "react";

import { Icon, IconButton } from "./PaneHead.tsx";
import {
    cardsChanged, type CardFilter, type CardsChoice, type CardSort,
} from "./session-cards.ts";
import { useMenu } from "./useMenu.ts";

const SORT_LABELS: Record<CardSort, string> = {
    changed: "Last changed by you", worked: "Last worked", name: "Name", cost: "Cost",
    needs: "Needs you first",
};
const FILTER_LABELS: Record<CardFilter, string> = {
    active: "Active", up: "Stack up", needs: "Needs you", archived: "Archived",
};

export interface SessionToolsProps {
    query: string;
    onQuery: (query: string) => void;
    placeholder: string;
    choice: CardsChoice;
    sorts: readonly CardSort[];
    filters: readonly CardFilter[];
    onSort: (sort: CardSort) => void;
    onFilter: (filter: CardFilter) => void;
    onGrouped: (grouped: boolean) => void;
    /** The search box, for the caller that moves the focus to it (`⌘K` outside a session). */
    inputRef?: Ref<HTMLInputElement>;
}

export function SessionTools(props: SessionToolsProps) {
    const { choice } = props;
    const menu = useMenu<HTMLDivElement>();
    const changed = cardsChanged(choice);
    const chosen = `${SORT_LABELS[choice.sort]}, ${FILTER_LABELS[choice.filter]}`;
    const item = (label: string, on: boolean, pick: () => void) => (
        <button
            key={label}
            type="button"
            className="ui-menu-item"
            role="menuitemradio"
            aria-checked={on}
            onClick={pick}
        >
            <span className="sc-check">{on && <Icon name="check" />}</span>
            {label}
        </button>
    );
    return (
        <div className="sc-tools" ref={menu.ref}>
            <label className="sc-search">
                <Icon name="search" />
                <input
                    ref={props.inputRef}
                    type="search"
                    value={props.query}
                    onChange={(event) => props.onQuery(event.target.value)}
                    placeholder={props.placeholder}
                    aria-label="Search sessions"
                />
            </label>
            <IconButton
                icon="filter"
                label={changed ? `Sort and filter: ${chosen}` : "Sort and filter"}
                active={menu.open || changed}
                onClick={menu.toggle}
            />
            {menu.open && (
                <div className="ui-menu sc-sort-menu" role="menu">
                    <p className="ui-label">Sort</p>
                    {props.sorts.map((sort) =>
                        item(SORT_LABELS[sort], choice.sort === sort, () => props.onSort(sort)))}
                    <p className="ui-label">Show</p>
                    {props.filters.map((filter) =>
                        item(FILTER_LABELS[filter], choice.filter === filter,
                            () => props.onFilter(filter)))}
                    <div className="sl-menu-foot">
                        <button
                            type="button"
                            className="ui-menu-item"
                            role="menuitemcheckbox"
                            aria-checked={choice.grouped}
                            onClick={() => props.onGrouped(!choice.grouped)}
                        >
                            <span className="sc-check">
                                {choice.grouped && <Icon name="check" />}
                            </span>
                            Group by project
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
