import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
    BUILD_TREE,
    DEFAULT_TREE,
    PANELS,
    MORE_TERMINALS,
    PRESETS,
    REVIEW_TREE,
    OLD_DEFAULT_TREE,
    WORKING_TREE,
    applyLayout,
    closePanel,
    fromLegacy,
    groupOf,
    isOpen,
    loadDock,
    movePanel,
    normalize,
    openIn,
    openPanel,
    openTerminals,
    parse,
    parseState,
    resize,
    sameLayout,
    serializeState,
    setActive,
    allPanels,
    fromRevision2,
    panelLabel,
    sideColumn,
    toggleMaximize,
    toggleMinimize,
    walk,
    revealPanel,
    settle,
    defaultState,
    type DockGroup,
    type DockNode,
    type DockSplit,
    type DockTree,
    type HitRects,
    type StoredDock,
} from "./dock.ts";
import { adjacentGroup, dropTarget, fit, hitToTarget } from "./dock-geom.ts";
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

/** A root row of three columns, for the cases that need a middle child: the old default. */
const THREE_COLUMNS = OLD_DEFAULT_TREE;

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
                group("g1", ["agents", "terminal"]),
                group("g2", ["library"]),
                group("g3", ["services"]),
                group("g4", ["prs"]),
                group("g5", ["previews"]),
                group("g6", ["sessions"]),
                group("g7", ["hello"]),
                group("g8", []),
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
                    group("d", ["sessions"]),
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
        const stored: StoredDock = { ...defaultState(), tree: BUILD_TREE, sideHidden: true };
        const build = parseState(serializeState(stored));
        expect(sameLayout(build.tree, BUILD_TREE)).toBe(true);
        expect(build.sideHidden).toBe(true);
        expect(isOpen(build.tree, "sessions")).toBe(false);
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
        expect(openTerminals(parseState({ version: 2, tree: PRESETS.Default.tree }).tree))
            .toEqual(openTerminals(PRESETS.Default.tree));
    });

    it("drops a panel the build does not have, and keeps the rest of the saved tree", () => {
        const saved = {
            version: 3,
            tree: {
                root: split("s", "row", [0.2, 0.5, 0.3], [
                    group("g-side", ["sessions", "hello"], "hello"),
                    group("g-work", ["agents", "notes", "prs"], "prs"),
                    group("g-gone", ["notes"]),
                ]),
            },
            maximized: "g-work",
            sideHidden: false,
            minimized: ["g-side"],
            lastPlaces: {},
        };
        // With the plugin: its panel stays; the panel nobody has goes, and its group with it.
        const kept = parseState(saved);
        expect(shape(kept.tree)).toEqual([
            ["g-side", ["sessions", "hello"], "hello"],
            ["g-work", ["agents", "prs"], "prs"],
        ]);
        expect(kept.maximized).toBe("g-work");
        expect(kept.minimized).toEqual(["g-side"]);
        // Without the plugin: the same file loads, less the plugin's panel.
        setUiPlugins([]);
        try {
            const base = parseState(saved);
            expect(shape(base.tree)).toEqual([
                ["g-side", ["sessions"], "sessions"],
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
        expect(isOpen(tree, "sessions")).toBe(false);
        expect(sideColumn(tree)).toBeNull();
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
        // The legacy record gains no Sessions column: the list is the main view's.
        expect(isOpen(tree, "sessions")).toBe(false);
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

describe("open, close, side column, presets", () => {
    it("round-trips a panel whose group remains and one whose group vanished", () => {
        const closed = closePanel(DEFAULT_TREE, "library");
        expect(closed.lastPlace?.group).toBe("g-work");
        expect(closed.lastPlace?.index).toBe(1);
        expect(isOpen(closed.tree, "library")).toBe(false);
        const back = openPanel(closed.tree, "library", closed.lastPlace);
        expect(groupNode(back, "g-work")?.panels).toEqual(["agents", "library", "services"]);

        const sessions = closePanel(THREE_COLUMNS, "sessions");
        expect(groupNode(sessions.tree, "g-sessions")).toBeUndefined();
        expect(sideColumn(sessions.tree)).toBeNull();
        const restored = openPanel(sessions.tree, "sessions", sessions.lastPlace);
        expect(sideColumn(restored)?.kind).toBe("group");
        expect(groupOf(restored, "sessions")).toBe("g-sessions");
        if (restored.root.kind === "split") {
            expect(restored.root.children[0]?.kind).toBe("group");
        }
    });

    it("opens a closed panel in the default place when it has no last place", () => {
        // A plugin's panel is a session panel: a tab of the largest group, as the base's.
        const opened = openPanel(DEFAULT_TREE, "hello", null);
        expect(groupNode(opened, "g-work")?.panels).toContain("hello");
        expect(groupNode(openPanel(DEFAULT_TREE, "terminal", null), "g-work")?.panels)
            .toContain("terminal");
        // Sessions alone opens as a side column at the left.
        const side = openPanel(DEFAULT_TREE, "sessions", null);
        expect(sideColumn(side)?.kind).toBe("group");
        if (side.root.kind === "split") {
            const first = side.root.children[0];
            expect(first?.kind === "group" ? first.panels : []).toEqual(["sessions"]);
        }
    });

    it("applying a layout opens and closes panels and keeps a closed panel's place", () => {
        const current = { ...defaultState(), tree: OLD_DEFAULT_TREE };
        const applied = applyLayout(current, { tree: BUILD_TREE, sideHidden: true });
        expect(isOpen(applied.tree, "sessions")).toBe(false);
        expect(isOpen(applied.tree, "previews")).toBe(true);
        expect(applied.sideHidden).toBe(true);
        expect(applied.lastPlaces.sessions?.group).toBe("g-sessions");
        const back = applyLayout(applied, { tree: WORKING_TREE, sideHidden: false });
        expect(isOpen(back.tree, "sessions")).toBe(true);
        expect(isOpen(back.tree, "library")).toBe(true);
    });

    it("each preset normalizes to itself and holds what it should", () => {
        for (const name of ["Default", "Working", "Build", "Review"] as const) {
            const preset = PRESETS[name];
            expect(normalize(preset.tree)).toEqual(preset.tree);
        }
        // Default holds no Sessions panel (his answer of 2026-12-01); Working docks it.
        expect(panelsOf(DEFAULT_TREE).sort()).toEqual(
            ["agents", "library", "previews", "prs", "services"],
        );
        expect(sideColumn(DEFAULT_TREE)).toBeNull();
        expect(isOpen(WORKING_TREE, "sessions")).toBe(true);
        expect(sideColumn(WORKING_TREE)?.kind).toBe("split");
        expect(groupOf(WORKING_TREE, "library")).not.toBe(groupOf(WORKING_TREE, "sessions"));
        expect(groupOf(WORKING_TREE, "agents")).toBe(groupOf(WORKING_TREE, "services"));
        expect(isOpen(BUILD_TREE, "sessions")).toBe(false);
        expect(PRESETS.Build.sideHidden).toBe(true);
        expect(isOpen(REVIEW_TREE, "sessions")).toBe(false);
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

    it("turns the right group of a row into a 36 px strip and gives the rest its room", () => {
        const frames = fit(WORKING_TREE, 1200, 800, new Set(["g-side"]));
        const side = frames.groups.find((frame) => frame.id === "g-side");
        expect(side).toMatchObject({ width: 36, height: 800, minimized: "strip" });
        expect(side?.collapsed).toBe(true);
        expect((side?.x ?? 0) + 36).toBeCloseTo(1200);
        // The room goes to the work area; the sessions column keeps its width.
        const before = fit(WORKING_TREE, 1200, 800).groups;
        const width = (list: typeof before, id: string) => (
            list.find((frame) => frame.id === id)?.width ?? -1
        );
        expect(width(frames.groups, "g-sessions")).toBeCloseTo(width(before, "g-sessions"));
        expect(width(frames.groups, "g-work"))
            .toBeCloseTo(width(before, "g-work") + width(before, "g-side") - 36);
        // The divider beside the strip does not drag; the other moves with the pointer.
        const root = frames.dividers.filter((divider) => divider.path.length === 0);
        expect(root.map((divider) => divider.fixed)).toEqual([false, true]);
        // One whole fraction is the row less its two handles, minimized group or not.
        expect(root[0]?.unit).toBeCloseTo(1200 - 12);
    });

    it("turns a group of a column into its tab row", () => {
        const frames = fit(WORKING_TREE, 1200, 800, new Set(["g-library"]));
        const library = frames.groups.find((frame) => frame.id === "g-library");
        expect(library).toMatchObject({ height: 36, minimized: "row" });
        const sessions = frames.groups.find((frame) => frame.id === "g-sessions");
        expect((sessions?.height ?? 0) + 6 + 36).toBeCloseTo(800);
    });

    it("makes a column whose groups are all minimized one strip, shared by its groups", () => {
        const frames = fit(WORKING_TREE, 1200, 800, new Set(["g-sessions", "g-library"]));
        const sessions = frames.groups.find((frame) => frame.id === "g-sessions");
        const library = frames.groups.find((frame) => frame.id === "g-library");
        expect(sessions).toMatchObject({ x: 0, width: 36, minimized: "strip" });
        expect(library).toMatchObject({ x: 0, width: 36, minimized: "strip" });
        expect((sessions?.height ?? 0) + (library?.height ?? 0) + 6).toBeCloseTo(800);
    });

    it("draws every group open when all of them are minimized", () => {
        const all = new Set(["g-sessions", "g-library", "g-work", "g-side"]);
        const frames = fit(WORKING_TREE, 1200, 800, all);
        expect(frames.groups.every((frame) => frame.minimized === undefined)).toBe(true);
    });

    it("toggles, keeps the last open group open, and ends a maximize of that group", () => {
        const one = toggleMinimize({ ...base(), maximized: "g-side" }, "g-side");
        expect(one.minimized).toEqual(["g-side"]);
        expect(one.maximized).toBeNull();
        expect(toggleMinimize(one, "g-side").minimized).toEqual([]);
        expect(toggleMinimize(base(), "g-none")).toEqual(base());
        const three = ["g-sessions", "g-library", "g-side"].reduce(toggleMinimize, base());
        expect(three.minimized).toHaveLength(3);
        expect(toggleMinimize(three, "g-work")).toBe(three);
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
            tree: WORKING_TREE, sideHidden: false, minimized: ["g-side", "g-none"],
        });
        expect(applied.minimized).toEqual(["g-side"]);
    });
});

describe("a closed panel comes back", () => {
    const names = (tree: DockTree) => walk(tree).groups.map((entry) => entry.panels.join("+"));

    it("reopens the Library under Sessions and keeps every other group", () => {
        const closed = closePanel(WORKING_TREE, "library");
        expect(names(closed.tree)).toEqual(["sessions", "agents+services", "prs+previews"]);
        const opened = openPanel(closed.tree, "library", closed.lastPlace);
        expect(names(opened)).toEqual(
            ["sessions", "library", "agents+services", "prs+previews"],
        );
        // The same shape as before: a row of three whose first child is the side column,
        // at the width it had. The column's own split is new, so its halves are equal.
        const root = opened.root as DockSplit;
        expect(root.direction).toBe("row");
        expect(root.sizes).toEqual((WORKING_TREE.root as DockSplit).sizes);
        const side = root.children[0] as DockSplit;
        expect(side.direction).toBe("column");
        expect(side.children.map((child) => (child as DockGroup).panels)).toEqual(
            [["sessions"], ["library"]],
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

describe("a tree stored before the two levels (2026-12-01)", () => {
    /** A version-2 record around a root, as the build before the main view wrote it. */
    function stored(root: DockNode, more: Record<string, unknown> = {}) {
        return {
            version: 2, tree: { root }, maximized: null, sideHidden: false, minimized: [],
            lastPlaces: {}, ...more,
        };
    }

    it("maps the untouched old default to the new one, and keeps a resized one", () => {
        const loaded = parseState(stored(OLD_DEFAULT_TREE.root, { sideHidden: true }));
        expect(loaded.tree).toBe(DEFAULT_TREE);
        expect(loaded.sideHidden).toBe(false);
        expect(isOpen(loaded.tree, "sessions")).toBe(false);
        // He dragged a divider: the tree is his arrangement and keeps its Sessions column.
        const resized = resize(OLD_DEFAULT_TREE, [], [0.3, 0.4, 0.3]);
        const kept = parseState(stored(resized.root));
        expect(sameLayout(kept.tree, resized)).toBe(true);
        expect(sideColumn(kept.tree)?.kind).toBe("group");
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
            ["g-list", ["sessions"], "sessions"],
            ["g-work", ["agents"], "agents"],
            ["g-side", ["prs", "services", "previews"], "previews"],
        ]);
        // The sizes of the columns that stay are rescaled to fill the row.
        const sizes = loaded.tree.root.kind === "split" ? loaded.tree.root.sizes : [];
        expect(sizes.map((size) => Math.round(size * 1000) / 1000)).toEqual([0.25, 0.375, 0.375]);
        // The flags of the group that went go with it; a place of a retired panel goes too.
        expect(loaded.maximized).toBeNull();
        expect(loaded.minimized).toEqual(["g-side"]);
        expect(Object.keys(loaded.lastPlaces)).toEqual(["library"]);
    });

    it("keeps a side column that held Sessions with Tickets as a tab", () => {
        const loaded = parseState(stored(
            split("s", "row", [0.2, 0.5, 0.3], [
                group("g-side", ["sessions", "tickets"], "tickets"),
                group("g-work", ["agents", "settings"], "settings"),
                group("g-prs", ["prs"]),
            ]),
        ));
        // The tab that went was the active one: the group shows the first that stays.
        expect(shape(loaded.tree)).toEqual([
            ["g-side", ["sessions"], "sessions"],
            ["g-work", ["agents"], "agents"],
            ["g-prs", ["prs"], "prs"],
        ]);
        expect(sideColumn(loaded.tree)?.kind).toBe("group");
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
            group("g-a", ["projects", "settings"]),
            group("g-b", ["tickets"]),
        ]));
        expect(parseState(only).tree).toBe(DEFAULT_TREE);
        expect(fromRevision2({ root: { kind: "empty" } })).toBe(DEFAULT_TREE);
    });

    it("applies the same mapping to a saved layout, and none to one saved since", () => {
        // `LayoutMenu` reads a saved layout of `settings.yaml` with `parseState`.
        const saved = stored(OLD_DEFAULT_TREE.root);
        expect(parseState(saved).tree).toBe(DEFAULT_TREE);
        // Arranged in this build and equal to the old default: it is kept as he saved it.
        const since = serializeState({ ...defaultState(), tree: OLD_DEFAULT_TREE });
        expect(since["version"]).toBe(3);
        expect(sideColumn(parseState(since).tree)?.kind).toBe("group");
    });
});
