// The routes of the approvals (docs/DAEMON_API.md, "Approvals"). `GET /approvals` lists
// them; the two `POST` routes take the operator's one answer. They are behind the daemon's
// gate like every route. The gate is not a login: a process of the same user can call them
// (SECURITY.md), so an approval stops a mistake and is no proof that a person answered.
import type { Context, Hono } from "hono";
import type {
    ApprovalResponse, ApprovalsResponse, ErrorResponse,
} from "@spinner/protocol";
import { ApprovalRefusal, type ApprovalStore } from "./store.js";

function error_body(error: string): ErrorResponse {
    return { error };
}

/** The phrase of a JSON body; undefined without one. */
async function phrase_of(c: Context): Promise<string | undefined> {
    try {
        const body: unknown = JSON.parse(await c.req.text());
        if (typeof body === "object" && body !== null && "phrase" in body &&
            typeof body.phrase === "string") {
            return body.phrase;
        }
    } catch {
        // No body, or one that is not JSON: no phrase was typed.
    }
    return undefined;
}

export function mount_approval_routes(app: Hono, approvals: ApprovalStore): void {
    app.get("/approvals", (c) => {
        const body: ApprovalsResponse = { approvals: approvals.list() };
        return c.json(body);
    });
    for (const [verb, answer] of [["approve", "approved"], ["refuse", "refused"]] as const) {
        app.post(`/approvals/:id/${verb}`, async (c) => {
            try {
                const phrase = await phrase_of(c);
                const body: ApprovalResponse = {
                    approval: approvals.answer(c.req.param("id"), answer, phrase),
                };
                return c.json(body);
            } catch (error) {
                const status = error instanceof ApprovalRefusal ? error.status : 500;
                const message = error instanceof Error ? error.message : String(error);
                return c.json(error_body(message), status);
            }
        });
    }
}
