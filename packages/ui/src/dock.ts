// The work area as a tree of splits and tab groups. Five panels each exist once.
// Pure: no React, no DOM. `normalize` is the only place the bounds are applied, and
// it is idempotent. A move that would pass a bound returns the same tree and a reason.
// Recursion is bounded: a trusted tree is at most 3 splits deep, and a walk of
// untrusted JSON stops at `WALK_LIMIT`.

export const PANELS = ["agents", "library", "services", "prs", "previews"] as const;

export type PanelId = (typeof PANELS)[number];

export type SplitDir = "row" | "column";

export type Edge = "left" | "right" | "up" | "down";

export const PANEL_LABELS: Record<PanelId, string> = {
    agents: "Agents",
    library: "Library",
    services: "Services",
    prs: "PRs",
    previews: "previews",
};

export interface DockGroup {
    kind: "group";
    id: string;
    panels: PanelId[];
    active: PanelId;
}

export interface DockSplit {
    kind: "split";
    id: string;
    direction: SplitDir;
    /** One fraction per child. They sum to 1. */
    sizes: number[];
    children: DockNode[];
}

export type DockNode = DockSplit | DockGroup;

export interface DockTree {
    root: DockNode;
}

/** A join or a reorder. `index` is where the panel lands in that group's tab row. */
export interface JoinTarget {
    group: string;
    index: number;
}

/** Split the named group; the panel's new group takes that side and half the space. */
export interface GroupEdgeTarget {
    group: string;
    edge: Edge;
}

/** Split the whole work area; the panel's new group takes that side. */
export interface RootEdgeTarget {
    edge: Edge;
}

export type MoveTarget = JoinTarget | GroupEdgeTarget | RootEdgeTarget;

export interface MoveOutcome {
    tree: DockTree;
    /** Set when the move was refused. The tree is the one that was passed in. */
    reason?: string;
}

export interface GroupFrame {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    collapsed: boolean;
}

export interface DividerFrame {
    /** Child indices from the root to this split. */
    path: number[];
    /** The child that sits before the divider. */
    index: number;
    direction: SplitDir;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Fit {
    groups: GroupFrame[];
    dividers: DividerFrame[];
}

export interface TabHit {
    panel: PanelId;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface GroupHit {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    tabs: TabHit[];
}

export interface HitRects {
    area: { x: number; y: number; width: number; height: number };
    groups: GroupHit[];
}

export type DropHit =
    | { kind: "reorder"; group: string; index: number }
    | { kind: "join"; group: string }
    | { kind: "split"; group: string; edge: Edge }
    | { kind: "outer"; edge: Edge };

/** Open group: never under this, unless the window itself is smaller. */
export const MIN_GROUP_W = 200;
export const MIN_GROUP_H = 120;
/** A collapsed group is its tab row. Matches `.ui-pane-head`. */
export const TAB_ROW_PX = 36;
export const HANDLE_PX = 6;
export const COLLAPSED_MIN_W = 96;
/** The band at the work area's edge that splits the root. */
export const OUTER_BAND_PX = 12;
const EDGE_FRACTION = 0.22;
const MAX_SPLITS = 3;
const MAX_GROUPS = 6;
const WALK_LIMIT = 8;
const MIN_FRACTION = 0.05;

const AGENTS_W = 640;
const PREVIEWS_W = 520;

function group(id: string, panels: PanelId[], active?: PanelId): DockGroup {
    return { kind: "group", id, panels, active: active ?? panels[0] ?? "agents" };
}

export const DEFAULT_TREE: DockTree = {
    root: {
        kind: "split",
        id: "s-main",
        direction: "row",
        sizes: [
            AGENTS_W / (AGENTS_W + PREVIEWS_W),
            PREVIEWS_W / (AGENTS_W + PREVIEWS_W),
        ],
        children: [
            group("g-work", ["agents", "library", "services"], "agents"),
            group("g-side", ["prs", "previews"], "previews"),
        ],
    },
};

/** His example: preview above the agent, library at the right. */
export const BUILD_TREE: DockTree = {
    root: {
        kind: "split",
        id: "s-build",
        direction: "row",
        sizes: [0.5, 0.5],
        children: [
            {
                kind: "split",
                id: "s-build-left",
                direction: "column",
                sizes: [0.5, 0.5],
                children: [
                    group("g-build-prev", ["previews"]),
                    group("g-build-agents", ["agents"]),
                ],
            },
            group("g-build-right", ["library", "prs", "services"], "library"),
        ],
    },
};

/** PRs wide at the left, agents at the right, previews below the PRs. */
export const REVIEW_TREE: DockTree = {
    root: {
        kind: "split",
        id: "s-review",
        direction: "row",
        sizes: [0.62, 0.38],
        children: [
            {
                kind: "split",
                id: "s-review-left",
                direction: "column",
                sizes: [0.68, 0.32],
                children: [
                    group("g-review-prs", ["prs"]),
                    group("g-review-prev", ["previews"]),
                ],
            },
            group("g-review-agents", ["agents", "library", "services"], "agents"),
        ],
    },
};

export const PRESETS = {
    Default: DEFAULT_TREE,
    Build: BUILD_TREE,
    Review: REVIEW_TREE,
} as const;

export type PresetName = keyof typeof PRESETS;

function isPanel(value: string): value is PanelId {
    return (PANELS as readonly string[]).includes(value);
}

function isEdge(value: string): value is Edge {
    return value === "left" || value === "right" || value === "up" || value === "down";
}

interface Walk {
    groups: DockGroup[];
    depth: number;
}

/** Groups in document order, and the deepest split count. Depth is asserted. */
export function walk(tree: DockTree): Walk {
    const groups: DockGroup[] = [];
    let depth = 0;
    const stack: { node: DockNode; splits: number }[] = [{ node: tree.root, splits: 0 }];
    let steps = 0;
    while (stack.length > 0 && steps < 64) {
        steps += 1;
        const item = stack.pop();
        if (item === undefined) {
            break;
        }
        if (item.node.kind === "group") {
            groups.push(item.node);
            continue;
        }
        depth = Math.max(depth, item.splits + 1);
        for (let i = item.node.children.length - 1; i >= 0; i -= 1) {
            const child = item.node.children[i];
            if (child !== undefined) {
                stack.push({ node: child, splits: item.splits + 1 });
            }
        }
    }
    return { groups, depth };
}

export function groupOf(tree: DockTree, panel: PanelId): string | undefined {
    return walk(tree).groups.find((entry) => entry.panels.includes(panel))?.id;
}

export function groupNode(tree: DockTree, id: string): DockGroup | undefined {
    return walk(tree).groups.find((entry) => entry.id === id);
}

function shares(count: number): number[] {
    if (count <= 0) {
        return [];
    }
    return Array.from({ length: count }, () => 1 / count);
}

function fixSizes(sizes: number[], count: number): number[] {
    if (count <= 0) {
        return [];
    }
    const raw = sizes.length === count
        ? sizes.map((size) => (Number.isFinite(size) && size > 0 ? size : 0))
        : [];
    const sum = raw.reduce((total, size) => total + size, 0);
    if (sum <= 0) {
        return shares(count);
    }
    return raw.map((size) => size / sum);
}

function panelsIn(node: DockNode): PanelId[] {
    if (node.kind === "group") {
        return node.panels;
    }
    const found: PanelId[] = [];
    const stack: DockNode[] = [node];
    let steps = 0;
    while (stack.length > 0 && steps < 64) {
        steps += 1;
        const current = stack.pop();
        if (current === undefined) {
            break;
        }
        if (current.kind === "group") {
            found.push(...current.panels);
        } else {
            for (let i = current.children.length - 1; i >= 0; i -= 1) {
                const child = current.children[i];
                if (child !== undefined) {
                    stack.push(child);
                }
            }
        }
    }
    return found;
}

function freshGroup(id: string, panels: PanelId[]): DockGroup {
    const list = panels.filter((panel, index) => panels.indexOf(panel) === index);
    const active = list[0] ?? "agents";
    return { kind: "group", id, panels: list.length > 0 ? list : ["agents"], active };
}

/** Drop unknown and duplicate panels. The first occurrence wins. */
function dedupe(node: DockNode, seen: Set<PanelId>, depth: number): DockNode | undefined {
    if (depth > WALK_LIMIT) {
        return undefined;
    }
    if (node.kind === "group") {
        const panels = node.panels.filter((panel) => {
            if (!isPanel(panel) || seen.has(panel)) {
                return false;
            }
            seen.add(panel);
            return true;
        });
        if (panels.length === 0) {
            return undefined;
        }
        const active = panels.includes(node.active) ? node.active : panels[0] ?? "agents";
        return { ...node, panels, active };
    }
    const children: DockNode[] = [];
    for (const child of node.children) {
        const next = dedupe(child, seen, depth + 1);
        if (next !== undefined) {
            children.push(next);
        }
    }
    if (children.length === 0) {
        return undefined;
    }
    return {
        ...node,
        children,
        sizes: fixSizes(node.sizes, children.length),
    };
}

function unwrap(node: DockNode, depth: number): DockNode {
    if (depth > WALK_LIMIT || node.kind === "group") {
        return node;
    }
    const children = node.children.map((child) => unwrap(child, depth + 1));
    if (children.length === 1 && children[0] !== undefined) {
        return children[0];
    }
    return { ...node, children, sizes: fixSizes(node.sizes, children.length) };
}

/** A split inside a split of the same direction becomes one split. */
function flatten(node: DockNode, depth: number): DockNode {
    if (depth > WALK_LIMIT || node.kind === "group") {
        return node;
    }
    const children = node.children.map((child) => flatten(child, depth + 1));
    const sized = children.map((child, index) => ({
        child,
        size: node.sizes[index] ?? 0,
    }));
    const flat: { child: DockNode; size: number }[] = [];
    for (const entry of sized) {
        if (entry.child.kind === "split" && entry.child.direction === node.direction) {
            entry.child.children.forEach((child, index) => {
                flat.push({ child, size: entry.size * (entry.child.kind === "split"
                    ? (entry.child.sizes[index] ?? 0) : 0) });
            });
        } else {
            flat.push(entry);
        }
    }
    return {
        ...node,
        children: flat.map((entry) => entry.child),
        sizes: fixSizes(flat.map((entry) => entry.size), flat.length),
    };
}

function firstGroup(node: DockNode, depth: number): DockGroup | undefined {
    if (depth > WALK_LIMIT) {
        return undefined;
    }
    if (node.kind === "group") {
        return node;
    }
    for (const child of node.children) {
        const found = firstGroup(child, depth + 1);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
}

function mapGroup(
    node: DockNode,
    id: string,
    next: DockGroup,
    depth: number,
): DockNode {
    if (depth > WALK_LIMIT) {
        return node;
    }
    if (node.kind === "group") {
        return node.id === id ? next : node;
    }
    return {
        ...node,
        children: node.children.map((child) => mapGroup(child, id, next, depth + 1)),
    };
}

function addMissing(node: DockNode): DockNode {
    const have = new Set(panelsIn(node));
    const missing = PANELS.filter((panel) => !have.has(panel));
    if (missing.length === 0) {
        return node;
    }
    const first = firstGroup(node, 0);
    if (first === undefined) {
        return freshGroup("g-main", [...PANELS]);
    }
    return mapGroup(node, first.id, {
        ...first,
        panels: [...first.panels, ...missing],
    }, 0);
}

function collapseSplit(node: DockSplit): DockGroup {
    return freshGroup(node.id, panelsIn(node));
}

/** A split past the third level becomes one group, so a saved tree cannot break the window. */
function capDepth(node: DockNode, splits: number): DockNode {
    if (node.kind === "group") {
        return node;
    }
    if (splits >= MAX_SPLITS) {
        return collapseSplit(node);
    }
    return {
        ...node,
        children: node.children.map((child) => {
            if (child.kind === "split" && splits + 1 >= MAX_SPLITS) {
                return collapseSplit(child);
            }
            return capDepth(child, splits + 1);
        }),
    };
}

function removeIds(node: DockNode, drop: Set<string>, depth: number): DockNode | undefined {
    if (depth > WALK_LIMIT) {
        return undefined;
    }
    if (node.kind === "group") {
        return drop.has(node.id) ? undefined : node;
    }
    const children: DockNode[] = [];
    for (const child of node.children) {
        const next = removeIds(child, drop, depth + 1);
        if (next !== undefined) {
            children.push(next);
        }
    }
    if (children.length === 0) {
        return undefined;
    }
    return { ...node, children, sizes: fixSizes(node.sizes, children.length) };
}

function capGroups(node: DockNode): DockNode {
    const groups = walk({ root: node }).groups;
    if (groups.length <= MAX_GROUPS) {
        return node;
    }
    const sink = groups[MAX_GROUPS - 1];
    if (sink === undefined) {
        return node;
    }
    const extra = groups.slice(MAX_GROUPS).flatMap((entry) => entry.panels);
    const drop = new Set(groups.slice(MAX_GROUPS).map((entry) => entry.id));
    const withExtra = mapGroup(node, sink.id, {
        ...sink,
        panels: [...sink.panels, ...extra],
    }, 0);
    return removeIds(withExtra, drop, 0) ?? withExtra;
}

function uniqueIds(node: DockNode, used: Set<string>, prefix: string, depth: number): DockNode {
    if (depth > WALK_LIMIT) {
        return node;
    }
    let id = node.id;
    if (id.length === 0 || used.has(id)) {
        let n = used.size + 1;
        id = `${prefix}${n}`;
        while (used.has(id) && n < 80) {
            n += 1;
            id = `${prefix}${n}`;
        }
    }
    used.add(id);
    if (node.kind === "group") {
        return { ...node, id };
    }
    return {
        ...node,
        id,
        children: node.children.map((child) => uniqueIds(child, used, "g", depth + 1)),
    };
}

function passes(node: DockNode): DockNode {
    const deduped = dedupe(node, new Set(), 0) ?? freshGroup("g-main", [...PANELS]);
    const flat = flatten(unwrap(deduped, 0), 0);
    const filled = addMissing(unwrap(flat, 0));
    const capped = unwrap(flatten(capGroups(capDepth(filled, 0)), 0), 0);
    return uniqueIds(capped, new Set(), "s", 0);
}

/** Every rule of the design. Running it twice changes nothing. */
export function normalize(tree: DockTree): DockTree {
    let root = tree.root;
    for (let i = 0; i < 6; i += 1) {
        const next = passes(root);
        if (JSON.stringify(next) === JSON.stringify(root)) {
            return { root: next };
        }
        root = next;
    }
    return { root };
}

function replaceAt(node: DockNode, path: number[], next: DockNode, depth: number): DockNode {
    if (path.length === 0 || depth > WALK_LIMIT) {
        return next;
    }
    if (node.kind === "group") {
        return node;
    }
    const index = path[0] ?? 0;
    return {
        ...node,
        children: node.children.map((child, i) => (
            i === index ? replaceAt(child, path.slice(1), next, depth + 1) : child
        )),
    };
}

function pathOf(tree: DockTree, id: string): number[] | undefined {
    const stack: { node: DockNode; path: number[] }[] = [{ node: tree.root, path: [] }];
    let steps = 0;
    while (stack.length > 0 && steps < 64) {
        steps += 1;
        const item = stack.pop();
        if (item === undefined) {
            break;
        }
        if (item.node.id === id) {
            return item.path;
        }
        if (item.node.kind === "split") {
            for (let i = item.node.children.length - 1; i >= 0; i -= 1) {
                const child = item.node.children[i];
                if (child !== undefined) {
                    stack.push({ node: child, path: [...item.path, i] });
                }
            }
        }
    }
    return undefined;
}

function nodeAt(node: DockNode, path: number[], depth: number): DockNode | undefined {
    if (path.length === 0 || depth > WALK_LIMIT) {
        return node;
    }
    if (node.kind === "group") {
        return undefined;
    }
    const child = node.children[path[0] ?? -1];
    if (child === undefined) {
        return undefined;
    }
    return nodeAt(child, path.slice(1), depth + 1);
}

function withoutPanel(node: DockNode, panel: PanelId, depth: number): DockNode {
    if (depth > WALK_LIMIT) {
        return node;
    }
    if (node.kind === "group") {
        const panels = node.panels.filter((entry) => entry !== panel);
        if (panels.length === node.panels.length) {
            return node;
        }
        const active = panels.includes(node.active) ? node.active : panels[0] ?? "agents";
        return { ...node, panels, active };
    }
    return {
        ...node,
        children: node.children.map((child) => withoutPanel(child, panel, depth + 1)),
    };
}

function nextId(tree: DockTree, prefix: string): string {
    const used = new Set<string>();
    const stack: DockNode[] = [tree.root];
    let steps = 0;
    while (stack.length > 0 && steps < 64) {
        steps += 1;
        const node = stack.pop();
        if (node === undefined) {
            break;
        }
        used.add(node.id);
        if (node.kind === "split") {
            stack.push(...node.children);
        }
    }
    for (let n = 1; n < 80; n += 1) {
        const id = `${prefix}${n}`;
        if (!used.has(id)) {
            return id;
        }
    }
    return `${prefix}x`;
}

function directionOf(edge: Edge): SplitDir {
    return edge === "left" || edge === "right" ? "row" : "column";
}

function beforeEdge(edge: Edge): boolean {
    return edge === "left" || edge === "up";
}

function splitBeside(node: DockNode, edge: Edge, panel: PanelId, ids: {
    group: string;
    split: string;
}): DockSplit {
    const fresh = group(ids.group, [panel], panel);
    const leading = beforeEdge(edge);
    return {
        kind: "split",
        id: ids.split,
        direction: directionOf(edge),
        sizes: [0.5, 0.5],
        children: leading ? [fresh, node] : [node, fresh],
    };
}

/** Empty groups gone, same-direction splits merged, bounds not yet forced. */
function settled(tree: DockTree): DockTree {
    const node = dedupe(tree.root, new Set(), 0) ?? freshGroup("g-main", [...PANELS]);
    return { root: unwrap(flatten(node, 0), 0) };
}

function overBounds(tree: DockTree): string | undefined {
    const { groups, depth } = walk(settled(tree));
    if (groups.length > MAX_GROUPS) {
        return "That would make a seventh group.";
    }
    if (depth > MAX_SPLITS) {
        return "That would nest splits more than three deep.";
    }
    return undefined;
}

function finish(original: DockTree, candidate: DockTree): MoveOutcome {
    const reason = overBounds(candidate);
    if (reason !== undefined) {
        return { tree: original, reason };
    }
    const next = normalize(candidate);
    if (JSON.stringify(structure(next)) === JSON.stringify(structure(original))) {
        return { tree: original };
    }
    return { tree: next };
}

/** Structure without ids, so a no-op move keeps the same tree. */
function structure(tree: DockTree): unknown {
    const strip = (node: DockNode): unknown => {
        if (node.kind === "group") {
            return { kind: "group", panels: node.panels, active: node.active };
        }
        return {
            kind: "split",
            direction: node.direction,
            sizes: node.sizes.map((size) => Math.round(size * 1000) / 1000),
            children: node.children.map(strip),
        };
    };
    return strip(tree.root);
}

export function sameLayout(a: DockTree, b: DockTree): boolean {
    return JSON.stringify(structure(normalize(a))) === JSON.stringify(structure(normalize(b)));
}

function insert(tree: DockTree, panel: PanelId, groupId: string, index: number): DockTree {
    const target = groupNode(tree, groupId);
    if (target === undefined) {
        return tree;
    }
    const removed = withoutPanel(tree.root, panel, 0);
    const host = groupNode({ root: removed }, groupId) ?? target;
    const at = Math.max(0, Math.min(index, host.panels.length));
    const panels = [...host.panels];
    panels.splice(at, 0, panel);
    const active = panel;
    const placed = mapGroup(removed, host.id, { ...host, panels, active }, 0);
    return { root: placed };
}

function isJoin(target: MoveTarget): target is JoinTarget {
    return "group" in target && "index" in target;
}

function isGroupEdge(target: MoveTarget): target is GroupEdgeTarget {
    return "group" in target && "edge" in target;
}

export function movePanel(tree: DockTree, panel: PanelId, target: MoveTarget): MoveOutcome {
    if (groupOf(tree, panel) === undefined) {
        return { tree, reason: "That panel is not in the layout." };
    }
    if (isJoin(target)) {
        if (groupNode(tree, target.group) === undefined) {
            return { tree, reason: "That group is not in the layout." };
        }
        // The mark is drawn on the row that still holds the dragged tab.
        const from = groupOf(tree, panel);
        const host = from === undefined ? undefined : groupNode(tree, from);
        const old = host?.panels.indexOf(panel) ?? -1;
        const index = host?.id === target.group && old >= 0 && old < target.index
            ? target.index - 1
            : target.index;
        return finish(tree, insert(tree, panel, target.group, index));
    }
    const edge = target.edge;
    if (!isEdge(edge)) {
        return { tree, reason: "That drop does not land." };
    }
    const removed = withoutPanel(tree.root, panel, 0);
    const ids = { group: nextId(tree, "g"), split: nextId(tree, "s") };
    if (isGroupEdge(target)) {
        const path = pathOf({ root: removed }, target.group) ?? pathOf(tree, target.group);
        const host = path === undefined ? undefined : nodeAt(removed, path, 0);
        if (path === undefined || host === undefined || host.kind !== "group") {
            return { tree, reason: "That group is not in the layout." };
        }
        const split = splitBeside(host, edge, panel, ids);
        return finish(tree, { root: replaceAt(removed, path, split, 0) });
    }
    return finish(tree, { root: splitBeside(removed, edge, panel, ids) });
}

export function setActive(tree: DockTree, panel: PanelId): DockTree {
    const id = groupOf(tree, panel);
    const host = id === undefined ? undefined : groupNode(tree, id);
    if (host === undefined || host.active === panel) {
        return tree;
    }
    return { root: mapGroup(tree.root, host.id, { ...host, active: panel }, 0) };
}

function clampFractions(sizes: number[]): number[] {
    const count = sizes.length;
    if (count === 0) {
        return [];
    }
    const floor = Math.min(MIN_FRACTION, 1 / count);
    const raised = sizes.map((size) => Math.max(floor, Number.isFinite(size) ? size : 0));
    return fixSizes(raised, count);
}

export function sizesAt(tree: DockTree, path: readonly number[]): number[] | undefined {
    const node = nodeAt(tree.root, [...path], 0);
    return node?.kind === "split" ? node.sizes : undefined;
}

/** Moves the boundary after `index` by a fraction of the split. Stops at the floor. */
export function nudgeSizes(sizes: number[], index: number, delta: number): number[] {
    const left = sizes[index];
    const right = sizes[index + 1];
    if (left === undefined || right === undefined) {
        return sizes;
    }
    if (left + delta < MIN_FRACTION || right - delta < MIN_FRACTION) {
        return sizes;
    }
    const next = [...sizes];
    next[index] = left + delta;
    next[index + 1] = right - delta;
    return next;
}

/** `path` is the child indices from the root to the split. Sizes are fractions. */
export function resize(tree: DockTree, path: readonly number[], sizes: number[]): DockTree {
    const node = nodeAt(tree.root, [...path], 0);
    if (node === undefined || node.kind !== "split" || sizes.length !== node.children.length) {
        return tree;
    }
    const next: DockSplit = { ...node, sizes: clampFractions([...sizes]) };
    if (path.length === 0) {
        return { root: next };
    }
    return { root: replaceAt(tree.root, [...path], next, 0) };
}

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

function minMain(node: DockNode, collapsed: ReadonlySet<string>, horizontal: boolean): number {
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
    path: number[],
    out: Fit,
): void {
    if (node.kind === "group") {
        out.groups.push({
            id: node.id,
            ...rect,
            collapsed: collapsed.has(node.id),
        });
        return;
    }
    const horizontal = node.direction === "row";
    const main = horizontal ? rect.width : rect.height;
    const handles = HANDLE_PX * Math.max(0, node.children.length - 1);
    const mins = node.children.map((child) => minMain(child, collapsed, horizontal));
    const sizes = distribute(Math.max(0, main - handles), mins, node.sizes);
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
            });
        }
        layout(child, childRect, collapsed, [...path, index], out);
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

/**
 * Pixel rectangles for each group. When the area cannot hold every minimum, the
 * smallest groups collapse to their tab row, largest last. Nothing is negative.
 */
export function fit(tree: DockTree, widthPx: number, heightPx: number): Fit {
    const width = Math.max(0, widthPx);
    const height = Math.max(0, heightPx);
    const collapsed = new Set<string>();
    const area = { x: 0, y: 0, width, height };
    let frames: Fit = { groups: [], dividers: [] };
    const groups = walk(tree).groups;
    for (let i = 0; i <= groups.length; i += 1) {
        frames = { groups: [], dividers: [] };
        layout(tree.root, area, collapsed, [], frames);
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

interface JsonObject {
    [key: string]: JsonValue;
}

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

function isObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPanels(value: unknown): PanelId[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const panels: PanelId[] = [];
    for (const entry of value) {
        if (typeof entry !== "string" || !isPanel(entry)) {
            return undefined;
        }
        panels.push(entry);
    }
    return panels;
}

function readNode(value: unknown, depth: number): DockNode | undefined {
    if (depth > WALK_LIMIT || !isObject(value) || typeof value["kind"] !== "string") {
        return undefined;
    }
    const id = typeof value["id"] === "string" ? value["id"] : "";
    if (value["kind"] === "group") {
        const panels = readPanels(value["panels"]);
        if (panels === undefined) {
            return undefined;
        }
        const active = typeof value["active"] === "string" && isPanel(value["active"])
            ? value["active"]
            : panels[0] ?? "agents";
        return { kind: "group", id, panels, active };
    }
    if (value["kind"] !== "split") {
        return undefined;
    }
    const direction = value["direction"];
    if (direction !== "row" && direction !== "column" || !Array.isArray(value["children"])) {
        return undefined;
    }
    const children: DockNode[] = [];
    for (const child of value["children"]) {
        const node = readNode(child, depth + 1);
        if (node === undefined) {
            return undefined;
        }
        children.push(node);
    }
    const sizes = Array.isArray(value["sizes"])
        ? value["sizes"].filter((size): size is number => typeof size === "number")
        : [];
    return { kind: "split", id, direction, sizes, children };
}

function nodeJson(node: DockNode): JsonObject {
    if (node.kind === "group") {
        return { kind: "group", id: node.id, panels: node.panels, active: node.active };
    }
    return {
        kind: "split",
        id: node.id,
        direction: node.direction,
        sizes: node.sizes,
        children: node.children.map(nodeJson),
    };
}

export function serialize(tree: DockTree): JsonObject {
    return { root: nodeJson(tree.root) };
}

/** Anything malformed is the default tree. Never throws. */
export function parse(value: unknown): DockTree {
    const root = isObject(value) && "root" in value ? value["root"] : value;
    const node = readNode(root, 0);
    if (node === undefined) {
        return DEFAULT_TREE;
    }
    return normalize({ root: node });
}

function finiteWidth(value: unknown, fallback: number): number {
    if (!isObject(value)) {
        return fallback;
    }
    const width = value["width"];
    return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : fallback;
}

/**
 * Today's three-pane record becomes the default tree. The agents and previews
 * widths become the two sizes; the side panel is not a work panel.
 */
export function fromLegacy(record: unknown): DockTree {
    if (!isObject(record)) {
        return DEFAULT_TREE;
    }
    const panes = record["panes"];
    if (!isObject(panes)) {
        return DEFAULT_TREE;
    }
    const agents = finiteWidth(panes["agents"], AGENTS_W);
    const previews = finiteWidth(panes["previews"], PREVIEWS_W);
    const sum = agents + previews;
    const root = DEFAULT_TREE.root;
    if (root.kind !== "split") {
        return DEFAULT_TREE;
    }
    return normalize({
        root: { ...root, sizes: [agents / sum, previews / sum] },
    });
}

export const DOCK_STORAGE_KEY = "spinner.dock.v1";
export const LEGACY_LAYOUT_KEY = "spinner.layout.v2";

export interface DockStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface StoredDock {
    tree: DockTree;
    /** Group id filling the work area, or null. A flag beside the tree, not a tree edit. */
    maximized: string | null;
}

export function loadDock(storage: DockStorage | undefined): StoredDock {
    try {
        const raw = storage?.getItem(DOCK_STORAGE_KEY);
        if (raw !== null && raw !== undefined) {
            const parsed: unknown = JSON.parse(raw);
            if (isObject(parsed)) {
                const tree = parse(parsed["tree"]);
                const max = parsed["maximized"];
                const maximized = typeof max === "string" && groupNode(tree, max) !== undefined
                    ? max : null;
                return { tree, maximized };
            }
        }
    } catch {
        // Fall through to the old record or the default.
    }
    try {
        const legacy = storage?.getItem(LEGACY_LAYOUT_KEY);
        if (legacy !== null && legacy !== undefined) {
            return { tree: fromLegacy(JSON.parse(legacy)), maximized: null };
        }
    } catch {
        return { tree: DEFAULT_TREE, maximized: null };
    }
    return { tree: DEFAULT_TREE, maximized: null };
}

export function saveDock(storage: DockStorage | undefined, stored: StoredDock): void {
    try {
        storage?.setItem(DOCK_STORAGE_KEY, JSON.stringify({
            tree: serialize(stored.tree),
            maximized: stored.maximized,
        }));
    } catch {
        // Private mode or a full quota: the layout lasts for this page only.
    }
}

export function toggleMaximize(stored: StoredDock, groupId: string): StoredDock {
    if (groupNode(stored.tree, groupId) === undefined) {
        return stored;
    }
    return {
        tree: stored.tree,
        maximized: stored.maximized === groupId ? null : groupId,
    };
}
