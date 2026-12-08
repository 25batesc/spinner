import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { RepoUpdateConflict, RepoUpdateResponse } from "@spinner/protocol";

import { startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(async () => {
    for (const server of servers.splice(0)) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

async function start(): Promise<string> {
    const server = startFixture(0);
    servers.push(server);
    if (!server.listening) {
        await new Promise<void>((resolve) => server.once("listening", resolve));
    }
    const port = (server.address() as AddressInfo).port;
    return `http://127.0.0.1:${port}`;
}

async function post(url: string, body: unknown = {}): Promise<Response> {
    return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

describe("fixture repo update", () => {
    it("seeds behind facts and handles clean, refusal, and conflict updates", async () => {
        const at = await start();
        const initial = await (await fetch(`${at}/sessions/s17-refund-flow`)).json() as {
            session: { summary: { session: { repos: Record<string, { sync?: unknown }> } } };
        };
        expect(initial.session.summary.session.repos["web"]?.sync).toMatchObject({
            base: "main", base_behind: 3, library_behind: 2,
        });
        expect(initial.session.summary.session.repos["api"]?.sync).toMatchObject({
            base: "develop", base_behind: 2, library_behind: 0,
        });

        // Refusal 409.
        await post(`${at}/fixture/repo-update`, {
            session: "s17-refund-flow",
            repo: "web",
            mode: "refuse",
            error: 'The agent worker of "Refund flow" is working; wait for its turn to end, '
                + "or stop it.",
        });
        const refused = await post(`${at}/sessions/s17-refund-flow/repos/web/update`);
        expect(refused.status).toBe(409);
        expect((await refused.json() as { error: string }).error).toMatch(/worker.*is working/);

        // Conflict 409.
        await post(`${at}/fixture/repo-update`, {
            session: "s17-refund-flow",
            repo: "web",
            mode: "conflict",
            conflicts: ["docs/architecture.md", "src/cart.ts"],
        });
        const conflicted = await post(`${at}/sessions/s17-refund-flow/repos/web/update`);
        expect(conflicted.status).toBe(409);
        const confBody = (await conflicted.json()) as RepoUpdateConflict;
        expect(confBody.conflicts).toEqual(["docs/architecture.md", "src/cart.ts"]);
        expect(confBody.conflicts_total).toBe(2);
        expect(confBody.base).toBe("main");

        // Clean update clears behind counts to 0.
        await post(`${at}/fixture/repo-update`, {
            session: "s17-refund-flow", repo: "web", mode: "clean",
        });
        const clean = await post(`${at}/sessions/s17-refund-flow/repos/web/update`);
        expect(clean.status).toBe(200);
        const body = (await clean.json()) as RepoUpdateResponse;
        expect(body.kind).toBe("merge");
        expect(body.commits).toBe(3);
        expect(body.library_changed).toBe(2);
        expect(body.session.summary.session.repos["web"]?.sync).toMatchObject({
            base_behind: 0, library_behind: 0,
        });
    });
});
