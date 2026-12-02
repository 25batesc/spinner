// The work area as a tree of splits and tab groups. Each panel exists at most once: the
// base's nine, and the panels of the plugins in this build (`plugins.ts`, registered
// before the first tree is read). The tree holds only the open ones. No React, no DOM.
// `normalize` is the only place the bounds are applied, and it is idempotent. A move that
// would pass a bound returns the same tree and a reason. Recursion is bounded: a trusted
// tree is at most 4 splits deep, and a walk of untrusted JSON stops at `WALK_LIMIT`.
import { terminal_slot_number, terminal_slots } from "@spinner/protocol";

import { pluginPanels } from "./plugins.ts";

/** The base's panels. `allPanels` adds the plugins'. */
export const PANELS = [
    "sessions", "projects", "settings",
    "agents", "library", "services", "prs", "previews", "terminal",
] as const;

export type BasePanelId = (typeof PANELS)[number];

/** A base panel, or the id of a panel a plugin of this build adds. */
export type PanelId = string;

/** The base's views of the app, not of the selected session. */
export const GLOBAL_PANELS = ["sessions", "projects", "settings"] as const;

/** The Terminal panels after the first: `terminal-2` … up to the protocol's bound. */
export const MORE_TERMINALS: readonly PanelId[] = terminal_slots().slice(1);

/**
 * Every panel of this build: Sessions, the plugins' panels, the rest of the base's, then
 * the further Terminal panels. A stored layout that names a panel outside this list (a
 * `terminal-40` from a build with a higher bound) loses only that panel.
 */
export function allPanels(): PanelId[] {
    const [first, ...rest] = PANELS;
    return [first, ...pluginPanels().map((panel) => panel.id), ...rest, ...MORE_TERMINALS];
}

/** The Terminal panels the tree shows, in slot order. */
export function openTerminals(tree: DockTree): PanelId[] {
    return terminal_slots().filter((slot) => isOpen(tree, slot));
}

/** The views of the app, in the order the Layout menu and the rail list them. */
export function globalPanels(): PanelId[] {
    const [first, ...rest] = GLOBAL_PANELS;
    return [first, ...pluginPanels().map((panel) => panel.id), ...rest];
}

function isPluginPanel(panel: PanelId): boolean {
    return pluginPanels().some((entry) => entry.id === panel);
}

export type SplitDir = "row" | "column";

export type Edge = "left" | "right" | "up" | "down";

export const PANEL_LABELS: Record<BasePanelId, string> = {
    sessions: "Sessions",
    projects: "Projects",
    settings: "Settings",
    agents: "Agents",
    library: "Library",
    services: "Services",
    prs: "PRs",
    previews: "previews",
    terminal: "Terminal",
};

/** The tab's label: the base's, or the one the panel's plugin gave. */
export function panelLabel(panel: PanelId): string {
    const base = PANELS.find((entry) => entry === panel);
    if (base !== undefined) {
        return PANEL_LABELS[base];
    }
    const terminal = terminal_slot_number(panel);
    if (terminal !== null) {
        return `${PANEL_LABELS.terminal} ${terminal}`;
    }
    return pluginPanels().find((entry) => entry.id === panel)?.label ?? panel;
}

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

/** No open panels. Valid, and `fit` draws nothing. */
export interface DockEmpty {
    kind: "empty";
}

export type DockNode = DockSplit | DockGroup | DockEmpty;

export const EMPTY_NODE: DockEmpty = { kind: "empty" };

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
    /** The operator minimized the group: an upright strip in a row, a tab row in a column. */
    minimized?: "strip" | "row";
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
    /** The pixels one whole fraction of this split spans, so a drag moves with the pointer. */
    unit: number;
    /** A minimized neighbour has a set size: this divider does not drag. */
    fixed: boolean;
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
const MAX_SPLITS = 4;
const MAX_GROUPS = 9;
const WALK_LIMIT = 8;
const MIN_FRACTION = 0.05;

const AGENTS_W = 640;
const PREVIEWS_W = 520;
/** Sessions column of an upgraded revision-1 tree: 300 px of a 1,710 px window. */
export const UPGRADE_SIDE_PX = 300;
export const UPGRADE_WINDOW_PX = 1710;
const SIDE_FRACTION = UPGRADE_SIDE_PX / UPGRADE_WINDOW_PX;

function group(id: string, panels: PanelId[], active?: PanelId): DockGroup {
    return { kind: "group", id, panels, active: active ?? panels[0] ?? "agents" };
}

const WORK_SHARE = AGENTS_W / (AGENTS_W + PREVIEWS_W);
const PREVIEW_SHARE = PREVIEWS_W / (AGENTS_W + PREVIEWS_W);

/** Sessions | agents, library, services | prs, previews. */
export const DEFAULT_TREE: DockTree = {
    root: {
        kind: "split",
        id: "s-main",
        direction: "row",
        sizes: [
            SIDE_FRACTION,
            (1 - SIDE_FRACTION) * WORK_SHARE,
            (1 - SIDE_FRACTION) * PREVIEW_SHARE,
        ],
        children: [
            group("g-sessions", ["sessions"]),
            group("g-work", ["agents", "library", "services"], "agents"),
            group("g-side", ["prs", "previews"], "previews"),
        ],
    },
};

/** Sessions over library in the side column | agents, services | prs, previews. */
export const WORKING_TREE: DockTree = {
    root: {
        kind: "split",
        id: "s-working",
        direction: "row",
        sizes: [
            SIDE_FRACTION,
            (1 - SIDE_FRACTION) * WORK_SHARE,
            (1 - SIDE_FRACTION) * PREVIEW_SHARE,
        ],
        children: [
            {
                kind: "split",
                id: "s-working-side",
                direction: "column",
                sizes: [0.62, 0.38],
                children: [
                    group("g-sessions", ["sessions"]),
                    group("g-library", ["library"]),
                ],
            },
            group("g-work", ["agents", "services"], "agents"),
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

export interface LayoutPreset {
    tree: DockTree;
    sideHidden: boolean;
}

export const PRESET_NAMES = ["Default", "Working", "Build", "Review"] as const;

export type PresetName = (typeof PRESET_NAMES)[number];

export const PRESETS: Record<PresetName, LayoutPreset> = {
    Default: { tree: DEFAULT_TREE, sideHidden: false },
    Working: { tree: WORKING_TREE, sideHidden: false },
    Build: { tree: BUILD_TREE, sideHidden: true },
    Review: { tree: REVIEW_TREE, sideHidden: false },
};

function isPanel(value: string): boolean {
    return allPanels().includes(value);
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
        if (item.node.kind === "empty") {
            continue;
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
    if (node.kind === "empty") {
        return [];
    }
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
        } else if (current.kind === "split") {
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
    if (depth > WALK_LIMIT || node.kind === "empty") {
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
    if (depth > WALK_LIMIT || node.kind !== "split") {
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
    if (depth > WALK_LIMIT || node.kind !== "split") {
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

function mapGroup(
    node: DockNode,
    id: string,
    next: DockGroup,
    depth: number,
): DockNode {
    if (depth > WALK_LIMIT || node.kind === "empty") {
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

function collapseSplit(node: DockSplit): DockNode {
    const panels = panelsIn(node);
    if (panels.length === 0) {
        return EMPTY_NODE;
    }
    return freshGroup(node.id, panels);
}

/** A split past the third level becomes one group, so a saved tree cannot break the window. */
function capDepth(node: DockNode, splits: number): DockNode {
    if (node.kind !== "split") {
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
    if (depth > WALK_LIMIT || node.kind === "empty") {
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
    if (depth > WALK_LIMIT || node.kind === "empty") {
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
    const deduped = dedupe(node, new Set(), 0);
    if (deduped === undefined) {
        return EMPTY_NODE;
    }
    const flat = unwrap(flatten(unwrap(deduped, 0), 0), 0);
    const capped = unwrap(flatten(capGroups(capDepth(flat, 0)), 0), 0);
    if (capped.kind === "empty") {
        return capped;
    }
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
    if (node.kind !== "split") {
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
        if (item.node.kind === "empty") {
            continue;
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
    if (node.kind !== "split") {
        return undefined;
    }
    const child = node.children[path[0] ?? -1];
    if (child === undefined) {
        return undefined;
    }
    return nodeAt(child, path.slice(1), depth + 1);
}

function withoutPanel(node: DockNode, panel: PanelId, depth: number): DockNode {
    if (depth > WALK_LIMIT || node.kind === "empty") {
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
        if (node.kind === "empty") {
            continue;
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
    const node = dedupe(tree.root, new Set(), 0);
    if (node === undefined) {
        return { root: EMPTY_NODE };
    }
    return { root: unwrap(flatten(node, 0), 0) };
}

function overBounds(tree: DockTree): string | undefined {
    const { groups, depth } = walk(settled(tree));
    if (groups.length > MAX_GROUPS) {
        return "That would make a tenth group.";
    }
    if (depth > MAX_SPLITS) {
        return "That would nest splits more than four deep.";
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
        if (node.kind === "empty") {
            return { kind: "empty" };
        }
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

/** Where a closed panel sat, so opening it can put the group back. */
export interface LastPlace {
    group: string;
    index: number;
    path: number[];
    edge: Edge;
}

export interface CloseResult {
    tree: DockTree;
    lastPlace: LastPlace | null;
}

export function isOpen(tree: DockTree, panel: PanelId): boolean {
    return groupOf(tree, panel) !== undefined;
}

function holdsPanel(node: DockNode, panel: PanelId, depth: number): boolean {
    if (depth > WALK_LIMIT || node.kind === "empty") {
        return false;
    }
    if (node.kind === "group") {
        return node.panels.includes(panel);
    }
    return node.children.some((child) => holdsPanel(child, panel, depth + 1));
}

/** First or last child of the root row, when that child holds `sessions`. */
export function sideColumn(tree: DockTree): DockNode | null {
    const root = tree.root;
    if (root.kind !== "split" || root.direction !== "row") {
        return null;
    }
    const first = root.children[0];
    const last = root.children[root.children.length - 1];
    if (first !== undefined && holdsPanel(first, "sessions", 0)) {
        return first;
    }
    if (last !== undefined && last !== first && holdsPanel(last, "sessions", 0)) {
        return last;
    }
    return null;
}

function edgeAt(tree: DockTree, path: number[]): Edge {
    if (path.length === 0 || tree.root.kind !== "split") {
        return "left";
    }
    const parentPath = path.slice(0, -1);
    const parent = parentPath.length === 0 ? tree.root : nodeAt(tree.root, parentPath, 0);
    const index = path[path.length - 1] ?? 0;
    if (parent === undefined || parent.kind !== "split") {
        return "left";
    }
    const leading = index <= (parent.children.length - 1) / 2;
    if (parent.direction === "row") {
        return leading ? "left" : "right";
    }
    return leading ? "up" : "down";
}

export function closePanel(tree: DockTree, panel: PanelId): CloseResult {
    const id = groupOf(tree, panel);
    const host = id === undefined ? undefined : groupNode(tree, id);
    if (id === undefined || host === undefined || tree.root.kind === "empty") {
        return { tree, lastPlace: null };
    }
    const index = Math.max(0, host.panels.indexOf(panel));
    const path = pathOf(tree, id) ?? [];
    const lastPlace: LastPlace = { group: id, index, path, edge: edgeAt(tree, path) };
    return {
        tree: normalize({ root: withoutPanel(tree.root, panel, 0) }),
        lastPlace,
    };
}

function insertSize(sizes: number[], index: number): number[] {
    const share = 1 / (sizes.length + 1);
    const scaled = sizes.map((size) => size * (1 - share));
    const next = [...scaled];
    next.splice(index, 0, share);
    return fixSizes(next, next.length);
}

function recreate(tree: DockTree, panel: PanelId, place: LastPlace): DockTree {
    const id = place.group.length > 0 ? place.group : nextId(tree, "g");
    const fresh = group(id, [panel], panel);
    if (tree.root.kind === "empty") {
        return { root: fresh };
    }
    const parentPath = place.path.slice(0, -1);
    const index = place.path.length === 0 ? 0 : (place.path[place.path.length - 1] ?? 0);
    const parent = place.path.length === 0
        ? undefined
        : (parentPath.length === 0 ? tree.root : nodeAt(tree.root, parentPath, 0));
    const sameDir = parent !== undefined
        && parent.kind === "split"
        && parent.direction === directionOf(place.edge);
    if (sameDir && parent.kind === "split") {
        const at = Math.max(0, Math.min(index, parent.children.length));
        const children = [...parent.children];
        children.splice(at, 0, fresh);
        const nextParent: DockSplit = {
            ...parent,
            children,
            sizes: insertSize(parent.sizes, at),
        };
        const root = parentPath.length === 0
            ? nextParent
            : replaceAt(tree.root, parentPath, nextParent, 0);
        return normalize({ root });
    }
    // The split that held the group is gone (its last other child took its place). Split
    // that child again, IN ITS PLACE: the new split replaces the node at `parentPath`. Making
    // it the root dropped every other group of the window (Library closed and opened again
    // in the Working layout left Sessions and Library alone, 2026-12-01).
    const host = parent ?? tree.root;
    const beside = splitBeside(host, place.edge, panel, { group: id, split: nextId(tree, "s") });
    const root = parent === undefined || parentPath.length === 0
        ? beside
        : replaceAt(tree.root, parentPath, beside, 0);
    return normalize({ root });
}

function groupShare(node: DockNode, share: number, depth: number): { id: string; share: number }[] {
    if (depth > WALK_LIMIT || node.kind === "empty") {
        return [];
    }
    if (node.kind === "group") {
        return [{ id: node.id, share }];
    }
    const found: { id: string; share: number }[] = [];
    node.children.forEach((child, index) => {
        found.push(...groupShare(child, share * (node.sizes[index] ?? 0), depth + 1));
    });
    return found;
}

function largestGroup(tree: DockTree): DockGroup | undefined {
    const groups = walk(tree).groups;
    if (groups.length === 0) {
        return undefined;
    }
    const ranked = groupShare(tree.root, 1, 0).sort((a, b) => b.share - a.share);
    const id = ranked[0]?.id;
    return groups.find((entry) => entry.id === id) ?? groups[0];
}

function sideGroup(tree: DockTree): string | undefined {
    const side = sideColumn(tree);
    if (side !== null) {
        return side.kind === "group" ? side.id : groupOf(tree, "sessions");
    }
    const root = tree.root;
    if (root.kind !== "split" || root.direction !== "row") {
        return undefined;
    }
    const first = root.children[0];
    if (first?.kind === "group" && first.panels.some(isPluginPanel)) {
        return first.id;
    }
    return undefined;
}

function openInSide(tree: DockTree, panel: PanelId): DockTree {
    const id = sideGroup(tree);
    if (id !== undefined) {
        const host = groupNode(tree, id);
        return normalize(insert(tree, panel, id, host?.panels.length ?? 0));
    }
    if (tree.root.kind === "empty") {
        return { root: group("g-sessions", [panel], panel) };
    }
    return normalize({
        root: splitBeside(tree.root, "left", panel, {
            group: nextId(tree, "g"),
            split: nextId(tree, "s"),
        }),
    });
}

function openDefault(tree: DockTree, panel: PanelId): DockTree {
    if (panel === "sessions" || isPluginPanel(panel)) {
        return openInSide(tree, panel);
    }
    const host = largestGroup(tree);
    if (host === undefined) {
        return { root: group("g-main", [panel], panel) };
    }
    return normalize(insert(tree, panel, host.id, host.panels.length));
}

/** The tree drawn when the side column is hidden. The stored tree is unchanged. */
export function visibleTree(tree: DockTree, sideHidden: boolean): DockTree {
    if (!sideHidden) {
        return tree;
    }
    const side = sideColumn(tree);
    const root = tree.root;
    if (side === null || root.kind !== "split") {
        return tree;
    }
    const children: DockNode[] = [];
    const sizes: number[] = [];
    root.children.forEach((child, index) => {
        if (child !== side) {
            children.push(child);
            sizes.push(root.sizes[index] ?? 0);
        }
    });
    if (children.length === 0) {
        return { root: EMPTY_NODE };
    }
    const only = children[0];
    if (children.length === 1 && only !== undefined) {
        return { root: only };
    }
    return normalize({
        root: { ...root, children, sizes },
    });
}

export type RailAction = "open" | "show" | "hide-side" | "close";

export interface RailInput {
    tree: DockTree;
    panel: PanelId;
    /** Active tab of a group that is on screen, not collapsed and not in the hidden side. */
    showing: boolean;
}

/** A rail click. Closed opens; hidden shows; the showing Sessions icon hides the side column. */
export function railClick(input: RailInput): RailAction {
    if (!isOpen(input.tree, input.panel)) {
        return "open";
    }
    if (!input.showing) {
        return "show";
    }
    if (input.panel === "sessions" && sideColumn(input.tree) !== null) {
        return "hide-side";
    }
    return "close";
}

/** Last group if it still exists; else the group recreated from `lastPlace`; else the default. */
export function openPanel(tree: DockTree, panel: PanelId, lastPlace: LastPlace | null): DockTree {
    if (isOpen(tree, panel)) {
        return setActive(tree, panel);
    }
    if (lastPlace !== null && groupNode(tree, lastPlace.group) !== undefined) {
        return normalize(insert(tree, panel, lastPlace.group, lastPlace.index));
    }
    if (lastPlace !== null && lastPlace.group !== "") {
        return recreate(tree, panel, lastPlace);
    }
    return openDefault(tree, panel);
}

/** Opens a closed panel as the last tab of `groupId` (the bar's `+`), or shows it there. */
export function openIn(tree: DockTree, panel: PanelId, groupId: string): DockTree {
    if (groupNode(tree, groupId) === undefined) {
        return openPanel(tree, panel, null);
    }
    return normalize(insert(tree, panel, groupId, MAX_GROUPS + allPanels().length));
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

/** Entries of one stored group's panel list that are read; a real group has far fewer. */
const STORED_PANELS_MAX = 64;

interface JsonObject {
    [key: string]: JsonValue;
}

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

function isObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The panels of a stored group that this build has. A panel it does not have (a plugin
 * that is not in the build, a panel of a newer build) is dropped and the rest of the tree
 * is kept; `normalize` then removes a group left without a panel.
 */
function readPanels(value: unknown): PanelId[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const panels: PanelId[] = [];
    for (const entry of value.slice(0, STORED_PANELS_MAX)) {
        if (typeof entry !== "string") {
            return undefined;
        }
        if (isPanel(entry)) {
            panels.push(entry);
        }
    }
    return panels;
}

function readNode(value: unknown, depth: number): DockNode | undefined {
    if (depth > WALK_LIMIT || !isObject(value) || typeof value["kind"] !== "string") {
        return undefined;
    }
    const id = typeof value["id"] === "string" ? value["id"] : "";
    if (value["kind"] === "empty") {
        return EMPTY_NODE;
    }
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
    if (node.kind === "empty") {
        return { kind: "empty" };
    }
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

function readTree(value: unknown): DockTree {
    const root = isObject(value) && "root" in value ? value["root"] : value;
    const node = readNode(root, 0);
    if (node === undefined) {
        return DEFAULT_TREE;
    }
    return normalize({ root: node });
}

function hasGlobal(tree: DockTree): boolean {
    return globalPanels().some((panel) => isOpen(tree, panel));
}

/**
 * A revision-1 tree has the five work panels and no global panel. It gains a
 * sessions column at the left, 300 px of a 1,710 px window. The other global
 * panels stay closed.
 */
export function upgradeV1(tree: DockTree): DockTree {
    if (hasGlobal(tree)) {
        return normalize(tree);
    }
    if (tree.root.kind === "empty") {
        return { root: group("g-sessions", ["sessions"]) };
    }
    return normalize({
        root: {
            kind: "split",
            id: "s-upgrade",
            direction: "row",
            sizes: [SIDE_FRACTION, 1 - SIDE_FRACTION],
            children: [group("g-sessions", ["sessions"]), tree.root],
        },
    });
}

/** A tree, or the tree inside a dock state. Does not add missing panels. */
export function parse(value: unknown): DockTree {
    return parseState(value).tree;
}

function finiteWidth(value: unknown, fallback: number): number {
    if (!isObject(value)) {
        return fallback;
    }
    const width = value["width"];
    return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : fallback;
}

function revision1Tree(agents: number, previews: number): DockTree {
    const sum = agents + previews;
    return {
        root: {
            kind: "split",
            id: "s-main",
            direction: "row",
            sizes: [agents / sum, previews / sum],
            children: [
                group("g-work", ["agents", "library", "services"], "agents"),
                group("g-side", ["prs", "previews"], "previews"),
            ],
        },
    };
}

/**
 * The three-column record becomes the revision-1 tree, then the same upgrade as
 * a saved five-panel tree: sessions at the left, the other global panels closed.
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
    return upgradeV1(revision1Tree(agents, previews));
}

export const DOCK_STORAGE_KEY = "spinner.dock.v1";
export const LEGACY_LAYOUT_KEY = "spinner.layout.v2";

export interface DockStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface StoredDock {
    version: 2;
    tree: DockTree;
    /** Group id filling the work area, or null. A flag beside the tree, not a tree edit. */
    maximized: string | null;
    sideHidden: boolean;
    /** Group ids the operator minimized to their tabs. Flags beside the tree, as `maximized`. */
    minimized: string[];
    lastPlaces: Partial<Record<PanelId, LastPlace>>;
}

/** What a preset or a saved layout sets. */
export interface DockLayout {
    tree: DockTree;
    sideHidden: boolean;
    minimized?: readonly string[];
}

export function defaultState(): StoredDock {
    return {
        version: 2,
        tree: DEFAULT_TREE,
        maximized: null,
        sideHidden: false,
        minimized: [],
        lastPlaces: {},
    };
}

function readMinimized(value: unknown, tree: DockTree): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const known = new Set(walk(tree).groups.map((entry) => entry.id));
    const out: string[] = [];
    for (const entry of value.slice(0, MAX_GROUPS)) {
        if (typeof entry === "string" && known.has(entry) && !out.includes(entry)) {
            out.push(entry);
        }
    }
    return out;
}

function readPath(value: unknown): number[] | undefined {
    if (!Array.isArray(value) || value.length > 8) {
        return undefined;
    }
    const path: number[] = [];
    for (const entry of value) {
        if (typeof entry !== "number" || !Number.isInteger(entry) || entry < 0) {
            return undefined;
        }
        path.push(entry);
    }
    return path;
}

function readPlace(value: unknown): LastPlace | undefined {
    if (!isObject(value) || typeof value["group"] !== "string") {
        return undefined;
    }
    const index = value["index"];
    const edge = value["edge"];
    const path = readPath(value["path"]);
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 20) {
        return undefined;
    }
    if (typeof edge !== "string" || !isEdge(edge) || path === undefined) {
        return undefined;
    }
    return { group: value["group"], index, path, edge };
}

function readPlaces(value: unknown): Partial<Record<PanelId, LastPlace>> {
    if (!isObject(value)) {
        return {};
    }
    const places: Partial<Record<PanelId, LastPlace>> = {};
    for (const panel of allPanels()) {
        const place = readPlace(value[panel]);
        if (place !== undefined) {
            places[panel] = place;
        }
    }
    return places;
}

function stateAround(tree: DockTree, maximized: string | null): StoredDock {
    const max = maximized !== null && groupNode(tree, maximized) !== undefined ? maximized : null;
    return {
        version: 2, tree, maximized: max, sideHidden: false, minimized: [], lastPlaces: {},
    };
}

/** Version 2 as written. Version 1 (a five-panel tree, or `{ tree, maximized }`) is upgraded. */
export function parseState(value: unknown): StoredDock {
    if (!isObject(value)) {
        return defaultState();
    }
    if (value["version"] === 2) {
        const tree = readTree(value["tree"]);
        const max = typeof value["maximized"] === "string" ? value["maximized"] : null;
        return {
            version: 2,
            tree,
            maximized: max !== null && groupNode(tree, max) !== undefined ? max : null,
            sideHidden: value["sideHidden"] === true,
            minimized: readMinimized(value["minimized"], tree),
            lastPlaces: readPlaces(value["lastPlaces"]),
        };
    }
    const maximized = typeof value["maximized"] === "string" ? value["maximized"] : null;
    const treeValue = "tree" in value ? value["tree"] : value;
    return stateAround(upgradeV1(readTree(treeValue)), maximized);
}

function placeJson(place: LastPlace): JsonObject {
    return {
        group: place.group,
        index: place.index,
        path: place.path,
        edge: place.edge,
    };
}

function placesJson(places: StoredDock["lastPlaces"]): JsonObject {
    const out: JsonObject = {};
    for (const panel of allPanels()) {
        const place = places[panel];
        if (place !== undefined) {
            out[panel] = placeJson(place);
        }
    }
    return out;
}

export function serializeState(stored: StoredDock): JsonObject {
    return {
        version: 2,
        tree: serialize(stored.tree),
        maximized: stored.maximized,
        sideHidden: stored.sideHidden,
        minimized: stored.minimized,
        lastPlaces: placesJson(stored.lastPlaces),
    };
}

export function loadDock(storage: DockStorage | undefined): StoredDock {
    try {
        const raw = storage?.getItem(DOCK_STORAGE_KEY);
        if (raw !== null && raw !== undefined) {
            return parseState(JSON.parse(raw));
        }
    } catch {
        // Fall through to the old record or the default.
    }
    try {
        const legacy = storage?.getItem(LEGACY_LAYOUT_KEY);
        if (legacy !== null && legacy !== undefined) {
            return { ...defaultState(), tree: fromLegacy(JSON.parse(legacy)) };
        }
    } catch {
        return defaultState();
    }
    return defaultState();
}

export function saveDock(storage: DockStorage | undefined, stored: StoredDock): void {
    try {
        storage?.setItem(DOCK_STORAGE_KEY, JSON.stringify(serializeState(stored)));
    } catch {
        // Private mode or a full quota: the layout lasts for this page only.
    }
}

export function toggleMaximize(stored: StoredDock, groupId: string): StoredDock {
    if (groupNode(stored.tree, groupId) === undefined) {
        return stored;
    }
    return {
        ...stored,
        maximized: stored.maximized === groupId ? null : groupId,
        minimized: stored.minimized.filter((id) => id !== groupId),
    };
}

/**
 * Minimizes a group to its tabs, or opens it again. The last open group stays open: a work
 * area of strips alone shows nothing.
 */
export function toggleMinimize(stored: StoredDock, groupId: string): StoredDock {
    if (groupNode(stored.tree, groupId) === undefined) {
        return stored;
    }
    if (stored.minimized.includes(groupId)) {
        return { ...stored, minimized: stored.minimized.filter((id) => id !== groupId) };
    }
    const open = walk(stored.tree).groups.filter((entry) => (
        entry.id !== groupId && !stored.minimized.includes(entry.id)
    ));
    if (open.length === 0) {
        return stored;
    }
    return {
        ...stored,
        minimized: [...stored.minimized, groupId],
        maximized: stored.maximized === groupId ? null : stored.maximized,
    };
}

/** Opens the group that holds `panel` when it is minimized: a shown panel is never a strip. */
export function revealPanel(stored: StoredDock, panel: PanelId): StoredDock {
    const id = groupOf(stored.tree, panel);
    if (id === undefined || !stored.minimized.includes(id)) {
        return stored;
    }
    return { ...stored, minimized: stored.minimized.filter((entry) => entry !== id) };
}

/** Drops the flags of groups a tree edit removed, so a later group does not inherit them. */
export function settle(stored: StoredDock): StoredDock {
    const known = new Set(walk(stored.tree).groups.map((entry) => entry.id));
    const minimized = stored.minimized.filter((id) => known.has(id));
    const maximized = stored.maximized !== null && known.has(stored.maximized)
        ? stored.maximized
        : null;
    if (minimized.length === stored.minimized.length && maximized === stored.maximized) {
        return stored;
    }
    return { ...stored, minimized, maximized };
}

/**
 * A preset or a saved layout. Panels the layout closes remember where they were;
 * the hosts stay mounted in the UI, this only changes the tree.
 */
export function applyLayout(current: StoredDock, next: DockLayout): StoredDock {
    const lastPlaces = { ...current.lastPlaces };
    for (const panel of allPanels()) {
        if (!isOpen(current.tree, panel) || isOpen(next.tree, panel)) {
            continue;
        }
        const closed = closePanel(current.tree, panel);
        if (closed.lastPlace !== null) {
            lastPlaces[panel] = closed.lastPlace;
        }
    }
    const tree = normalize(next.tree);
    const max = current.maximized !== null && groupNode(tree, current.maximized) !== undefined
        ? current.maximized
        : null;
    return settle({
        version: 2,
        tree,
        maximized: max,
        sideHidden: next.sideHidden,
        minimized: [...(next.minimized ?? [])],
        lastPlaces,
    });
}
