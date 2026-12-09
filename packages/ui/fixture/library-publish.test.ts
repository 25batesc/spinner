// Goal: the fixture serves preview, publish, and `/fixture/library-publish` mode switches
// for `atlas`, and refuses in-repo projects and invalid requests cleanly.
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type {
    LibraryPublishPreviewResponse,
    LibraryPublishResponse,
} from "@spinner/protocol";
import { startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];

async function start(): Promise<string> {
    const server = startFixture(0);
    servers.push(server);
    if (!server.listening) {
        await new Promise<void>((resolve) => server.once("listening", resolve));
    }
    const port = (server.address() as AddressInfo).port;
    return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
    for (const server of servers.splice(0)) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

async function post<T>(base: string, path: string, body: unknown, expected: number): Promise<T> {
    const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    expect(response.status, path).toBe(expected);
    return (await response.json()) as T;
}

describe("fixture library publish routes", () => {
    it("previews, publishes, and switches unchanged, blocker, mention, error modes", async () => {
        const base = await start();

        const preview = await post<LibraryPublishPreviewResponse>(
            base, "/projects/atlas/library/publish/preview", { repo: "web", path: "docs" }, 200,
        );
        expect(preview.unchanged).toBe(false);
        expect(preview.add).toEqual(["notes.md"]);
        expect(preview.update).toEqual(["decisions.md"]);
        expect(preview.remove).toEqual(["legacy.md"]);
        expect(preview.skipped_hidden).toEqual([".env"]);
        expect(preview.spinner_mentions).toEqual(["notes.md"]);

        const published = await post<LibraryPublishResponse>(
            base, "/projects/atlas/library/publish", { repo: "web", path: "docs" }, 200,
        );
        expect(published.unchanged).toBe(false);

        await post(base, "/fixture/library-publish", { project: "atlas", mode: "unchanged" }, 200);
        const unchanged = await post<LibraryPublishPreviewResponse>(
            base, "/projects/atlas/library/publish/preview", { repo: "web", path: "docs" }, 200,
        );
        expect(unchanged.unchanged).toBe(true);

        await post(base, "/fixture/library-publish", { project: "atlas", mode: "blocker" }, 200);
        const blocked = await post<LibraryPublishPreviewResponse>(
            base, "/projects/atlas/library/publish/preview", { repo: "web", path: "docs" }, 200,
        );
        expect(blocked.blockers.length).toBeGreaterThan(0);
        await post(base, "/projects/atlas/library/publish", { repo: "web", path: "docs" }, 409);

        await post(base, "/fixture/library-publish", { project: "atlas", mode: "error" }, 200);
        await post(base, "/projects/atlas/library/publish", { repo: "web", path: "docs" }, 409);

        // Non-private library refuses with 409; unknown repo or bad path refuses with 400.
        await post(
            base, "/projects/webshop/library/publish/preview", { repo: "web", path: "docs" }, 409,
        );
        await post(
            base, "/projects/atlas/library/publish/preview", { repo: "nope", path: "docs" }, 400,
        );
        await post(
            base, "/projects/atlas/library/publish/preview", { repo: "web", path: "../x" }, 400,
        );
    });
});
