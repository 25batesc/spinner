import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
    BUILD_TREE,
    DEFAULT_TREE,
    NEW_TAB,
    PANELS,
    MORE_TERMINALS,
    PRESETS,
    REVIEW_TREE,
    WORKING_TREE,
    applyLayout,
    choicePlace,
    choosePanel,
    closeNewTab,
    closePanel,
    dockPanels,
    fromLegacy,
    groupOf,
    isOpen,
    layoutTree,
    loadDock,
    movePanel,
    moveShown,
    normalize,
    openIn,
    openNewTab,
    openPanel,
    openTerminals,
    parse,
    parseState,
    resize,
    resizeShown,
    sameLayout,
    serializeState,
    setActive,
    allPanels,
    panelLabel,
    toggleMaximize,
    toggleMinimize,
    walk,
    revealPanel,
    saveDock,
    settle,
    showPanel,
    shownDock,
    shownTree,
    defaultState,
    withoutRetired,
    type DockGroup,
    type DockNode,
    type DockSplit,
    type DockTree,
    type HitRects,
    type StoredDock,
} from "./dock.ts";
import { adjacentGroup, dropTarget, fit, hitToTarget, minimizeTo } from "./dock-geom.ts";
import { EMPTY_PLUGIN } from "./plugin-stub.ts";
import { setUiPlugins } from "./plugins.ts";

/** A build with one plugin, which adds the session panel `hello`. */
const WITH_HELLO = [{
    ...EMPTY_PLUGIN,
    panels: [{ id: "hello", label: "Hello", Panel: () => null }],
}];

beforeAll(() => {
    setUiPlugins(WITH_HELLO);
});

afterAll(() => {
    setUiPlugins([]);
});

/** A root row of three columns, for the cases that need a middle child. */
const THREE_COLUMNS = WORKING_TREE;

/** Each group of a tree as its id, its panels and its active panel. */
function shape(tree: DockTree) {
    return walk(tree).groups.map((entry) => [entry.id, entry.panels, entry.active]);
}

function group(id: string, panels: DockGroup["panels"], active?: DockGroup["active"]): DockGroup {
    return { kind: "group", id, panels, active: active ?? panels[0] ?? "agents" };
}

function split(
    id: string,
    direction: DockSplit["direction"],
    sizes: number[],
    children: DockNode[],
): DockSplit {
    return { kind: "split", id, direction, sizes, children };
}

function memory(initial: Record<string, string> = {}) {
    const store = { ...initial };
    return {
        store,
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => {
            store[key] = value;
        },
    };
}

describe("normalize", () => {
    it("is idempotent and keeps every panel once", () => {
        const messy: DockTree = {
            root: split("s", "row", [0.2, 0.8], [
                split("s2", "row", [0.5, 0.5], [
                    group("a", ["agents", "agents", "nope" as "agents"]),
                    group("empty", []),
                ]),
                group("b", ["previews", "library"]),
            ]),
        };
        const once = normalize(messy);
        const twice = normalize(once);
        expect(twice).toEqual(once);
        const panels = once.root.kind === "split"
            ? once.root.children.flatMap((child) => (
                child.kind === "group" ? child.panels : []
            ))
            : [];
        expect(panels.sort()).toEqual(["agents", "library", "previews"]);
        expect(walkDepth(once)).toBeLessThanOrEqual(4);
    });

    it("merges a same-direction split and drops an empty group", () => {
        const tree = normalize({
            root: split("s", "row", [0.5, 0.5], [
                split("inner", "row", [0.4, 0.6], [
                    group("a", ["agents"]),
                    group("b", ["library"]),
                ]),
                group("c", ["services", "prs", "previews"]),
            ]),
        });
        expect(tree.root.kind).toBe("split");
        if (tree.root.kind === "split") {
            expect(tree.root.direction).toBe("row");
            expect(tree.root.children).toHaveLength(3);
            expect(tree.root.sizes[0]).toBeCloseTo(0.2);
            expect(tree.root.sizes[1]).toBeCloseTo(0.3);
        }
    });

    it("unwraps a split with one child and leaves a missing panel closed", () => {
        const tree = normalize({
            root: split("s", "column", [1], [
                group("only", ["agents", "library"]),
            ]),
        });
        expect(tree.root.kind).toBe("group");
        if (tree.root.kind === "group") {
            expect(tree.root.panels).toEqual(["agents", "library"]);
        }
        expect(isOpen(tree, "services")).toBe(false);
    });

    it("folds a fifth split level and a tenth group instead of keeping them", () => {
        const deep = normalize({
            root: split("1", "row", [1], [
                split("2", "column", [1], [
                    split("3", "row", [0.5, 0.5], [
                        split("4", "column", [0.5, 0.5], [
                            group("a", ["agents"]),
                            group("b", ["library"]),
                        ]),
                        group("c", ["services", "prs", "previews"]),
                    ]),
                ]),
            ]),
        });
        expect(walkDepth(deep)).toBeLessThanOrEqual(4);
        expect(panelsOf(deep).sort()).toEqual(["agents", "library", "previews", "prs", "services"]);
        const wide = normalize({
            root: split("s", "row", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [
                group("g1", ["agents"]),
                group("g2", ["library"]),
                group("g3", ["services"]),
                group("g4", ["prs"]),
                group("g5", ["previews"]),
                group("g6", ["terminal"]),
                group("g7", ["hello"]),
                group("g8", ["database"]),
                group("g9", []),
                group("g10", []),
            ]),
        });
        expect(countGroups(wide)).toBeLessThanOrEqual(9);
        // Every panel the tree named is still there; the further Terminal panels were not in it.
        const named = allPanels().filter((panel) => !MORE_TERMINALS.includes(panel));
        expect(panelsOf(wide).sort()).toEqual(named.sort());
    });

    it("accepts a tree with no group", () => {
        const tree = normalize({ root: group("gone", []) });
        expect(tree.root).toEqual({ kind: "empty" });
        expect(fit(tree, 800, 600)).toEqual({ groups: [], dividers: [] });
    });
});

describe("movePanel", () => {
    it("reorders inside a group and joins another group at the index", () => {
        const reordered = movePanel(DEFAULT_TREE, "library", { group: "g-work", index: 0 });
        expect(reordered.reason).toBeUndefined();
        const work = groupNode(reordered.tree, "g-work");
        expect(work?.panels).toEqual(["library", "agents", "services"]);
        expect(work?.active).toBe("library");
        const joined = movePanel(DEFAULT_TREE, "library", { group: "g-side", index: 1 });
        const side = groupNode(joined.tree, "g-side");
        expect(side?.panels).toEqual(["prs", "library", "previews"]);
        expect(groupNode(joined.tree, "g-work")?.panels).toEqual(["agents", "services"]);
    });

    it("splits a group and the root, giving the panel half", () => {
        const down = movePanel(THREE_COLUMNS, "previews", { group: "g-work", edge: "up" });
        expect(down.reason).toBeUndefined();
        const left = down.tree.root.kind === "split" ? down.tree.root.children[1] : undefined;
        expect(left?.kind).toBe("split");
        if (left?.kind === "split") {
            expect(left.direction).toBe("column");
            const top = left.children[0];
            expect(top?.kind).toBe("group");
            if (top?.kind === "group") {
                expect(top.panels).toEqual(["previews"]);
            }
            expect(left.sizes).toEqual([0.5, 0.5]);
        }
        const edge = movePanel(DEFAULT_TREE, "library", { edge: "right" });
        expect(edge.tree.root.kind).toBe("split");
        if (edge.tree.root.kind === "split") {
            const last = edge.tree.root.children.at(-1);
            expect(last?.kind).toBe("group");
            if (last?.kind === "group") {
                expect(last.panels).toEqual(["library"]);
            }
        }
    });

    it("refuses a fifth split level, returning the same tree", () => {
        const deep = normalize({
            root: split("1", "row", [0.5, 0.5], [
                split("2", "column", [0.5, 0.5], [
                    split("3", "row", [0.5, 0.5], [
                        split("4", "column", [0.5, 0.5], [
                            group("a", ["agents", "library"]),
                            group("b", ["services"]),
                        ]),
                        group("c", ["prs"]),
                    ]),
                    group("d", ["terminal"]),
                ]),
                group("e", ["previews"]),
            ]),
        });
        expect(walkDepth(deep)).toBe(4);
        const nested = movePanel(deep, "library", { group: "a", edge: "right" });
        expect(nested.tree).toBe(deep);
        expect(nested.reason).toBe("That would nest splits more than four deep.");
    });

    it("leaves the tree alone when the panel does not move", () => {
        const same = movePanel(DEFAULT_TREE, "agents", { group: "g-work", index: 0 });
        expect(same.tree).toBe(DEFAULT_TREE);
        expect(same.reason).toBeUndefined();
    });
});

describe("setActive, resize, maximize", () => {
    it("activates a panel without moving it", () => {
        const next = setActive(DEFAULT_TREE, "library");
        expect(groupOf(next, "library")).toBe("g-work");
        expect(groupNode(next, "g-work")?.active).toBe("library");
        expect(setActive(next, "library")).toBe(next);
    });

    it("resizes a split by path and refuses a path that is not a split", () => {
        const next = resize(THREE_COLUMNS, [], [0.2, 0.5, 0.3]);
        expect(next.root.kind).toBe("split");
        if (next.root.kind === "split") {
            expect(next.root.sizes[0]).toBeCloseTo(0.2);
            expect(next.root.sizes[1]).toBeCloseTo(0.5);
            expect(next.root.sizes[2]).toBeCloseTo(0.3);
        }
        expect(resize(THREE_COLUMNS, [], [0.7, 0.3])).toBe(THREE_COLUMNS);
        expect(resize(DEFAULT_TREE, [0], [0.5, 0.5])).toBe(DEFAULT_TREE);
    });

    it("toggles maximize as a flag beside the tree", () => {
        const stored: StoredDock = defaultState();
        const on = toggleMaximize(stored, "g-side");
        expect(on.tree).toBe(DEFAULT_TREE);
        expect(on.maximized).toBe("g-side");
        expect(toggleMaximize(on, "g-side").maximized).toBeNull();
        expect(toggleMaximize(stored, "missing")).toBe(stored);
    });
});

describe("fit", () => {
    it("gives a tree of three columns three rectangles that fill a wide window", () => {
        const frames = fit(THREE_COLUMNS, 1200, 800);
        expect(frames.groups).toHaveLength(3);
        expect(frames.groups.every((frame) => !frame.collapsed)).toBe(true);
        const width = frames.groups.reduce((total, frame) => total + frame.width, 0);
        expect(width + 12).toBeCloseTo(1200);
        expect(frames.groups.every((frame) => frame.height === 800)).toBe(true);
        expect(frames.dividers).toHaveLength(2);
    });

    it("collapses the smallest group when the window cannot hold the minimums", () => {
        const frames = fit(DEFAULT_TREE, 300, 400);
        expect(frames.groups.some((frame) => frame.collapsed)).toBe(true);
        for (const frame of frames.groups) {
            expect(frame.width).toBeGreaterThanOrEqual(0);
            expect(frame.height).toBeGreaterThanOrEqual(0);
            expect(frame.x + frame.width).toBeLessThanOrEqual(300.5);
            expect(frame.y + frame.height).toBeLessThanOrEqual(400.5);
        }
    });

    it("lays Build out inside 900 by 600 without a negative size", () => {
        const frames = fit(BUILD_TREE, 900, 600);
        expect(frames.groups).toHaveLength(3);
        for (const frame of frames.groups) {
            expect(frame.width).toBeGreaterThan(0);
            expect(frame.height).toBeGreaterThan(0);
            expect(frame.x + frame.width).toBeLessThanOrEqual(900.5);
            expect(frame.y + frame.height).toBeLessThanOrEqual(600.5);
        }
    });
});

describe("dropTarget", () => {
    const rects: HitRects = {
        area: { x: 0, y: 0, width: 400, height: 300 },
        groups: [
            {
                id: "g-work",
                x: 12, y: 12, width: 200, height: 276,
                tabs: [
                    { panel: "agents", x: 20, y: 12, width: 60, height: 36 },
                    { panel: "library", x: 80, y: 12, width: 60, height: 36 },
                ],
            },
            {
                id: "g-side",
                x: 218, y: 12, width: 170, height: 276,
                tabs: [{ panel: "previews", x: 226, y: 12, width: 70, height: 36 }],
            },
        ],
    };

    it("hits an outer edge, a tab index, the centre, and a group edge", () => {
        expect(dropTarget(rects, { x: 2, y: 150 })).toEqual({ kind: "outer", edge: "left" });
        const first = rects.groups[0];
        const flush = {
            ...rects,
            groups: first === undefined ? [] : [{ ...first, y: 0, height: 300 }],
        };
        expect(dropTarget(flush, { x: 40, y: 8 })?.kind).toBe("reorder");
        expect(dropTarget(rects, { x: 50, y: 20 })).toEqual({
            kind: "reorder", group: "g-work", index: 1,
        });
        expect(dropTarget(rects, { x: 110, y: 160 })).toEqual({ kind: "join", group: "g-work" });
        expect(dropTarget(rects, { x: 20, y: 160 })?.kind).toBe("split");
        expect(dropTarget(rects, { x: -4, y: 10 })).toBeNull();
    });

    it("turns a hit into a move target", () => {
        const hit = dropTarget(rects, { x: 390, y: 150 });
        expect(hit).toEqual({ kind: "outer", edge: "right" });
        if (hit !== null) {
            expect(hitToTarget(hit)).toEqual({ edge: "right" });
        }
    });
});

describe("serialize, parse, fromLegacy", () => {
    it("round-trips a stored state and turns garbage into the default", () => {
        const stored: StoredDock = { ...defaultState(), tree: BUILD_TREE };
        const build = parseState(serializeState(stored));
        expect(sameLayout(build.tree, BUILD_TREE)).toBe(true);
        expect(build).toEqual(stored);
        expect(parse(null)).toEqual(normalize(DEFAULT_TREE));
        expect(parse("{")).toEqual(normalize(DEFAULT_TREE));
        expect(parse({ kind: "split", direction: "row", children: "nope" }))
            .toEqual(normalize(DEFAULT_TREE));
        expect(() => parse(undefined)).not.toThrow();
    });

    it("loads several Terminal panels, and drops one past this build's bound", () => {
        const saved = {
            version: 2,
            tree: {
                root: split("s", "row", [0.3, 0.4, 0.3], [
                    group("g-a", ["agents", "terminal"], "terminal"),
                    group("g-b", ["terminal-2", "terminal-99"], "terminal-99"),
                    group("g-c", ["terminal-16"]),
                ]),
            },
            maximized: null,
            sideHidden: false,
            minimized: [],
            lastPlaces: {},
        };
        const loaded = parseState(saved);
        expect(walk(loaded.tree).groups.map((entry) => [entry.id, entry.panels, entry.active]))
            .toEqual([
                ["g-a", ["agents", "terminal"], "terminal"],
                ["g-b", ["terminal-2"], "terminal-2"],
                ["g-c", ["terminal-16"], "terminal-16"],
            ]);
        expect(openTerminals(loaded.tree)).toEqual(["terminal", "terminal-2", "terminal-16"]);
        expect(panelLabel("terminal")).toBe("Terminal");
        expect(panelLabel("terminal-16")).toBe("Terminal 16");
        // A Terminal panel is a dock panel like any other: it closes, reopens in its
        // place, and survives a save and a load.
        const closed = closePanel(loaded.tree, "terminal-2");
        expect(isOpen(closed.tree, "terminal-2")).toBe(false);
        const reopened = openPanel(closed.tree, "terminal-2", closed.lastPlace);
        expect(groupOf(reopened, "terminal-2")).toBe(groupOf(loaded.tree, "terminal-2"));
        const again = parseState(JSON.parse(JSON.stringify(serializeState(loaded))));
        expect(openTerminals(again.tree)).toEqual(["terminal", "terminal-2", "terminal-16"]);
        // A layout from before these panels existed still loads as it was.
        expect(openTerminals(parseState({ version: 2, tree: PRESETS.Default }).tree))
            .toEqual(openTerminals(PRESETS.Default));
    });

    it("drops a panel the build does not have, and keeps the rest of the saved tree", () => {
        const saved = {
            version: 4,
            tree: {
                root: split("s", "row", [0.2, 0.5, 0.3], [
                    group("g-side", ["library", "hello"], "hello"),
                    group("g-work", ["agents", "notes", "prs"], "prs"),
                    group("g-gone", ["notes"]),
                ]),
            },
            maximized: "g-work",
            minimized: ["g-side"],
            lastPlaces: {},
        };
        // With the plugin: its panel stays; the panel nobody has goes, and its group with it.
        const kept = parseState(saved);
        expect(shape(kept.tree)).toEqual([
            ["g-side", ["library", "hello"], "hello"],
            ["g-work", ["agents", "prs"], "prs"],
        ]);
        expect(kept.maximized).toBe("g-work");
        expect(kept.minimized).toEqual(["g-side"]);
        // Without the plugin: the same file loads, less the plugin's panel.
        setUiPlugins([]);
        try {
            const base = parseState(saved);
            expect(shape(base.tree)).toEqual([
                ["g-side", ["library"], "library"],
                ["g-work", ["agents", "prs"], "prs"],
            ]);
            expect(isOpen(base.tree, "hello")).toBe(false);
            expect(base.maximized).toBe("g-work");
            expect(allPanels()).not.toContain("hello");
        } finally {
            setUiPlugins(WITH_HELLO);
        }
        // Every panel is a panel of the session: the base's, then the plugins'.
        expect(allPanels().slice(0, PANELS.length + 1)).toEqual([...PANELS, "hello"]);
        expect(panelLabel("hello")).toBe("Hello");
        expect(panelLabel("prs")).toBe("PRs");
    });

    it("reads a revision-1 tree as it is: it never held a panel that left the dock", () => {
        const five = {
            root: split("s-main", "row", [640 / 1160, 520 / 1160], [
                group("g-work", ["agents", "library", "services"], "agents"),
                group("g-side", ["prs", "previews"], "previews"),
            ]),
        };
        const tree = parse(five);
        expect(sameLayout(tree, DEFAULT_TREE)).toBe(true);
    });

    it("turns the old three-pane record into the default tree with those proportions", () => {
        const record = {
            panes: {
                sessions: { width: 300, collapsed: false, hidden: true },
                agents: { width: 640, collapsed: false, hidden: false },
                previews: { width: 700, collapsed: true, hidden: false },
            },
            expanded: true,
        };
        const tree = fromLegacy(record);
        expect(groupOf(tree, "agents")).toBe(groupOf(DEFAULT_TREE, "agents"));
        expect(groupOf(tree, "previews")).toBe(groupOf(DEFAULT_TREE, "previews"));
        // The record's Sessions pane is no column of the dock: the list is the window's drawer.
        expect(walk(tree).groups).toHaveLength(2);
        expect(tree.root.kind).toBe("split");
        if (tree.root.kind === "split") {
            expect(tree.root.sizes[0]).toBeCloseTo(640 / 1340);
            expect(tree.root.sizes[1]).toBeCloseTo(700 / 1340);
        }
        expect(fromLegacy("nope")).toEqual(normalize(DEFAULT_TREE));
    });

    it("reads the old key once when the dock key is absent", () => {
        const storage = memory({
            "spinner.layout.v2": JSON.stringify({
                panes: {
                    sessions: { width: 260, collapsed: false, hidden: false },
                    agents: { width: 640, collapsed: false, hidden: false },
                    previews: { width: 520, collapsed: false, hidden: false },
                },
                expanded: false,
            }),
        });
        const loaded = loadDock(storage);
        expect(sameLayout(loaded.tree, DEFAULT_TREE)).toBe(true);
        expect(loaded.maximized).toBeNull();
    });
});

// Goal: a file link in the chat shows the Files panel in every layout the operator can
// leave: closed, behind another tab of its group, or behind a maximize of another group.
describe("showPanel", () => {
    const start = (): StoredDock => ({ ...defaultState(), tree: normalize(DEFAULT_TREE) });

    it("opens a closed panel where it last was, at the front of its group", () => {
        const closed = closePanel(start().tree, "library");
        const stored: StoredDock = {
            ...start(),
            tree: closed.tree,
            lastPlaces: closed.lastPlace === null ? {} : { library: closed.lastPlace },
        };
        const shown = showPanel(stored, "library");
        expect(isOpen(shown.tree, "library")).toBe(true);
        expect(groupOf(shown.tree, "library")).toBe("g-work");
        expect(walk(shown.tree).groups.find((g) => g.id === "g-work")?.active).toBe("library");
    });

    it("brings an open panel to the front of its group", () => {
        const stored = { ...start(), tree: setActive(start().tree, "agents") };
        const shown = showPanel(stored, "library");
        expect(walk(shown.tree).groups.find((g) => g.id === "g-work")?.active).toBe("library");
    });

    it("ends a maximize or minimize that hides it, and keeps a maximize of its own group", () => {
        const work = groupOf(start().tree, "library") ?? "";
        const other = walk(start().tree).groups.find((g) => g.id !== work)?.id ?? "";
        const hidden: StoredDock = { ...start(), maximized: other, minimized: [work] };
        const shown = showPanel(hidden, "library");
        expect(shown.maximized).toBeNull();
        expect(shown.minimized).toEqual([]);
        expect(showPanel({ ...start(), maximized: work }, "library").maximized).toBe(work);
    });
});

describe("open, close, presets", () => {
    it("round-trips a panel whose group remains and one whose group vanished", () => {
        const closed = closePanel(DEFAULT_TREE, "library");
        expect(closed.lastPlace?.group).toBe("g-work");
        expect(closed.lastPlace?.index).toBe(1);
        expect(isOpen(closed.tree, "library")).toBe(false);
        const back = openPanel(closed.tree, "library", closed.lastPlace);
        expect(groupNode(back, "g-work")?.panels).toEqual(["agents", "library", "services"]);

        const column = closePanel(WORKING_TREE, "library");
        expect(groupNode(column.tree, "g-library")).toBeUndefined();
        const restored = openPanel(column.tree, "library", column.lastPlace);
        expect(groupOf(restored, "library")).toBe("g-library");
        expect(shape(restored)[0]).toEqual(["g-library", ["library"], "library"]);
    });

    it("opens a closed panel in the default place when it has no last place", () => {
        // A plugin's panel is a session panel: a tab of the largest group, as the base's.
        const opened = openPanel(DEFAULT_TREE, "hello", null);
        expect(groupNode(opened, "g-work")?.panels).toContain("hello");
        expect(groupNode(openPanel(DEFAULT_TREE, "terminal", null), "g-work")?.panels)
            .toContain("terminal");
    });

    it("applying a layout opens and closes panels and keeps a closed panel's place", () => {
        const current = { ...defaultState(), tree: WORKING_TREE };
        const without = closePanel(DEFAULT_TREE, "library").tree;
        const applied = applyLayout(current, { tree: without });
        expect(isOpen(applied.tree, "library")).toBe(false);
        expect(isOpen(applied.tree, "previews")).toBe(true);
        expect(applied.lastPlaces.library?.group).toBe("g-library");
        const back = applyLayout(applied, { tree: WORKING_TREE });
        expect(isOpen(back.tree, "library")).toBe(true);
    });

    it("each preset normalizes to itself and holds what it should", () => {
        for (const name of ["Default", "Working", "Build", "Review"] as const) {
            expect(normalize(PRESETS[name])).toEqual(PRESETS[name]);
            // Every preset shows the five work panels; the sessions are the window's drawer.
            expect(panelsOf(PRESETS[name]).sort()).toEqual(
                ["agents", "library", "previews", "prs", "services"],
            );
        }
        // Working: the Library alone in the leftmost column, beside the pinned sessions.
        expect(shape(WORKING_TREE)).toEqual([
            ["g-library", ["library"], "library"],
            ["g-work", ["agents", "services"], "agents"],
            ["g-side", ["prs", "previews"], "previews"],
        ]);
        expect(WORKING_TREE.root.kind === "split" ? WORKING_TREE.root.direction : "").toBe("row");
        expect(groupOf(REVIEW_TREE, "prs")).not.toBe(groupOf(REVIEW_TREE, "agents"));
    });
});

describe("presets", () => {
    it("matches the operator's example and the review arrangement", () => {
        expect(groupOf(BUILD_TREE, "previews")).not.toBe(groupOf(BUILD_TREE, "agents"));
        expect(groupOf(BUILD_TREE, "library")).toBe(groupOf(BUILD_TREE, "prs"));
        const build = fit(BUILD_TREE, 1000, 800);
        const preview = build.groups.find((frame) => frame.id === groupOf(BUILD_TREE, "previews"));
        const agents = build.groups.find((frame) => frame.id === groupOf(BUILD_TREE, "agents"));
        expect(preview !== undefined && agents !== undefined && preview.y < agents.y).toBe(true);
        expect(adjacentGroup(REVIEW_TREE, "g-review-prs", "down")).toBe("g-review-prev");
        expect(adjacentGroup(DEFAULT_TREE, "g-work", "right")).toBe("g-side");
        expect(adjacentGroup(DEFAULT_TREE, "g-work", "up")).toBeUndefined();
    });
});

function groupNode(tree: DockTree, id: string): DockGroup | undefined {
    return walkGroups(tree.root).find((entry) => entry.id === id);
}

function walkGroups(node: DockNode): DockGroup[] {
    if (node.kind === "empty") {
        return [];
    }
    if (node.kind === "group") {
        return [node];
    }
    return node.children.flatMap(walkGroups);
}

function countGroups(tree: DockTree): number {
    return walkGroups(tree.root).length;
}

function panelsOf(tree: DockTree): string[] {
    return walkGroups(tree.root).flatMap((entry) => entry.panels);
}

function walkDepth(tree: DockTree): number {
    const depthOf = (node: DockNode): number => (
        node.kind === "split" ? 1 + Math.max(0, ...node.children.map(depthOf)) : 0
    );
    return depthOf(tree.root);
}

describe("minimize", () => {
    const base = (): StoredDock => ({ ...defaultState(), tree: WORKING_TREE });

    it("says where a group goes before it is minimized", () => {
        const none = new Set<string>();
        // Three columns: the outer ones fold to their sides.
        expect(minimizeTo(WORKING_TREE, 1200, 800, none, "g-side")).toBe("right");
        expect(minimizeTo(WORKING_TREE, 1200, 800, none, "g-library")).toBe("left");
        // A group of a column becomes its tab row.
        expect(minimizeTo(BUILD_TREE, 1200, 800, none, "g-build-agents")).toBe("row");
        // The last open group stays open.
        const others = new Set(["g-library", "g-side"]);
        expect(minimizeTo(WORKING_TREE, 1200, 800, others, "g-work")).toBeNull();
    });

    it("turns the right group of a row into a 36 px strip and gives the rest its room", () => {
        const frames = fit(WORKING_TREE, 1200, 800, new Set(["g-side"]));
        const side = frames.groups.find((frame) => frame.id === "g-side");
        expect(side).toMatchObject({ width: 36, height: 800, minimized: "strip" });
        expect(side?.collapsed).toBe(true);
        expect((side?.x ?? 0) + 36).toBeCloseTo(1200);
        // The room goes to the work area; the Library's column keeps its width.
        const before = fit(WORKING_TREE, 1200, 800).groups;
        const width = (list: typeof before, id: string) => (
            list.find((frame) => frame.id === id)?.width ?? -1
        );
        expect(width(frames.groups, "g-library")).toBeCloseTo(width(before, "g-library"));
        expect(width(frames.groups, "g-work"))
            .toBeCloseTo(width(before, "g-work") + width(before, "g-side") - 36);
        // The divider beside the strip does not drag; the other moves with the pointer.
        const root = frames.dividers.filter((divider) => divider.path.length === 0);
        expect(root.map((divider) => divider.fixed)).toEqual([false, true]);
        // One whole fraction is the row less its two handles, minimized group or not.
        expect(root[0]?.unit).toBeCloseTo(1200 - 12);
    });

    it("turns a group of a column into its tab row", () => {
        const frames = fit(BUILD_TREE, 1200, 800, new Set(["g-build-agents"]));
        const agents = frames.groups.find((frame) => frame.id === "g-build-agents");
        expect(agents).toMatchObject({ height: 36, minimized: "row" });
        const preview = frames.groups.find((frame) => frame.id === "g-build-prev");
        expect((preview?.height ?? 0) + 6 + 36).toBeCloseTo(800);
    });

    it("makes a column whose groups are all minimized one strip, shared by its groups", () => {
        const both = new Set(["g-build-prev", "g-build-agents"]);
        const frames = fit(BUILD_TREE, 1200, 800, both);
        const preview = frames.groups.find((frame) => frame.id === "g-build-prev");
        const agents = frames.groups.find((frame) => frame.id === "g-build-agents");
        expect(preview).toMatchObject({ x: 0, width: 36, minimized: "strip" });
        expect(agents).toMatchObject({ x: 0, width: 36, minimized: "strip" });
        expect((preview?.height ?? 0) + (agents?.height ?? 0) + 6).toBeCloseTo(800);
    });

    it("draws every group open when all of them are minimized", () => {
        const all = new Set(["g-library", "g-work", "g-side"]);
        const frames = fit(WORKING_TREE, 1200, 800, all);
        expect(frames.groups.every((frame) => frame.minimized === undefined)).toBe(true);
    });

    it("toggles, keeps the last open group open, and ends a maximize of that group", () => {
        const one = toggleMinimize({ ...base(), maximized: "g-side" }, "g-side");
        expect(one.minimized).toEqual(["g-side"]);
        expect(one.maximized).toBeNull();
        expect(toggleMinimize(one, "g-side").minimized).toEqual([]);
        expect(toggleMinimize(base(), "g-none")).toEqual(base());
        const two = ["g-library", "g-side"].reduce(toggleMinimize, base());
        expect(two.minimized).toHaveLength(2);
        expect(toggleMinimize(two, "g-work")).toBe(two);
        expect(toggleMaximize(one, "g-side")).toMatchObject({ maximized: "g-side", minimized: [] });
    });

    it("opens a minimized group when one of its panels is shown", () => {
        const one = toggleMinimize(base(), "g-side");
        expect(revealPanel(one, "previews").minimized).toEqual([]);
        expect(revealPanel(one, "agents")).toBe(one);
    });

    it("survives a save and a load, and drops the flag of a group that is gone", () => {
        const one = toggleMinimize(base(), "g-side");
        const loaded = parseState(JSON.parse(JSON.stringify(serializeState(one))));
        expect(loaded.minimized).toEqual(["g-side"]);
        const odd = { ...serializeState(one), minimized: ["g-none", 4, "g-side", "g-side"] };
        expect(parseState(JSON.parse(JSON.stringify(odd))).minimized).toEqual(["g-side"]);
        expect(parseState({ version: 2, tree: serializeState(one)["tree"] }).minimized).toEqual([]);
        const closed = closePanel(closePanel(one.tree, "prs").tree, "previews").tree;
        expect(settle({ ...one, tree: closed }).minimized).toEqual([]);
        const applied = applyLayout(base(), {
            tree: WORKING_TREE, minimized: ["g-side", "g-none"],
        });
        expect(applied.minimized).toEqual(["g-side"]);
    });
});

describe("a closed panel comes back", () => {
    const names = (tree: DockTree) => walk(tree).groups.map((entry) => entry.panels.join("+"));

    it("reopens the preview above the agent and keeps every other group", () => {
        const closed = closePanel(BUILD_TREE, "previews");
        expect(names(closed.tree)).toEqual(["agents", "library+prs+services"]);
        const opened = openPanel(closed.tree, "previews", closed.lastPlace);
        expect(names(opened)).toEqual(["previews", "agents", "library+prs+services"]);
        // The same shape as before: a row of two whose first child is the column, at the
        // width it had. The column's own split is new, so its halves are equal.
        const root = opened.root as DockSplit;
        expect(root.direction).toBe("row");
        expect(root.sizes).toEqual((BUILD_TREE.root as DockSplit).sizes);
        const column = root.children[0] as DockSplit;
        expect(column.direction).toBe("column");
        expect(column.children.map((child) => (child as DockGroup).panels)).toEqual(
            [["previews"], ["agents"]],
        );
    });

    it("reopens a group that stood alone in a column of any preset", () => {
        for (const tree of [DEFAULT_TREE, WORKING_TREE, BUILD_TREE, REVIEW_TREE]) {
            for (const panel of PANELS.filter((entry) => isOpen(tree, entry))) {
                const closed = closePanel(tree, panel);
                const opened = openPanel(closed.tree, panel, closed.lastPlace);
                const before = PANELS.filter((entry) => isOpen(tree, entry));
                expect(PANELS.filter((entry) => isOpen(opened, entry)), panel).toEqual(before);
            }
        }
    });

    it("opens a closed panel as the last tab of the group whose + was pressed", () => {
        const closed = closePanel(DEFAULT_TREE, "library").tree;
        const opened = openIn(closed, "library", "g-side");
        expect(names(opened)).toEqual(["agents+services", "prs+previews+library"]);
        expect(walk(opened).groups.find((entry) => entry.id === "g-side")?.active)
            .toBe("library");
        expect(isOpen(openIn(closed, "library", "g-none"), "library")).toBe(true);
    });
});

describe("the New tab", () => {
    const names = (tree: DockTree) => walk(tree).groups.map((entry) => entry.panels.join("+"));
    const active = (tree: DockTree, id: string) => (
        walk(tree).groups.find((entry) => entry.id === id)?.active
    );
    const start: StoredDock = { ...defaultState(), tree: normalize(DEFAULT_TREE) };
    const inSide = openNewTab(start, "g-side");

    it("opens as the last tab of the group whose + was pressed, in front", () => {
        expect(names(inSide.tree)).toEqual(["agents+library+services", "prs+previews+new-tab"]);
        expect(active(inSide.tree, "g-side")).toBe(NEW_TAB);
        expect(panelLabel(NEW_TAB)).toBe("New tab");
        const strip = openNewTab({ ...start, minimized: ["g-side"] }, "g-side");
        expect(strip.minimized).toEqual([]);
    });

    it("is one at most: the + of another group moves it there", () => {
        const moved = openNewTab(inSide, "g-work");
        expect(names(moved.tree)).toEqual(["agents+library+services+new-tab", "prs+previews"]);
        expect(active(moved.tree, "g-work")).toBe(NEW_TAB);
        expect(active(moved.tree, "g-side")).toBe("previews");
        expect(openNewTab(moved, "g-work").tree).toEqual(moved.tree);
        expect(closeNewTab(moved).tree).toEqual(start.tree);
    });

    it("is a panel of the dock for a move, and not a place", () => {
        expect(dockPanels()).toContain(NEW_TAB);
        expect(allPanels()).not.toContain(NEW_TAB);
        for (const preset of Object.values(PRESETS)) {
            expect(isOpen(preset, NEW_TAB)).toBe(false);
        }
        const split = movePanel(inSide.tree, NEW_TAB, { group: "g-work", edge: "down" });
        expect(split.reason).toBeUndefined();
        expect(names(split.tree)).toEqual(["agents+library+services", "new-tab", "prs+previews"]);
        expect(sameLayout(layoutTree(inSide), DEFAULT_TREE)).toBe(true);
    });

    it("closes and changes nothing else: the tab it opened over is in front again", () => {
        expect(closeNewTab(inSide)).toEqual(start);
        expect(layoutTree(inSide)).toEqual(start.tree);
        expect(layoutTree(start)).toBe(start.tree);
    });

    it("gives its group and tab position to a closed panel that is chosen", () => {
        const closed = { ...start, tree: closePanel(start.tree, "services").tree };
        const opened = openNewTab(closed, "g-side");
        const middle = {
            ...opened,
            tree: movePanel(opened.tree, NEW_TAB, { group: "g-side", index: 1 }).tree,
        };
        expect(names(middle.tree)).toEqual(["agents+library", "prs+new-tab+previews"]);
        expect(choicePlace(middle.tree, "services")).toBe("here");
        const chosen = choosePanel(middle, "services").tree;
        expect(names(chosen)).toEqual(["agents+library", "prs+services+previews"]);
        expect(active(chosen, "g-side")).toBe("services");
    });

    it("brings a panel of its own group to the front", () => {
        expect(choicePlace(inSide.tree, "prs")).toBe("front");
        const chosen = choosePanel(inSide, "prs").tree;
        expect(names(chosen)).toEqual(["agents+library+services", "prs+previews"]);
        expect(active(chosen, "g-side")).toBe("prs");
    });

    it("shows a panel of another group where it is, and does not move it", () => {
        expect(choicePlace(inSide.tree, "library")).toBe("elsewhere");
        const chosen = choosePanel(inSide, "library").tree;
        expect(names(chosen)).toEqual(["agents+library+services", "prs+previews"]);
        expect(active(chosen, "g-work")).toBe("library");
        expect(active(chosen, "g-side")).toBe("previews");
    });

    it("ends a maximize and a minimize that would hide what was chosen", () => {
        const hidden: StoredDock = { ...inSide, maximized: "g-side", minimized: ["g-work"] };
        const there = choosePanel(hidden, "library");
        expect(there.maximized).toBeNull();
        expect(there.minimized).toEqual([]);
        expect(choosePanel(hidden, "prs").maximized).toBe("g-side");
    });

    it("leaves the dock alone when no New tab is open", () => {
        expect(choosePanel(start, "library")).toBe(start);
    });

    it("ends a maximize of another group when it opens, and keeps one of its own group", () => {
        const max: StoredDock = { ...start, maximized: "g-side" };
        const other = openNewTab(max, "g-work");
        expect(other.maximized).toBeNull();
        expect(active(other.tree, "g-work")).toBe(NEW_TAB);
        expect(openNewTab(max, "g-side").maximized).toBe("g-side");
        // Open already in the group that is asked for, behind the maximized one.
        const behind: StoredDock = { ...inSide, maximized: "g-work" };
        expect(openNewTab(behind, "g-side").maximized).toBeNull();
        expect(openNewTab(behind, "g-work").maximized).toBe("g-work");
    });

    it("is not kept in the stored dock: a reload shows the dock without it", () => {
        const storage = memory();
        saveDock(storage, inSide);
        expect(JSON.stringify(storage.store)).not.toContain(NEW_TAB);
        expect(JSON.stringify(storage.store)).not.toContain("newTabOver");
        expect(shape(loadDock(storage).tree)).toEqual(shape(DEFAULT_TREE));
        // Dragged into a group of its own and maximized: the group goes with it.
        const alone = movePanel(inSide.tree, NEW_TAB, { edge: "right" }).tree;
        saveDock(storage, { ...inSide, tree: alone, maximized: groupOf(alone, NEW_TAB) ?? "" });
        const loaded = loadDock(storage);
        expect(walk(loaded.tree).groups.map((entry) => entry.id)).toEqual(["g-work", "g-side"]);
        expect(loaded.maximized).toBeNull();
    });

    it("is not kept in a saved layout, and is dropped from a record that names it", () => {
        const json = serializeState(inSide);
        expect(JSON.stringify(json)).not.toContain(NEW_TAB);
        expect(parseState(json).tree).toEqual(start.tree);
        const named = {
            version: 4, maximized: null, minimized: [], lastPlaces: {},
            tree: { root: {
                kind: "group", id: "g1", panels: ["agents", NEW_TAB], active: NEW_TAB,
            } },
        };
        expect(shape(parseState(named).tree)).toEqual([["g1", ["agents"], "agents"]]);
    });

    it("closes under a preset without leaving a last place", () => {
        const applied = applyLayout(inSide, { tree: PRESETS.Review });
        expect(isOpen(applied.tree, NEW_TAB)).toBe(false);
        expect(applied.lastPlaces[NEW_TAB]).toBeUndefined();
        expect(applied.newTabOver).toBeUndefined();
    });
});

/** Rounded, so a size that was rescaled compares with the fraction it stands for. */
function sizesOf(tree: DockTree): number[] {
    const sizes = tree.root.kind === "split" ? tree.root.sizes : [];
    return sizes.map((size) => Math.round(size * 1000) / 1000);
}

/** The side column's share in the old default and the old Working: 300 px of 1,710. */
const SIDE = 300 / 1710;
const REST = [(1 - SIDE) * (640 / 1160), (1 - SIDE) * (520 / 1160)];

/** The default before 2026-12-01: Sessions | agents, library, services | prs, previews. */
const OLD_DEFAULT_ROOT = split("s-main", "row", [SIDE, ...REST], [
    group("g-sessions", ["sessions"]),
    group("g-work", ["agents", "library", "services"], "agents"),
    group("g-side", ["prs", "previews"], "previews"),
]);

/** `Working` until the drawer: Sessions over the Library in the side column. */
const OLD_WORKING_ROOT = split("s-working", "row", [SIDE, ...REST], [
    split("s-working-side", "column", [0.62, 0.38], [
        group("g-sessions", ["sessions"]),
        group("g-library", ["library"]),
    ]),
    group("g-work", ["agents", "services"], "agents"),
    group("g-side", ["prs", "previews"], "previews"),
]);

describe("a tree stored before the two levels (2026-12-01)", () => {
    /** A version-2 record around a root, as the build before the main view wrote it. */
    function stored(root: DockNode, more: Record<string, unknown> = {}) {
        return {
            version: 2, tree: { root }, maximized: null, sideHidden: false, minimized: [],
            lastPlaces: {}, ...more,
        };
    }

    it("maps the old default to the new one, and a resized one to its two work columns", () => {
        const loaded = parseState(stored(OLD_DEFAULT_ROOT, { sideHidden: true }));
        expect(sameLayout(loaded.tree, DEFAULT_TREE)).toBe(true);
        expect(shape(loaded.tree)).toEqual(shape(DEFAULT_TREE));
        // He dragged a divider: the two columns that stay keep the proportion he gave them.
        const resized = split("s-main", "row", [0.3, 0.4, 0.3], OLD_DEFAULT_ROOT.children);
        const kept = parseState(stored(resized));
        expect(shape(kept.tree)).toEqual(shape(DEFAULT_TREE));
        expect(sizesOf(kept.tree)).toEqual([0.571, 0.429]);
    });

    it("keeps Working, Build and Review as they are", () => {
        for (const tree of [WORKING_TREE, BUILD_TREE, REVIEW_TREE]) {
            expect(parseState(stored(tree.root)).tree).toEqual(tree);
        }
    });

    it("drops the panels that left the dock from his window and keeps the rest", () => {
        // tickets | sessions, projects | agents | prs, services, previews.
        const loaded = parseState(stored(
            split("s", "row", [0.2, 0.2, 0.3, 0.3], [
                group("g-tickets", ["tickets"]),
                group("g-list", ["sessions", "projects"], "projects"),
                group("g-work", ["agents"]),
                group("g-side", ["prs", "services", "previews"], "previews"),
            ]),
            {
                maximized: "g-tickets",
                minimized: ["g-tickets", "g-side"],
                lastPlaces: {
                    settings: { group: "g-list", index: 2, path: [1], edge: "left" },
                    library: { group: "g-work", index: 1, path: [2], edge: "left" },
                },
            },
        ));
        expect(shape(loaded.tree)).toEqual([
            ["g-work", ["agents"], "agents"],
            ["g-side", ["prs", "services", "previews"], "previews"],
        ]);
        // The sizes of the columns that stay are rescaled to fill the row.
        expect(sizesOf(loaded.tree)).toEqual([0.5, 0.5]);
        // The flags of the group that went go with it; a place of a retired panel goes too.
        expect(loaded.maximized).toBeNull();
        expect(loaded.minimized).toEqual(["g-side"]);
        expect(Object.keys(loaded.lastPlaces)).toEqual(["library"]);
    });

    it("keeps a group that held the Library with Tickets as a tab", () => {
        const loaded = parseState(stored(
            split("s", "row", [0.2, 0.5, 0.3], [
                group("g-side", ["library", "tickets"], "tickets"),
                group("g-work", ["agents", "settings"], "settings"),
                group("g-prs", ["prs"]),
            ]),
        ));
        // The tab that went was the active one: the group shows the first that stays.
        expect(shape(loaded.tree)).toEqual([
            ["g-side", ["library"], "library"],
            ["g-work", ["agents"], "agents"],
            ["g-prs", ["prs"], "prs"],
        ]);
    });

    it("removes a group in which a retired panel stood alone, also inside a column", () => {
        const loaded = parseState(stored(
            split("s", "row", [0.3, 0.7], [
                split("s-left", "column", [0.5, 0.5], [
                    group("g-projects", ["projects"]),
                    group("g-library", ["library"]),
                ]),
                group("g-work", ["agents", "prs"]),
            ]),
        ));
        expect(shape(loaded.tree)).toEqual([
            ["g-library", ["library"], "library"],
            ["g-work", ["agents", "prs"], "agents"],
        ]);
    });

    it("gives the default for a tree that held nothing but retired panels", () => {
        const only = stored(split("s", "row", [0.5, 0.5], [
            group("g-a", ["projects", "settings", "sessions"]),
            group("g-b", ["tickets"]),
        ]));
        expect(parseState(only).tree).toBe(DEFAULT_TREE);
        expect(withoutRetired({ root: { kind: "empty" } })).toBe(DEFAULT_TREE);
    });
});

describe("a tree stored while Sessions was a dock panel (version 3)", () => {
    /** A version-3 record around a root, as v1.0.0 wrote it. */
    function stored(root: DockNode, more: Record<string, unknown> = {}) {
        return {
            version: 3, tree: { root }, maximized: null, sideHidden: false, minimized: [],
            lastPlaces: {}, ...more,
        };
    }

    it("drops a side column that held Sessions alone and keeps the rest as he sized it", () => {
        const loaded = parseState(stored(
            split("s", "row", [0.25, 0.45, 0.3], [
                group("g-sessions", ["sessions"]),
                group("g-work", ["agents", "library"], "library"),
                split("s-right", "column", [0.7, 0.3], [
                    group("g-prs", ["prs", "previews"], "prs"),
                    group("g-shell", ["terminal", "services"], "terminal"),
                ]),
            ]),
            {
                maximized: "g-sessions",
                minimized: ["g-sessions", "g-shell"],
                lastPlaces: {
                    sessions: { group: "g-sessions", index: 0, path: [0], edge: "left" },
                    hello: { group: "g-work", index: 2, path: [1], edge: "left" },
                },
            },
        ));
        expect(shape(loaded.tree)).toEqual([
            ["g-work", ["agents", "library"], "library"],
            ["g-prs", ["prs", "previews"], "prs"],
            ["g-shell", ["terminal", "services"], "terminal"],
        ]);
        // The column that went took its quarter with it: 0.45 and 0.3 of what is left.
        expect(sizesOf(loaded.tree)).toEqual([0.6, 0.4]);
        const right = loaded.tree.root.kind === "split" ? loaded.tree.root.children[1] : undefined;
        expect(right?.kind === "split" ? right.sizes : []).toEqual([0.7, 0.3]);
        // The flags and the place of the Sessions group go with it; the others stay.
        expect(loaded.maximized).toBeNull();
        expect(loaded.minimized).toEqual(["g-shell"]);
        expect(Object.keys(loaded.lastPlaces)).toEqual(["hello"]);
    });

    it("turns Sessions over the Library into the Library's own column: Working of today", () => {
        // The column was hidden with `⌘B`: that flag is gone, and the Library shows.
        const loaded = parseState(stored(OLD_WORKING_ROOT, { sideHidden: true }));
        expect(shape(loaded.tree)).toEqual(shape(WORKING_TREE));
        expect(sameLayout(loaded.tree, WORKING_TREE)).toBe(true);
        expect(sizesOf(loaded.tree)).toEqual(sizesOf(WORKING_TREE));
        expect(loaded).not.toHaveProperty("sideHidden");
    });

    it("drops Sessions as one tab of a group and shows the first tab that stays", () => {
        const loaded = parseState(stored(
            split("s", "row", [0.4, 0.6], [
                group("g-left", ["sessions", "library", "services"], "sessions"),
                group("g-work", ["agents", "sessions", "prs"], "prs"),
            ]),
            { minimized: ["g-left"], maximized: "g-work" },
        ));
        expect(shape(loaded.tree)).toEqual([
            ["g-left", ["library", "services"], "library"],
            ["g-work", ["agents", "prs"], "prs"],
        ]);
        expect(sizesOf(loaded.tree)).toEqual([0.4, 0.6]);
        expect(loaded.minimized).toEqual(["g-left"]);
        expect(loaded.maximized).toBe("g-work");
    });

    it("maps Sessions beside the default's two columns to the default, not a lopsided tree", () => {
        const loaded = parseState(stored(OLD_DEFAULT_ROOT));
        expect(sameLayout(loaded.tree, DEFAULT_TREE)).toBe(true);
        expect(sizesOf(loaded.tree)).toEqual(sizesOf(DEFAULT_TREE));
    });

    it("gives the default for a dock that showed Sessions and nothing else", () => {
        expect(parseState(stored(group("g-sessions", ["sessions"]))).tree).toBe(DEFAULT_TREE);
    });

    it("applies the same mapping to a saved layout, and none to one saved since", () => {
        // `LayoutMenu` reads a saved layout of `settings.yaml` with `parseState`.
        const saved = { name: "Mine", tree: stored(OLD_WORKING_ROOT) };
        expect(sameLayout(parseState(saved.tree).tree, WORKING_TREE)).toBe(true);
        // Saved in this build: read as written, also a dock he emptied himself.
        const since = serializeState({ ...defaultState(), tree: { root: { kind: "empty" } } });
        expect(since["version"]).toBe(4);
        expect(since).not.toHaveProperty("sideHidden");
        expect(parseState(since).tree.root).toEqual({ kind: "empty" });
    });
});

// Goal: a session that does not have a panel (the PRs panel without a project) draws the
// layout without it, and the layout itself is not rewritten. Method: `shownDock` and the
// two edits made on what it draws, on the presets and on stored records.
describe("a session without the PRs panel", () => {
    const NO_PRS = ["prs"];
    const names = (tree: DockTree) => walk(tree).groups.map((entry) => entry.panels.join("+"));
    const frame = (tree: DockTree, id: string) => (
        fit(tree, 1300, 938).groups.find((entry) => entry.id === id)
    );
    const at = (name: keyof typeof PRESETS): StoredDock => (
        applyLayout(defaultState(), { tree: PRESETS[name] })
    );

    it("draws the stored dock itself in a session that has the panel", () => {
        for (const name of ["Default", "Working", "Build", "Review"] as const) {
            const stored = at(name);
            expect(shownDock(stored, [])).toBe(stored);
        }
        // A panel that is closed has nothing to leave out.
        const closed = { ...at("Default"), tree: closePanel(DEFAULT_TREE, "prs").tree };
        expect(shownDock(closed, NO_PRS)).toBe(closed);
    });

    it("draws no PRs tab in any preset, and no group whose only tab it was", () => {
        expect(names(shownTree(DEFAULT_TREE, NO_PRS)))
            .toEqual(["agents+library+services", "previews"]);
        expect(names(shownTree(WORKING_TREE, NO_PRS)))
            .toEqual(["library", "agents+services", "previews"]);
        expect(names(shownTree(BUILD_TREE, NO_PRS)))
            .toEqual(["previews", "agents", "library+services"]);
        expect(names(shownTree(REVIEW_TREE, NO_PRS)))
            .toEqual(["previews", "agents+library+services"]);
    });

    it("keeps every other group where it was when the PRs panel was one tab of a group", () => {
        for (const tree of [DEFAULT_TREE, WORKING_TREE, BUILD_TREE]) {
            const shown = shownTree(tree, NO_PRS);
            expect(fit(shown, 1300, 938)).toEqual(fit(tree, 1300, 938));
        }
    });

    it("gives the room of a group that is not drawn to its neighbour", () => {
        const shown = shownTree(REVIEW_TREE, NO_PRS);
        // The previews had the lower 32 % of the left column; they have the column now.
        expect(frame(REVIEW_TREE, "g-review-prev")?.height).toBeLessThan(310);
        expect(frame(shown, "g-review-prev")).toMatchObject({
            x: 0, y: 0, height: 938, width: frame(REVIEW_TREE, "g-review-prs")?.width,
        });
        expect(frame(shown, "g-review-agents")).toEqual(frame(REVIEW_TREE, "g-review-agents"));
    });

    it("collapses the previews group while detached without changing the saved layout", () => {
        const stored = at("Default");
        const detached = shownDock(stored, ["previews"]);
        expect(isOpen(detached.tree, "previews")).toBe(false);
        expect(detached.minimized).toContain("g-side");
        expect(groupOf(detached.tree, "prs")).toBe("g-side");
        expect(shownDock(showPanel(stored, "prs"), ["previews"]).minimized).toEqual([]);
        expect(shownDock(stored, []).minimized).toEqual([]);
        expect(groupOf(stored.tree, "previews")).toBe("g-side");
        const alone = shownDock(stored, ["previews", "prs"]);
        expect(groupOf(alone.tree, "agents")).toBe("g-work");
        expect(walk(alone.tree).groups).toHaveLength(1);
        expect(alone.minimized).toEqual([]);
    });

    it("shows the next tab of a group whose front tab is not drawn", () => {
        const stored = { ...at("Default"), tree: setActive(DEFAULT_TREE, "prs") };
        const side = walk(shownDock(stored, NO_PRS).tree).groups[1];
        expect(side).toMatchObject({ panels: ["previews"], active: "previews" });
        expect(groupOf(stored.tree, "prs")).toBe("g-side");
    });

    it("leaves the stored layout as it is through a switch there and back", () => {
        for (const name of ["Default", "Working", "Build", "Review"] as const) {
            const stored = at(name);
            const written = JSON.stringify(serializeState(stored));
            shownDock(stored, NO_PRS);
            expect(JSON.stringify(serializeState(stored))).toBe(written);
            expect(shownDock(stored, [])).toBe(stored);
            expect(sameLayout(stored.tree, PRESETS[name])).toBe(true);
        }
    });

    it("keeps the panel of a preset applied without it for a session that has it", () => {
        const stored = applyLayout(at("Default"), { tree: REVIEW_TREE });
        expect(isOpen(shownDock(stored, NO_PRS).tree, "prs")).toBe(false);
        expect(sameLayout(stored.tree, REVIEW_TREE)).toBe(true);
        expect(frame(shownDock(stored, []).tree, "g-review-prs"))
            .toEqual(frame(REVIEW_TREE, "g-review-prs"));
    });

    it("shows the other groups when the group maximized held the PRs panel alone", () => {
        const stored = toggleMaximize(at("Review"), "g-review-prs");
        const shown = shownDock(stored, NO_PRS);
        expect(shown.maximized).toBeNull();
        expect(names(shown.tree)).toEqual(["previews", "agents+library+services"]);
        // The flag is his: it holds again in a session that has the panel.
        expect(stored.maximized).toBe("g-review-prs");
        expect(shownDock(stored, []).maximized).toBe("g-review-prs");
    });

    it("keeps a maximized group that has another tab, on that tab", () => {
        const stored = toggleMaximize(
            { ...at("Default"), tree: setActive(DEFAULT_TREE, "prs") }, "g-side",
        );
        const shown = shownDock(stored, NO_PRS);
        expect(shown.maximized).toBe("g-side");
        expect(walk(shown.tree).groups[1]?.active).toBe("previews");
    });

    it("draws no strip for a minimized group that held the PRs panel alone", () => {
        const stored = toggleMinimize(at("Review"), "g-review-prs");
        const shown = shownDock(stored, NO_PRS);
        expect(shown.minimized).toEqual([]);
        expect(fit(shown.tree, 1300, 938, new Set(shown.minimized)).groups).toHaveLength(2);
        expect(stored.minimized).toEqual(["g-review-prs"]);
        // The PRs group was the last open one: the strips of the others open here.
        const strips = ["g-review-prev", "g-review-agents"].reduce(toggleMinimize, at("Review"));
        const alone = shownDock(strips, NO_PRS);
        const drawn = fit(alone.tree, 1300, 938, new Set(alone.minimized)).groups;
        expect(drawn.every((entry) => entry.minimized === undefined)).toBe(true);
    });

    it("writes a divider dragged without the panel to the stored split", () => {
        // Review: the row's two columns are drawn, and its split is the stored root.
        const review = resizeShown(REVIEW_TREE, NO_PRS, [], [0.5, 0.5]);
        expect(review.root).toMatchObject({ sizes: [0.5, 0.5] });
        expect(isOpen(review, "prs")).toBe(true);
        // A row whose middle column is the PRs group: the two drawn share what they had.
        const row: DockTree = {
            root: {
                kind: "split", id: "s-row", direction: "row", sizes: [0.3, 0.3, 0.4],
                children: [
                    { kind: "group", id: "g-a", panels: ["agents"], active: "agents" },
                    { kind: "group", id: "g-p", panels: ["prs"], active: "prs" },
                    { kind: "group", id: "g-v", panels: ["previews"], active: "previews" },
                ],
            },
        };
        const dragged = resizeShown(row, NO_PRS, [], [0.5, 0.5]);
        const sizes = dragged.root.kind === "split" ? dragged.root.sizes : [];
        expect(sizes[0]).toBeCloseTo(0.35);
        expect(sizes[1]).toBeCloseTo(0.3);
        expect(sizes[2]).toBeCloseTo(0.35);
        // With the panel it is the stored split's own resize.
        expect(resizeShown(row, [], [], [0.2, 0.3, 0.5])).toEqual(resize(row, [], [0.2, 0.3, 0.5]));
    });

    it("drops a tab where it was dropped among the tabs that are drawn", () => {
        // `g-side` holds prs, previews; one tab is drawn, and the drop is after it.
        const after = moveShown(DEFAULT_TREE, NO_PRS, "library", { group: "g-side", index: 1 });
        expect(walk(after.tree).groups[1]?.panels).toEqual(["prs", "previews", "library"]);
        const before = moveShown(DEFAULT_TREE, NO_PRS, "library", { group: "g-side", index: 0 });
        expect(walk(shownTree(before.tree, NO_PRS)).groups[1]?.panels)
            .toEqual(["library", "previews"]);
        expect(moveShown(DEFAULT_TREE, [], "library", { group: "g-side", index: 1 }))
            .toEqual(movePanel(DEFAULT_TREE, "library", { group: "g-side", index: 1 }));
    });

    it("loads a stored layout unchanged, with the panel in it", () => {
        const written = JSON.stringify(serializeState(at("Review")));
        const memory = new Map<string, string>([["spinner.dock.v1", written]]);
        const storage = {
            getItem: (key: string) => memory.get(key) ?? null,
            setItem: (key: string, value: string) => void memory.set(key, value),
        };
        const loaded = loadDock(storage);
        expect(sameLayout(loaded.tree, REVIEW_TREE)).toBe(true);
        shownDock(loaded, NO_PRS);
        saveDock(storage, loaded);
        expect(memory.get("spinner.dock.v1")).toBe(written);
    });

    it("loads a layout stored before the Database panel, and one that holds it", () => {
        // A layout of a build without the panel names none: it loads as it was written.
        const old = parseState(JSON.parse(JSON.stringify(serializeState(at("Review")))));
        expect(sameLayout(old.tree, REVIEW_TREE)).toBe(true);
        expect(isOpen(old.tree, "database")).toBe(false);
        const opened = openPanel(old.tree, "database", null);
        const again = parseState(JSON.parse(JSON.stringify(serializeState({
            ...old, tree: opened,
        }))));
        expect(isOpen(again.tree, "database")).toBe(true);
        expect(sameLayout(again.tree, opened)).toBe(true);
    });
});
