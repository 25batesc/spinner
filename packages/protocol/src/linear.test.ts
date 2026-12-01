// Goal: an id or a Linear URL becomes one identifier, and a project's team key is the only
// one a text is searched for. Method: the pure functions, no daemon and no Linear.
import { describe, expect, it } from "vitest";
import { linear_ids_in, parse_linear_ref, text_names_ticket } from "./linear.js";

describe("parse_linear_ref", () => {
    it("reads an id and a Linear issue URL, and refuses junk", () => {
        expect(parse_linear_ref("GKA-2688")).toBe("GKA-2688");
        expect(parse_linear_ref("  gka-2688  ")).toBe("GKA-2688");
        expect(parse_linear_ref("https://linear.app/knit/issue/GKA-2688")).toBe("GKA-2688");
        expect(parse_linear_ref("https://linear.app/knit/issue/gka-2688/admin-ux")).toBe(
            "GKA-2688",
        );
        expect(parse_linear_ref("https://linear.app/knit/issue/GKA-2688?noRedirect=1"))
            .toBe("GKA-2688");
        expect(parse_linear_ref("fix the weighting (GKA-2688)")).toBeNull();
        expect(parse_linear_ref("GKA")).toBeNull();
        expect(parse_linear_ref("https://github.com/acme/web/pull/412")).toBeNull();
        expect(parse_linear_ref("https://linear.app/knit/team/GKA/all")).toBeNull();
        expect(parse_linear_ref("")).toBeNull();
    });
});

describe("linear_ids_in", () => {
    it("keeps the project's team, including a branch and a URL, and drops the rest", () => {
        const text = [
            "fix(weighting): admin UX (GKA-2688)",
            "branch feat/gka-12-admin-ux",
            "https://linear.app/knit/issue/GKA-7/slug",
            "WEB-3 is another team, and XGKA-9 is not a word",
            "GKA-2688 again, and GKA-100 stands alone",
        ].join("\n");
        expect(linear_ids_in(text, "GKA")).toEqual(["GKA-2688", "GKA-12", "GKA-7", "GKA-100"]);
        expect(linear_ids_in(text, "WEB")).toEqual(["WEB-3"]);
        expect(linear_ids_in("GKA-1", "nope!")).toEqual([]);
        expect(text_names_ticket("feat/gka-2688-admin", "GKA-2688")).toBe(true);
        expect(text_names_ticket("feat/gka-2688-admin", "GKA-268")).toBe(false);
    });
});
