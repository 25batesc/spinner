// Goal: a right-click on a link in an answer offers to open it where a click would and to
// copy what it points at, by the kind of link, and leaves the page's own menu for any other.
import { describe, expect, it } from "vitest";

import { linkMenuItems, type LinkFacts } from "./link-menu.ts";

const BASE: LinkFacts = {
    href: "",
    sessionFile: null,
    libraryFile: null,
    sessionPath: "/Users/op/.spinner/sessions/s077-local",
    libraryPath: "/Users/op/code/game/docs",
    origin: "http://127.0.0.1:7777",
};

describe("linkMenuItems", () => {
    it("opens a session file in the Library and copies its absolute path", () => {
        const items = linkMenuItems({ ...BASE, href: "#", sessionFile: "artifacts/a/plan.md" });
        expect(items).toEqual([
            {
                label: "Open in Library",
                action: { kind: "open-file", path: "artifacts/a/plan.md" },
            },
            {
                label: "Copy path",
                action: {
                    kind: "copy",
                    text: "/Users/op/.spinner/sessions/s077-local/artifacts/a/plan.md",
                },
            },
        ]);
        const bare = linkMenuItems({ ...BASE, sessionPath: undefined, sessionFile: "MISSION.md" });
        expect(bare[1]?.action).toEqual({ kind: "copy", text: "MISSION.md" });
    });

    it("opens a library file in the project library and copies its path there", () => {
        const items = linkMenuItems({ ...BASE, href: "#", libraryFile: "design/map.md" });
        expect(items.map((item) => item.label)).toEqual(["Open in Project library", "Copy path"]);
        const text = "/Users/op/code/game/docs/design/map.md";
        expect(items[1]?.action).toEqual({ kind: "copy", text });
    });

    it("opens a web link in the browser and copies its address", () => {
        const href = "https://field.example.com/projects/42?mode=direct";
        expect(linkMenuItems({ ...BASE, href })).toEqual([
            { label: "Open link", action: { kind: "open-url", url: href } },
            { label: "Copy link", action: { kind: "copy", text: href } },
        ]);
        const mail = linkMenuItems({ ...BASE, href: "mailto:op@example.com" });
        expect(mail.map((item) => item.label)).toEqual(["Open link", "Copy link"]);
    });

    it("follows a link into the app and copies the app's address of that place", () => {
        const href = "#/s/s077-local/code/backend/src/app.ts";
        expect(linkMenuItems({ ...BASE, href })).toEqual([
            { label: "Open", action: { kind: "follow", href } },
            {
                label: "Copy link",
                action: { kind: "copy", text: `http://127.0.0.1:7777/${href}` },
            },
        ]);
    });

    it("offers nothing for another link, so the page's own menu stays", () => {
        expect(linkMenuItems({ ...BASE, href: "#" })).toEqual([]);
        expect(linkMenuItems({ ...BASE, href: "src/app.ts" })).toEqual([]);
        expect(linkMenuItems({ ...BASE, href: "javascript:alert(1)" })).toEqual([]);
    });
});
