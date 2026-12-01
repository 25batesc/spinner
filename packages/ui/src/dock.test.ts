import { describe, expect, it } from "vitest";

import {
    BUILD_TREE,
    DEFAULT_TREE,
    PANELS,
    REVIEW_TREE,
    adjacentGroup,
    dropTarget,
    fit,
    fromLegacy,
    groupOf,
    hitToTarget,
    loadDock,
    movePanel,
    normalize,
    parse,
    resize,
    sameLayout,
    serialize,
    setActive,
    toggleMaximize,
    type DockGroup,
    type DockNode,
    type DockSplit,
    type DockTree,
    type HitRects,
} from "./dock.ts";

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
        expect(panels.sort()).toEqual([...PANELS].sort());
        expect(walkDepth(once)).toBeLessThanOrEqual(3);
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

    it("unwraps a split with one child and adds a missing panel to the first group", () => {
        const tree = normalize({
            root: split("s", "column", [1], [
                group("only", ["agents", "library"]),
            ]),
        });
        expect(tree.root.kind).toBe("group");
        if (tree.root.kind === "group") {
            expect(tree.root.panels.slice(0, 2)).toEqual(["agents", "library"]);
            expect(tree.root.panels).toEqual([...PANELS]);
        }
    });

    it("folds a fourth split level and a seventh group instead of keeping them", () => {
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
        expect(walkDepth(deep)).toBeLessThanOrEqual(3);
        expect(panelsOf(deep).sort()).toEqual([...PANELS].sort());
        const wide = normalize({
            root: split("s", "row", [1, 1, 1, 1, 1, 1, 1], [
                group("g1", ["agents"]),
                group("g2", ["library"]),
                group("g3", ["services"]),
                group("g4", ["prs"]),
                group("g5", ["previews"]),
                group("g6", []),
                group("g7", []),
            ]),
        });
        expect(countGroups(wide)).toBeLessThanOrEqual(6);
        expect(panelsOf(wide).sort()).toEqual([...PANELS].sort());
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
        const down = movePanel(DEFAULT_TREE, "previews", { group: "g-work", edge: "up" });
        expect(down.reason).toBeUndefined();
        const left = down.tree.root.kind === "split" ? down.tree.root.children[0] : undefined;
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

    it("refuses a fourth split level, returning the same tree", () => {
        const deep = normalize({
            root: split("1", "row", [0.5, 0.5], [
                split("2", "column", [0.5, 0.5], [
                    split("3", "row", [0.5, 0.5], [
                        group("a", ["agents", "library"]),
                        group("b", ["services"]),
                    ]),
                    group("c", ["prs"]),
                ]),
                group("d", ["previews"]),
            ]),
        });
        expect(walkDepth(deep)).toBe(3);
        const nested = movePanel(deep, "library", { group: "a", edge: "down" });
        expect(nested.tree).toBe(deep);
        expect(nested.reason).toBe("That would nest splits more than three deep.");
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
        const next = resize(DEFAULT_TREE, [], [0.7, 0.3]);
        expect(next.root.kind).toBe("split");
        if (next.root.kind === "split") {
            expect(next.root.sizes[0]).toBeCloseTo(0.7);
            expect(next.root.sizes[1]).toBeCloseTo(0.3);
        }
        expect(resize(DEFAULT_TREE, [0], [0.5, 0.5])).toBe(DEFAULT_TREE);
    });

    it("toggles maximize as a flag beside the tree", () => {
        const stored = { tree: DEFAULT_TREE, maximized: null };
        const on = toggleMaximize(stored, "g-side");
        expect(on.tree).toBe(DEFAULT_TREE);
        expect(on.maximized).toBe("g-side");
        expect(toggleMaximize(on, "g-side").maximized).toBeNull();
        expect(toggleMaximize(stored, "missing")).toBe(stored);
    });
});

describe("fit", () => {
    it("gives the default tree two rectangles that fill a wide window", () => {
        const frames = fit(DEFAULT_TREE, 1200, 800);
        expect(frames.groups).toHaveLength(2);
        expect(frames.groups.every((frame) => !frame.collapsed)).toBe(true);
        const width = frames.groups.reduce((total, frame) => total + frame.width, 0);
        expect(width + 6).toBeCloseTo(1200);
        expect(frames.groups.every((frame) => frame.height === 800)).toBe(true);
        expect(frames.dividers).toHaveLength(1);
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
    it("round-trips a tree and turns garbage into the default", () => {
        const back = parse(serialize(BUILD_TREE));
        expect(sameLayout(back, BUILD_TREE)).toBe(true);
        expect(parse(null)).toEqual(normalize(DEFAULT_TREE));
        expect(parse("{")).toEqual(normalize(DEFAULT_TREE));
        expect(parse({ kind: "split", direction: "row", children: "nope" }))
            .toEqual(normalize(DEFAULT_TREE));
        expect(() => parse(undefined)).not.toThrow();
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
        node.kind === "group" ? 0 : 1 + Math.max(0, ...node.children.map(depthOf))
    );
    return depthOf(tree.root);
}

