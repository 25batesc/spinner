// The fixture's Skills routes over HTTP, so the page's states stay reachable without a
// daemon: the scenarios, a switch, a remove, a source's refresh job, the review and the add.
import type { AddressInfo } from "node:net";

import type {
    JobResponse, SkillAddResponse, SkillFileTextResponse, SkillRemoveResponse,
    SkillReviewResponse, SkillsChangedResponse, SkillSourcesResponse, SkillsResponse,
    SourceSkillsResponse,
} from "@spinner/protocol";
import { afterEach, expect, it } from "vitest";

import { startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        server.closeAllConnections();
    }
});

async function start(): Promise<string> {
    const server = startFixture(0, [], null);
    servers.push(server);
    const port = await new Promise<number>((resolve) => {
        server.on("listening", () => resolve((server.address() as AddressInfo).port));
    });
    return `http://127.0.0.1:${port}`;
}

async function call<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}${path}`, {
        method,
        ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return (await response.json()) as T;
}

it("switches the scenario: a full machine, a first run, a broken settings file", async () => {
    const base = await start();
    const full = await call<SkillsResponse>(base, "GET", "/skills");
    expect(full.groups.map((group) => group.kind)).toEqual(
        ["listed", "listed", "user", "agents", "package"],
    );
    expect(new Set(full.skills.map((skill) => skill.state))).toEqual(
        new Set(["on", "off", "shadowed", "not_loaded"]),
    );
    await call(base, "POST", "/fixture/skills", { scenario: "empty" });
    const empty = await call<SkillsResponse>(base, "GET", "/skills");
    expect(empty.skills).toEqual([]);
    await call(base, "POST", "/fixture/skills", { scenario: "broken" });
    expect((await call<SkillsResponse>(base, "GET", "/skills")).settings_error)
        .toContain("not valid JSON");
});

it("switches and removes a skill, and refuses the remove of a package's skill", async () => {
    const base = await start();
    const off = await call<SkillsChangedResponse>(
        base, "POST", "/skills/installed/user-pdf-tools/switch", { on: false },
    );
    expect(off.skills.skills.find((skill) => skill.name === "pdf-tools")?.state).toBe("off");
    const removed = await call<SkillRemoveResponse>(
        base, "POST", "/skills/installed/user-csv-clean/remove", {},
    );
    expect(removed.moved_to).toContain("removed-skills/csv-clean-");
    expect(removed.skills.skills.map((skill) => skill.name)).not.toContain("csv-clean");
    const refused = await call<{ error: string }>(
        base, "POST", "/skills/installed/package-0-atlas-map/remove", {},
    );
    expect(refused.error).toContain("Switch it off");
});

it("reads a source with a job, reviews a skill and adds it", async () => {
    const base = await start();
    const { sources } = await call<SkillSourcesResponse>(base, "GET", "/skills/sources");
    expect(sources.map((source) => source.label)).toEqual(
        ["anthropics/skills", "badlogic/pi-skills", "acme/webshop-skills"],
    );
    const first = sources[0]?.id ?? "";
    const accepted = await call<JobResponse>(base, "POST", `/skills/sources/${first}/refresh`, {});
    expect(accepted.job.action).toBe("skills");
    await new Promise((done) => setTimeout(done, 500));
    const listing = await call<SourceSkillsResponse>(
        base, "GET", `/skills/sources/${first}/skills`,
    );
    expect(listing.skills.map((skill) => [skill.name, skill.status])).toEqual([
        ["atlas-map", "different"], ["changelog", "different"], ["csv-clean", "installed"],
        ["invoice-reader", "new"], ["pdf-tools", "different"], ["shell-lint", "new"],
        ["sql-review", "different"],
    ]);
    const review = await call<SkillReviewResponse>(
        base, "GET", `/skills/sources/${first}/review?path=skills%2Fshell-lint`,
    );
    expect(review.content.files.filter((file) => file.kind === "script")).toHaveLength(2);
    const added = await call<SkillAddResponse>(
        base, "POST", `/skills/sources/${first}/add`,
        { path: "skills/shell-lint", commit: review.commit, read: true },
    );
    expect(added.skills.skills.at(-1)).toMatchObject({ name: "shell-lint", group: "user" });
    expect(added.replaced).toEqual([]);
});

it("shows a file's text: a script, a file that is too long and one that is not text", async () => {
    const base = await start();
    const file = (path: string): Promise<SkillFileTextResponse> => call(
        base, "GET", `/skills/installed/user-pdf-tools/file?path=${encodeURIComponent(path)}`,
    );
    expect((await file("scripts/extract.sh")).text).toContain("#!/bin/sh");
    expect(await file("assets/sample.pdf")).toMatchObject({ text: null, truncated: false });
    expect((await file("assets/sample.pdf")).note).toContain("is not text: 47.1 KB, a PDF");
    expect(await file("references/all-formats.md")).toMatchObject({ truncated: true });
    const source = await call<SkillFileTextResponse>(
        base, "GET",
        "/skills/sources/cccccccccccc/file?skill=skills%2Fpdf-tools&path=scripts%2Ftables.py",
    );
    expect(source.text).toContain("#!/usr/bin/env python3");
});

it("has each conflict, an override, a rename to add and an update", async () => {
    const base = await start();
    const source = "cccccccccccc";
    const review = (name: string): Promise<SkillReviewResponse> =>
        call(base, "GET", `/skills/sources/${source}/review?path=skills%2F${name}`);
    const add = (name: string, more: Record<string, unknown>): Promise<SkillAddResponse> => call(
        base, "POST", `/skills/sources/${source}/add`,
        { path: `skills/${name}`, commit: "x", read: true, ...more },
    );
    const effects = async (name: string): Promise<string[]> =>
        (await review(name)).conflicts.map((conflict) => conflict.effect);
    expect(await effects("invoice-reader")).toEqual([]);
    expect(await effects("changelog")).toEqual(["replace"]);
    expect(await effects("sql-review")).toEqual(["shadowed"]);
    expect(await effects("atlas-map")).toEqual(["shadows"]);
    const refused = await add("changelog", {}) as unknown as { error: string };
    expect(refused.error).toContain("It conflicts. A skill named changelog is in your skills");

    // The installed pdf-tools came from this source at an older commit: its row says so.
    const list = await call<SkillsResponse>(base, "GET", "/skills");
    const old = list.skills.find((skill) => skill.name === "pdf-tools");
    expect(old?.update).toMatchObject({ source, label: "acme/webshop-skills" });
    const shown = await review("pdf-tools");
    expect(shown.copies[0]?.diff.changed).toEqual(["SKILL.md", "scripts/extract.sh"]);
    const updated = await add("pdf-tools", { replace: [old?.id ?? ""] });
    expect(updated.replaced)
        .toEqual(["/home/fixture/.spinner/removed-skills/pdf-tools-20261204T101500Z"]);
    expect(updated.skills.skills.find((skill) => skill.name === "pdf-tools")?.update).toBeNull();

    const renamed = await add("changelog", { name: "changelog-2" });
    const names = renamed.skills.skills.filter((skill) => skill.name.startsWith("changelog"))
        .map((skill) => [skill.name, skill.origin?.name ?? null]);
    expect(names).toEqual([["changelog", null], ["changelog-2", "changelog"]]);
    const taken = await add("changelog", { name: "csv-clean" }) as unknown as { error: string };
    expect(taken.error).toContain("The name csv-clean is taken.");
    const bad = await add("changelog", { name: "Bad_Name" }) as unknown as { error: string };
    expect(bad.error).toContain("lowercase letters");
});
