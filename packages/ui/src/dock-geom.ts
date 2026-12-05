// Pixel fit and drop hits for the dock tree. Pure, like dock.ts. The tree module
// does not import this file, so the two do not cycle.
import {
    COLLAPSED_MIN_W,
    HANDLE_PX,
    MIN_GROUP_H,
    MIN_GROUP_W,
    OUTER_BAND_PX,
    TAB_ROW_PX,
    walk,
    type DockNode,
    type DockTree,
    type DropHit,
    type Edge,
    type Fit,
    type GroupHit,
    type HitRects,
    type MoveTarget,
} from "./dock.ts";

const EDGE_FRACTION = 0.22;

export interface Point {
    x: number;
    y: number;
}

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

function inside(point: Point, rect: Rect): boolean {
    return point.x >= rect.x && point.x < rect.x + rect.width
        && point.y >= rect.y && point.y < rect.y + rect.height;
}

/**
 * The set size of a subtree whose groups are all minimized, along the axis asked for, or
 * null when a group in it is open. A minimized group is `TAB_ROW_PX` on either axis.
 */
function fixedSize(
    node: DockNode, minimized: ReadonlySet<string>, horizontal: boolean,
): number | null {
    if (node.kind === "empty") {
        return null;
    }
    if (node.kind === "group") {
        return minimized.has(node.id) ? TAB_ROW_PX : null;
    }
    let total = HANDLE_PX * Math.max(0, node.children.length - 1);
    let widest = 0;
    for (const child of node.children) {
        const size = fixedSize(child, minimized, horizontal);
        if (size === null) {
            return null;
        }
        total += size;
        widest = Math.max(widest, size);
    }
    return (node.direction === "row") === horizontal ? total : widest;
}

/**
 * The children's sizes when some are minimized. Each open child keeps the size it has with
 * nothing minimized, and the room a minimized child gives up goes to the largest open one:
 * minimizing the previews widens the work area, not the sessions list. `unit` is the pixels
 * of one whole fraction, for a divider drag.
 */
function shares(
    available: number, mins: number[], sizes: number[], fixed: (number | null)[],
): { px: number[]; unit: number } {
    const open = fixed.flatMap((size, index) => (size === null ? [index] : []));
    const px = distribute(available, mins, sizes);
    if (open.length === fixed.length) {
        return { px, unit: available };
    }
    if (open.length === 0) {
        // A column of strips, or a row of tab rows: they share the room they were given.
        const taken = fixed.reduce<number>((total, size) => total + (size ?? 0), 0);
        const scale = taken > 0 ? available / taken : 0;
        return { px: fixed.map((size) => (size ?? 0) * scale), unit: 0 };
    }
    let spare = 0;
    fixed.forEach((size, index) => {
        if (size !== null) {
            spare += (px[index] ?? 0) - size;
            px[index] = size;
        }
    });
    let largest = open[0] ?? 0;
    for (const index of open) {
        if ((px[index] ?? 0) > (px[largest] ?? 0)) {
            largest = index;
        }
    }
    px[largest] = Math.max(0, (px[largest] ?? 0) + spare);
    return { px, unit: available };
}

function minMain(node: DockNode, collapsed: ReadonlySet<string>, horizontal: boolean): number {
    if (node.kind === "empty") {
        return 0;
    }
    if (node.kind === "group") {
        const closed = collapsed.has(node.id);
        if (horizontal) {
            return closed ? COLLAPSED_MIN_W : MIN_GROUP_W;
        }
        return closed ? TAB_ROW_PX : MIN_GROUP_H;
    }
    const handles = HANDLE_PX * Math.max(0, node.children.length - 1);
    const sum = node.children.reduce(
        (total, child) => total + minMain(child, collapsed, node.direction === "row"),
        0,
    );
    return sum + handles;
}

function distribute(available: number, mins: number[], sizes: number[]): number[] {
    const count = mins.length;
    if (count === 0) {
        return [];
    }
    if (available <= 0) {
        return Array.from({ length: count }, () => 0);
    }
    const minSum = mins.reduce((total, size) => total + size, 0);
    if (minSum >= available) {
        const scale = available / minSum;
        return mins.map((size) => size * scale);
    }
    const px = sizes.map((size) => size * available);
    for (let pass = 0; pass < count; pass += 1) {
        let deficit = 0;
        let flex = 0;
        for (let i = 0; i < count; i += 1) {
            const at = px[i] ?? 0;
            const floor = mins[i] ?? 0;
            if (at < floor) {
                deficit += floor - at;
                px[i] = floor;
            } else {
                flex += at - floor;
            }
        }
        if (deficit <= 0 || flex <= 0) {
            break;
        }
        for (let i = 0; i < count; i += 1) {
            const at = px[i] ?? 0;
            const floor = mins[i] ?? 0;
            if (at > floor) {
                px[i] = at - ((at - floor) / flex) * deficit;
            }
        }
    }
    const sum = px.reduce((total, size) => total + size, 0);
    if (sum > available && sum > 0) {
        const scale = available / sum;
        return px.map((size) => Math.max(0, size * scale));
    }
    return px.map((size) => Math.max(0, size));
}

function layout(
    node: DockNode,
    rect: Rect,
    collapsed: ReadonlySet<string>,
    minimized: ReadonlySet<string>,
    path: number[],
    out: Fit,
): void {
    if (node.kind === "empty") {
        return;
    }
    if (node.kind === "group") {
        const strip = rect.width <= TAB_ROW_PX + 0.5 ? "strip" as const : "row" as const;
        out.groups.push({
            id: node.id,
            ...rect,
            collapsed: collapsed.has(node.id) || minimized.has(node.id),
            ...(minimized.has(node.id) ? { minimized: strip } : {}),
        });
        return;
    }
    const horizontal = node.direction === "row";
    const main = horizontal ? rect.width : rect.height;
    const handles = HANDLE_PX * Math.max(0, node.children.length - 1);
    const fixed = node.children.map((child) => fixedSize(child, minimized, horizontal));
    const mins = node.children.map((child) => minMain(child, collapsed, horizontal));
    const { px: sizes, unit } = shares(Math.max(0, main - handles), mins, node.sizes, fixed);
    let offset = horizontal ? rect.x : rect.y;
    node.children.forEach((child, index) => {
        const size = sizes[index] ?? 0;
        const childRect = horizontal
            ? { x: offset, y: rect.y, width: size, height: rect.height }
            : { x: rect.x, y: offset, width: rect.width, height: size };
        if (index > 0) {
            out.dividers.push({
                path,
                index: index - 1,
                direction: node.direction,
                x: horizontal ? offset - HANDLE_PX : rect.x,
                y: horizontal ? rect.y : offset - HANDLE_PX,
                width: horizontal ? HANDLE_PX : rect.width,
                height: horizontal ? rect.height : HANDLE_PX,
                unit,
                fixed: fixed[index - 1] !== null || fixed[index] !== null,
            });
        }
        layout(child, childRect, collapsed, minimized, [...path, index], out);
        offset += size + HANDLE_PX;
    });
}

function overflows(frames: Fit, width: number, height: number): boolean {
    return frames.groups.some((frame) => (
        frame.x < -0.5 || frame.y < -0.5
        || frame.width < -0.5 || frame.height < -0.5
        || frame.x + frame.width > width + 0.5
        || frame.y + frame.height > height + 0.5
        || (!frame.collapsed && width >= MIN_GROUP_W
            && frame.width + 0.5 < Math.min(MIN_GROUP_W, width))
        || (!frame.collapsed && height >= MIN_GROUP_H
            && frame.height + 0.5 < Math.min(MIN_GROUP_H, height))
    ));
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Pixel rectangles for each group. When the area cannot hold every minimum, the
 * smallest groups collapse to their tab row, largest last. Nothing is negative.
 * A group in `minimizedIds` is its tabs only. When every group drawn is in it, none is
 * minimized: strips alone show nothing.
 */
export function fit(
    tree: DockTree, widthPx: number, heightPx: number, minimizedIds: ReadonlySet<string> = NONE,
): Fit {
    const width = Math.max(0, widthPx);
    const height = Math.max(0, heightPx);
    if (tree.root.kind === "empty") {
        return { groups: [], dividers: [] };
    }
    const collapsed = new Set<string>();
    const area = { x: 0, y: 0, width, height };
    let frames: Fit = { groups: [], dividers: [] };
    const groups = walk(tree).groups;
    const minimized = groups.every((entry) => minimizedIds.has(entry.id)) ? NONE : minimizedIds;
    for (let i = 0; i <= groups.length; i += 1) {
        frames = { groups: [], dividers: [] };
        layout(tree.root, area, collapsed, minimized, [], frames);
        if (!overflows(frames, width, height) || collapsed.size >= groups.length) {
            return frames;
        }
        const open = frames.groups
            .filter((frame) => !frame.collapsed)
            .sort((a, b) => a.width * a.height - b.width * b.height);
        const victim = open[0];
        if (victim === undefined) {
            break;
        }
        collapsed.add(victim.id);
    }
    return frames;
}

function outerEdge(area: Rect, point: Point): Edge | undefined {
    const left = point.x - area.x;
    const right = area.x + area.width - point.x;
    const up = point.y - area.y;
    const down = area.y + area.height - point.y;
    const near = Math.min(left, right, up, down);
    if (near > OUTER_BAND_PX) {
        return undefined;
    }
    if (near === left) {
        return "left";
    }
    if (near === right) {
        return "right";
    }
    if (near === up) {
        return "up";
    }
    return "down";
}

function tabIndex(group: GroupHit, x: number): number {
    if (group.tabs.length === 0) {
        return 0;
    }
    for (let i = 0; i < group.tabs.length; i += 1) {
        const tab = group.tabs[i];
        if (tab !== undefined && x < tab.x + tab.width / 2) {
            return i;
        }
    }
    return group.tabs.length;
}

function bodyEdge(group: GroupHit, point: Point): Edge | "centre" {
    const dx = (point.x - group.x) / Math.max(1, group.width);
    const dy = (point.y - group.y) / Math.max(1, group.height);
    const left = dx < EDGE_FRACTION;
    const right = dx > 1 - EDGE_FRACTION;
    const up = dy < EDGE_FRACTION;
    const down = dy > 1 - EDGE_FRACTION;
    if (!left && !right && !up && !down) {
        return "centre";
    }
    const xDist = left ? dx : right ? 1 - dx : 1;
    const yDist = up ? dy : down ? 1 - dy : 1;
    if (xDist <= yDist) {
        return left ? "left" : "right";
    }
    return up ? "up" : "down";
}

/** Which zone of which group, or the work area's outer edge, or null. */
export function dropTarget(rects: HitRects, point: Point): DropHit | null {
    if (!inside(point, rects.area)) {
        return null;
    }
    // A tab row wins over the outer band: the top of the work area is the tabs.
    const group = rects.groups.find((entry) => inside(point, entry));
    if (group !== undefined && point.y < group.y + TAB_ROW_PX) {
        return { kind: "reorder", group: group.id, index: tabIndex(group, point.x) };
    }
    const outer = outerEdge(rects.area, point);
    if (outer !== undefined) {
        return { kind: "outer", edge: outer };
    }
    if (group === undefined) {
        return null;
    }
    const edge = bodyEdge(group, point);
    if (edge === "centre") {
        return { kind: "join", group: group.id };
    }
    return { kind: "split", group: group.id, edge };
}

/** The neighbouring group in that direction, if one exists. Used by the tab menu. */
export function adjacentGroup(tree: DockTree, groupId: string, edge: Edge): string | undefined {
    const frames = fit(tree, 1600, 1000);
    const here = frames.groups.find((frame) => frame.id === groupId);
    if (here === undefined) {
        return undefined;
    }
    const cx = here.x + here.width / 2;
    const cy = here.y + here.height / 2;
    const candidates = frames.groups.filter((frame) => {
        if (frame.id === groupId) {
            return false;
        }
        const x = frame.x + frame.width / 2;
        const y = frame.y + frame.height / 2;
        if (edge === "left") {
            return x < cx - 8;
        }
        if (edge === "right") {
            return x > cx + 8;
        }
        if (edge === "up") {
            return y < cy - 8;
        }
        return y > cy + 8;
    });
    candidates.sort((a, b) => {
        const da = Math.abs(a.x - here.x) + Math.abs(a.y - here.y);
        const db = Math.abs(b.x - here.x) + Math.abs(b.y - here.y);
        return da - db;
    });
    return candidates[0]?.id;
}

export function hitToTarget(hit: DropHit): MoveTarget {
    if (hit.kind === "reorder") {
        return { group: hit.group, index: hit.index };
    }
    if (hit.kind === "join") {
        return { group: hit.group, index: 999 };
    }
    if (hit.kind === "split") {
        return { group: hit.group, edge: hit.edge };
    }
    return { edge: hit.edge };
}

/** Where a group goes when it is minimized: a strip at a side of the dock, or a tab row. */
export type MinimizeTo = "left" | "right" | "row";

/**
 * What minimizing `groupId` would give in a dock of this size. A group in a row becomes an
 * upright strip at the side it is nearer to, and a group in a column becomes its tab row.
 * Null when it cannot be minimized: the last open group stays open. The control reads this,
 * so it can say and show which of the two it does before he presses it.
 */
export function minimizeTo(
    tree: DockTree, widthPx: number, heightPx: number, minimizedIds: ReadonlySet<string>,
    groupId: string,
): MinimizeTo | null {
    const frame = fit(tree, widthPx, heightPx, new Set([...minimizedIds, groupId])).groups
        .find((entry) => entry.id === groupId);
    if (frame === undefined || frame.minimized === undefined) {
        return null;
    }
    if (frame.minimized === "row") {
        return "row";
    }
    return frame.x + frame.width / 2 < Math.max(0, widthPx) / 2 ? "left" : "right";
}
