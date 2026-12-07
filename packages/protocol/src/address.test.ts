// Goal: prove the rules of a service's address: the short name a title gives, what a short
// name may be, how a taken one is made unique, which project names are a label, and which
// address is the shown one. Method: call the pure functions with titles and sessions.
import { describe, expect, it } from "vitest";
import {
    SHORT_NAME_CHARS_MAX,
    id_address_count,
    named_session_host,
    project_label,
    session_hosts,
    short_name_from_title,
    short_name_problem,
    shown_address,
    unique_short_name,
} from "./address.js";

const plain = { services: { web: { host: "web", env: { API: "http://api.${SESSION_HOST}" } } } };
const with_id = {
    services: {
        web: { host: "web", env: { API: "http://api.${SESSION_ID}.localhost", B: "${SESSION_ID}" } },
        api: { host: "api", env: { WEB: "http://web.${SESSION_ID}.localhost" } },
    },
};

describe("short_name_from_title", () => {
    it.each([
        ["Pricing evals", "atlas", "s039", "pricing-evals"],
        ["Gear drops for the arena", "arena", "s073", "gear-drops"],
        ["Platformer", undefined, "s081", "platformer"],
        ["Fix the refund flow in checkout", "webshop", "s017", "fix-refund-flow"],
        ["Add CSV export to the orders page", "webshop", "s210", "add-csv-export"],
        ["Webshop: make the web shop faster, please", "webshop", "s044", "make-web-shop"],
        ["Évaluations du modèle — résumé", "atlas", "s051", "evaluations-du-modele"],
        ["2026 Q4 planning notes", "acme", "s052", "q4-planning-notes"],
        [
            "Internationalization of the administration console", "acme", "s053",
            "internationalization",
        ],
        ["S3", "acme", "s054", "s054"],
        ["the of and", "atlas", "s055", "s055"],
        ["修复登录", undefined, "s056", "s056"],
    ])("%s (project %s, %s) gives %s", (title, project, id, expected) => {
        const name = short_name_from_title(title, project, id);
        expect(name).toBe(expected);
        expect(short_name_problem(name, id)).toBeNull();
    });

    it("drops each word of a project's name of several words", () => {
        expect(short_name_from_title("Sample stack login page", "sample-stack", "s1"))
            .toBe("login-page");
    });

    it("cuts one word that is longer than a short name may be", () => {
        const name = short_name_from_title("a".repeat(40), undefined, "s1");
        expect(name).toBe("a".repeat(SHORT_NAME_CHARS_MAX));
    });
});

describe("short_name_problem", () => {
    it.each(["evals", "gear-drops", "a", "x1-2", "a".repeat(30)])("takes %s", (name) => {
        expect(short_name_problem(name, "s17")).toBeNull();
    });

    it.each(["", "Evals", "1st", "-x", "x-", "a b", "a.b", "é", "a".repeat(31)])(
        "refuses \"%s\" with a sentence",
        (name) => {
            expect(short_name_problem(name, "s17")).toMatch(/^A short name /);
        },
    );

    it("refuses another session's id and takes the session's own", () => {
        expect(short_name_problem("s18", "s17")).toBe(
            "s18 reads as a session's id; pick another short name.",
        );
        expect(short_name_problem("s17", "s17")).toBeNull();
    });
});

describe("unique_short_name", () => {
    it("keeps a free name and numbers a taken one from 2", () => {
        expect(unique_short_name("evals", ["drops"])).toBe("evals");
        expect(unique_short_name("evals", ["evals"])).toBe("evals-2");
        expect(unique_short_name("evals", ["evals", "evals-2"])).toBe("evals-3");
    });

    it("cuts a long name so the number fits", () => {
        const long = `${"a".repeat(28)}-b`;
        const unique = unique_short_name(long, [long]);
        expect(unique).toBe(`${"a".repeat(28)}-2`);
        expect(short_name_problem(unique, "s1")).toBeNull();
    });
});

describe("project_label", () => {
    it("is the name for a name that is a DNS label", () => {
        expect(project_label("atlas")).toBe("atlas");
        expect(project_label("my-game-2")).toBe("my-game-2");
        expect(project_label("3d")).toBe("3d");
    });

    it("is null for a name that is not a label, and for one that reads as an id", () => {
        expect(project_label("-atlas")).toBeNull();
        expect(project_label("atlas-")).toBeNull();
        expect(project_label("a".repeat(64))).toBeNull();
        expect(project_label("s3")).toBeNull();
    });
});

describe("the addresses of a session", () => {
    it("counts the places a stack spec writes its addresses with the id", () => {
        expect(id_address_count(plain)).toBe(0);
        expect(id_address_count(with_id)).toBe(2);
    });

    it("has the project in the address when there is one", () => {
        expect(named_session_host({ id: "s39", short_name: "evals", project: "atlas" }))
            .toBe("evals.atlas.localhost");
        expect(named_session_host({ id: "s81", short_name: "platformer" }))
            .toBe("platformer.localhost");
        expect(named_session_host({ id: "s39", project: "atlas" })).toBeNull();
        expect(named_session_host({ id: "s39", short_name: "evals", project: "-x" })).toBeNull();
    });

    it("shows the address with the short name, and always keeps the one with the id", () => {
        const session = { id: "s39", short_name: "evals", project: "atlas" };
        expect(shown_address(session, plain)).toBe("name");
        expect(session_hosts(session, plain)).toEqual(["evals.atlas.localhost", "s39.localhost"]);
    });

    it("shows the address with the id while the stack spec writes it", () => {
        const session = { id: "s39", short_name: "evals", project: "atlas" };
        expect(shown_address(session, with_id)).toBe("id");
        expect(session_hosts(session, with_id)).toEqual(["s39.localhost", "evals.atlas.localhost"]);
    });

    it("has the address with the id alone before a session has a short name", () => {
        expect(shown_address({ id: "s39", project: "atlas" }, plain)).toBe("id");
        expect(session_hosts({ id: "s39", project: "atlas" }, plain)).toEqual(["s39.localhost"]);
        expect(session_hosts({ id: "s39", short_name: "s39" }, plain)).toEqual(["s39.localhost"]);
    });
});
