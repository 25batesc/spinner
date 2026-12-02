// Goal: an id or a Linear URL becomes one identifier, and a project's team key is the only
// one a text is searched for. Method: the pure functions, no daemon and no Linear.
import { describe, expect, it } from "vitest";
import { linear_ids_in, parse_linear_ref, text_names_ticket } from "./linear.js";

describe("parse_linear_ref", () => {
    it("reads an id and a Linear issue URL, and refuses junk", () => {
        expect(parse_linear_ref("ENG-2688")).toBe("ENG-2688");
        expect(parse_linear_ref("  eng-2688  ")).toBe("ENG-2688");
        expect(parse_linear_ref("https://linear.app/acme/issue/ENG-2688")).toBe("ENG-2688");
        expect(parse_linear_ref("https://linear.app/acme/issue/eng-2688/admin-ux")).toBe(
            "ENG-2688",
        );
        expect(parse_linear_ref("https://linear.app/acme/issue/ENG-2688?noRedirect=1"))
            .toBe("ENG-2688");
        expect(parse_linear_ref("fix the shipping (ENG-2688)")).toBeNull();
        expect(parse_linear_ref("ENG")).toBeNull();
        expect(parse_linear_ref("https://github.com/acme/web/pull/412")).toBeNull();
        expect(parse_linear_ref("https://linear.app/acme/team/ENG/all")).toBeNull();
        expect(parse_linear_ref("")).toBeNull();
    });
});

describe("linear_ids_in", () => {
    it("keeps the project's team, including a branch and a URL, and drops the rest", () => {
        const text = [
            "fix(shipping): admin UX (ENG-2688)",
            "branch feat/eng-12-admin-ux",
            "https://linear.app/acme/issue/ENG-7/slug",
            "WEB-3 is another team, and XENG-9 is not a word",
            "ENG-2688 again, and ENG-100 stands alone",
        ].join("\n");
        expect(linear_ids_in(text, "ENG")).toEqual(["ENG-2688", "ENG-12", "ENG-7", "ENG-100"]);
        expect(linear_ids_in(text, "WEB")).toEqual(["WEB-3"]);
        expect(linear_ids_in("ENG-1", "nope!")).toEqual([]);
        expect(text_names_ticket("feat/eng-2688-admin", "ENG-2688")).toBe(true);
        expect(text_names_ticket("feat/eng-2688-admin", "ENG-268")).toBe(false);
    });
});
