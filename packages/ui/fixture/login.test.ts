// Starts the real fixture server and drives the account routes and a preview's sign-in with
// fetch, so the test fails if the fixture stops answering them as the daemon does and as
// the Accounts section and the previews pane read them.
import type { AddressInfo } from "node:net";

import type {
    PreviewLoginResponse,
    ProjectAccountsResponse,
    ProjectCheckResponse,
    SessionResponse,
    SpinnerEvent,
} from "@spinner/protocol";
import { EVENTS_PATH } from "@spinner/protocol";
import { afterEach, expect, it } from "vitest";
import { WebSocket } from "ws";

import { startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        server.closeAllConnections();
    }
});

async function start(): Promise<string> {
    const server = startFixture(0);
    servers.push(server);
    const port = await new Promise<number>((resolve) => {
        server.on("listening", () => resolve((server.address() as AddressInfo).port));
    });
    return `http://127.0.0.1:${port}`;
}

function send(method: string, url: string, body: object = {}): Promise<Response> {
    return fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    });
}

async function accounts(base: string, project: string): Promise<ProjectAccountsResponse> {
    return (await (await send("GET", `${base}/projects/${project}/accounts`)).json()) as
        ProjectAccountsResponse;
}

async function webOf(base: string, dir: string) {
    const body = (await (await send("GET", `${base}/sessions/${dir}`)).json()) as SessionResponse;
    return body.session.stack.services.find((service) => service.name === "web");
}

it("answers a project's accounts, entered and not, and never a value", async () => {
    const base = await start();
    expect((await accounts(base, "webshop")).accounts).toEqual([{
        name: "dev", label: "Your acme dev account", fields: ["email", "password"],
        services: ["web"], entered: true,
    }]);
    expect((await accounts(base, "arcade")).accounts[0]?.entered).toBe(false);
    expect((await accounts(base, "sample-stack")).accounts).toEqual([]);
    const refused = await send("PUT", `${base}/projects/arcade/accounts/dev`, {
        values: { email: "dev@acme.example" },
    });
    expect(refused.status).toBe(400);
    const saved = await send("PUT", `${base}/projects/arcade/accounts/dev`, {
        values: { email: "dev@acme.example", password: "hunter2" },
    });
    const text = await saved.text();
    expect(text).toContain('"entered":true');
    expect(text).not.toContain("hunter2");
    const removed = await send("DELETE", `${base}/projects/arcade/accounts/dev`);
    expect(((await removed.json()) as ProjectAccountsResponse).accounts[0]?.entered).toBe(false);
});

it("says the account line in the check and on a session's service", async () => {
    const base = await start();
    const check = async (project: string) =>
        ((await (await send("GET", `${base}/projects/${project}/check`)).json()) as
            ProjectCheckResponse).lines.find((line) => line.id === "account.dev");
    expect(await check("webshop")).toMatchObject({ state: "ok" });
    expect(await check("arcade")).toMatchObject({
        state: "missing", help: "Enter it under Accounts on the project's page.",
    });
    const sessions = (await (await send("GET", `${base}/sessions`)).json()) as {
        sessions: { summary: { dir: string; session: { project?: string } } }[];
    };
    const shop = sessions.sessions.find((view) => view.summary.session.project === "webshop");
    const dir = shop?.summary.dir ?? "";
    expect((await webOf(base, dir))?.login).toEqual({
        account: "dev", label: "Your acme dev account", entered: true,
    });
    await send("DELETE", `${base}/projects/webshop/accounts/dev`);
    expect((await webOf(base, dir))?.login?.entered).toBe(false);
    const login = await send("POST", `${base}/sessions/${dir}/services/web/login`);
    expect(login.status).toBe(409);
});

it("answers a sign-in address once and publishes each of the three ends", async () => {
    const base = await start();
    const sessions = (await (await send("GET", `${base}/sessions`)).json()) as {
        sessions: { summary: { dir: string; session: { project?: string } };
            stack: { state: string } }[];
    };
    const up = sessions.sessions.find(
        (view) => view.summary.session.project === "webshop" && view.stack.state === "up",
    );
    const dir = up?.summary.dir ?? "";
    const events: SpinnerEvent[] = [];
    const socket = new WebSocket(`${base.replace("http", "ws")}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.once("open", resolve));
    socket.on("message", (data) => events.push(JSON.parse(String(data)) as SpinnerEvent));
    const ends = [
        { result: "signed-in" }, { result: "already" }, { result: "by-hand", reason: "stayed" },
    ];
    for (const end of ends) {
        expect((await send("POST", `${base}/fixture/login-result`, end)).status).toBe(200);
        const asked = await send("POST", `${base}/sessions/${dir}/services/web/login`, {
            next: "/orders",
        });
        const { url } = (await asked.json()) as PreviewLoginResponse;
        expect(url).toMatch(/\/__spinner\/login\/[0-9a-f]{64}\?next=%2Forders$/);
        const path = new URL(url).pathname;
        const page = await fetch(`${base}${path}`);
        expect(await page.text()).toContain("Signing in to web…");
        expect((await fetch(`${base}${path}`)).status).toBe(403);
        await expect.poll(() => events.filter((event) => event.type === "preview.login").at(-1))
            .toMatchObject({ session: dir, service: "web", ...end });
    }
    socket.close();
});
