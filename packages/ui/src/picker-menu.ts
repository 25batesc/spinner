// The picker menu as data: what the project picker (`ProjectPicker.tsx`) and the model
// picker (`ModelPicker.tsx`) share besides their look. The keys a walk passes, the side the
// menu opens on and how far it moves to stay inside its pane. `PickerMenu.tsx` draws it.
import { stepIndex } from "./switching.ts";

/** A label over its rows; null draws the rows without one. */
export interface PickerGroup<Row> {
    label: string | null;
    rows: readonly Row[];
}

/** What a menu draws for a search text: the groups, then the dim lines under them. */
export interface PickerList<Row> {
    groups: readonly PickerGroup<Row>[];
    notes: readonly string[];
}

/** The space the menu keeps to the edge of its pane. */
export const PICKER_EDGE_PX = 8;

/** Under the button when the menu fits there or the room above is no larger; else above. */
export function menuSide(above: number, below: number, height: number): "above" | "below" {
    return height > below && above > below ? "above" : "below";
}

/**
 * How far the menu moves from its button's left edge so that it ends inside `[left, right]`:
 * 0 when it fits, negative to the left. A menu wider than the room starts at the room's left.
 */
export function menuShift(menuLeft: number, width: number, left: number, right: number): number {
    const over = menuLeft + width - (right - PICKER_EDGE_PX);
    if (over <= 0) {
        return 0;
    }
    return -Math.min(over, Math.max(0, menuLeft - left - PICKER_EDGE_PX));
}

/**
 * The key the mark stands on: `marked` while the menu still draws it, else the first key.
 * The rows change under the mark when he types or the list is read again.
 */
export function markedKey(keys: readonly string[], marked: string | null): string | null {
    return marked !== null && keys.includes(marked) ? marked : keys[0] ?? null;
}

/** The key one step from the mark, past the last to the first and back. */
export function walkKey(
    keys: readonly string[],
    marked: string | null,
    step: 1 | -1,
): string | null {
    const at = keys.indexOf(markedKey(keys, marked) ?? "");
    return keys[stepIndex(Math.max(0, at), at === -1 ? 0 : step, keys.length)] ?? null;
}
