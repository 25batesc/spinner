// HTTP for the operator's shells. The socket upgrade is attached beside `/events`.
import type { Context } from "hono";
import type { Hono } from "hono";
import type { TerminalAnswer, TerminalHost } from "./host.js";

export function mount_terminal_routes(app: Hono, host: TerminalHost | undefined): void {
    app.get("/sessions/:dir/terminals", (c) => answer(c, host, (terminals) =>
        terminals.list(c.req.param("dir")),
    ));
    app.post("/sessions/:dir/terminals", async (c) => {
        const body = await read_body(c);
        if (body === null) {
            return c.json({ error: "The terminal body is not JSON." }, 400);
        }
        return answer(c, host, (terminals) => terminals.create(
            c.req.param("dir"),
            string_field(body, "where"),
            number_field(body, "cols"),
            number_field(body, "rows"),
        ));
    });
    app.delete("/sessions/:dir/terminals/:id", (c) => answer(c, host, (terminals) =>
        terminals.remove(c.req.param("dir"), c.req.param("id")),
    ));
}

async function answer(
    c: Context,
    host: TerminalHost | undefined,
    run: (host: TerminalHost) => Promise<TerminalAnswer>,
): Promise<Response> {
    if (host === undefined) {
        return c.json({ error: "The terminal is not available on this server." }, 503);
    }
    const result = await run(host);
    if (!result.ok) {
        return c.json({ error: result.error }, result.status as 400);
    }
    return c.json(result.body, result.status as 200);
}

async function read_body(c: Context): Promise<Record<string, unknown> | null> {
    const text = await c.req.text();
    if (text.trim() === "") {
        return {};
    }
    try {
        const value: unknown = JSON.parse(text);
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return null;
        }
        return value as Record<string, unknown>;
    } catch {
        return null;
    }
}

function string_field(body: Record<string, unknown>, key: string): string | undefined {
    const value = body[key];
    return typeof value === "string" ? value : undefined;
}

function number_field(body: Record<string, unknown>, key: string): number | undefined {
    const value = body[key];
    return typeof value === "number" ? value : undefined;
}
