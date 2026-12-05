// The fixture's Skills routes over HTTP, so the page's states stay reachable without a
// daemon: the scenarios, a switch, a remove, a source's refresh job, the review and the add.
import type { AddressInfo } from "node:net";

import type {
    JobResponse, SkillRemoveResponse, SkillReviewResponse, SkillsChangedResponse,
    SkillSourcesResponse, SkillsResponse, SourceSkillsResponse,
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
        ["csv-clean", "installed"], ["invoice-reader", "new"], ["pdf-tools", "different"],
        ["shell-lint", "new"],
    ]);
    const review = await call<SkillReviewResponse>(
        base, "GET", `/skills/sources/${first}/review?path=skills%2Fshell-lint`,
    );
    expect(review.content.files.filter((file) => file.kind === "script")).toHaveLength(2);
    const added = await call<SkillsChangedResponse>(
        base, "POST", `/skills/sources/${first}/add`,
        { path: "skills/shell-lint", commit: review.commit, read: true },
    );
    expect(added.skills.skills.at(-1)).toMatchObject({ name: "shell-lint", group: "user" });
});
