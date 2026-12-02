// In dev, the browser talks to this server, and this server proxies to the daemon. The
// daemon then sees Host `127.0.0.1:<daemon port>` (`changeOrigin`) and, only when the
// incoming Origin is this Vite page, Origin rewritten to the daemon's own page. A foreign
// Origin is left as it is, so the daemon refuses it. That is safe: the proxy is a local
// process the developer started, and it does not launder a page it did not serve.
// `SPINNER_UI_ORIGINS` is not required for this setup. The UI fixture is a separate fake
// server; the same rewrite is harmless there because the fixture does not gate Origin.
import type { ClientRequest, IncomingMessage } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

import { DAEMON_HOST, EVENTS_PATH } from "@spinner/protocol";

import { fixturePort } from "./fixture/port.ts";

// With `SPINNER_PORT` unset the dev server talks to the fixture's port (`17777`), never to the
// operator's daemon on its default port. `SPINNER_PORT` points it at a daemon or a fixture
// elsewhere, so a second daemon can run beside the operator's.
const DAEMON_URL = `http://${DAEMON_HOST}:${fixturePort(process.env)}`;
const VITE_PORT = 5173;

function vite_page(origin: string): boolean {
    return origin === `http://localhost:${VITE_PORT}`
        || origin === `http://127.0.0.1:${VITE_PORT}`;
}

function rewrite_vite_origin(proxyReq: ClientRequest, req: IncomingMessage): void {
    const raw = req.headers.origin;
    const origin = Array.isArray(raw) ? raw[0] : raw;
    if (origin !== undefined && vite_page(origin)) {
        proxyReq.setHeader("origin", new URL(DAEMON_URL).origin);
    }
}

function daemon_proxy(ws: boolean): ProxyOptions {
    return {
        target: DAEMON_URL,
        changeOrigin: true,
        ws,
        configure(proxy) {
            proxy.on("proxyReq", rewrite_vite_origin);
            proxy.on("proxyReqWs", rewrite_vite_origin);
        },
    };
}

export default defineConfig({
    plugins: [react()],
    server: {
        port: VITE_PORT,
        proxy: {
            ...Object.fromEntries(
                [
                    "/projects", "/jobs", "/models", "/health", "/usage", "/costs", "/settings",
                    "/themes", "/archive", "/integrations", "/terminals",
                ].map((path) => [path, daemon_proxy(false)]),
            ),
            // The agent tty route upgrades to a WebSocket under `/sessions`.
            "/sessions": daemon_proxy(true),
            // The operator agent's routes and its tty socket, `/operator/tty`.
            "/operator": daemon_proxy(true),
            [EVENTS_PATH]: daemon_proxy(true),
        },
    },
});
