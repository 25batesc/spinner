// Goal: the preview bar cuts a service's address in the middle and keeps the service and
// `.localhost`, and the short name's control says why it is off and what the name is in.
// Method: the pure functions with addresses and session views.
import { describe, expect, it } from "vitest";

import type { ServiceView } from "@spinner/protocol";

import {
    addressParts, addressTitle, otherAddressTitle, shortNameLine, shortNameOff,
} from "./address.ts";

function web(host: string, other: string): ServiceView {
    return {
        name: "web", where: "host", status: "healthy", host, other_hosts: [other],
        url: `http://${host}`, process: null, preview: "frame",
    };
}

describe("addressParts", () => {
    it("keeps the service and .localhost apart from the session's part and the path", () => {
        expect(addressParts("http://web.feasbot-evals.atlas.localhost:8080/orders/12?x=1#top"))
            .toEqual({
                scheme: "http://", label: "web.", middle: "feasbot-evals.atlas",
                end: ".localhost:8080", rest: "/orders/12?x=1#top",
            });
        expect(addressParts("http://play.platformer.localhost")).toEqual({
            scheme: "http://", label: "play.", middle: "platformer", end: ".localhost", rest: "",
        });
        expect(addressParts("http://web.s039.localhost/")?.middle).toBe("s039");
    });

    it("is null for an address that is not a service's", () => {
        expect(addressParts("https://example.com/a")).toBeNull();
        expect(addressParts("http://localhost:7777/")).toBeNull();
        expect(addressParts("about:blank")).toBeNull();
    });

    it("puts the parts back together as the address", () => {
        const url = "http://console.gear-drops.arena.localhost/play";
        const parts = addressParts(url);
        const { scheme, label, middle, end, rest } = parts ?? {};
        expect(`${scheme}${label}${middle}${end}${rest}`).toBe(url);
    });
});

describe("the words around an address", () => {
    it("has the whole address in the bar's tooltip, over the page's title", () => {
        expect(addressTitle("http://web.s1.localhost", "")).toBe("http://web.s1.localhost");
        expect(addressTitle("http://web.s1.localhost", "Orders"))
            .toBe("http://web.s1.localhost\nOrders");
    });

    it("names the other address a service answers on", () => {
        expect(otherAddressTitle(["web.s39.localhost"])).toBe("Also answers at web.s39.localhost");
        expect(otherAddressTitle([])).toBeUndefined();
        expect(otherAddressTitle(undefined)).toBeUndefined();
    });
});

describe("the short name's control", () => {
    it("is off while the stack is up or spinning up, with the reason", () => {
        expect(shortNameOff("down")).toBeNull();
        expect(shortNameOff("failed")).toBeNull();
        expect(shortNameOff("up")).toBe(
            "The stack is up and its addresses carry the name: spin it down to change it.",
        );
        expect(shortNameOff("starting")).toMatch(/^The stack is spinning up /);
    });

    it("says where the name is, or that the addresses use the id", () => {
        const named = web("web.evals.atlas.localhost", "web.s39.localhost");
        expect(shortNameLine("evals", { services: [named], shown_address: "name" }))
            .toBe("In the addresses: web.evals.atlas.localhost");
        const by_id = web("web.s39.localhost", "web.evals.atlas.localhost");
        expect(shortNameLine("evals", { services: [by_id], shown_address: "id" }))
            .toBe("The addresses use the session's id; web.evals.atlas.localhost answers too.");
        expect(shortNameLine(undefined, { services: [by_id], shown_address: "id" }))
            .toBe("Given from the title at the first spin up.");
    });
});
