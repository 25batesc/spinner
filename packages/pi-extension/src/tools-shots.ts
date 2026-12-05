// The `screenshot` tool: one call of `POST /sessions/:dir/shots`. The daemon takes the
// picture and saves it; this turns its answer into what the model gets: a text part that
// names the saved file (the chat draws a file card from the path), the address after
// redirects, the size, the title and what the page's console said, and the picture itself
// as an image part, so taking it and seeing it are one act. The text is enough without the
// picture: it says to open the file with `read` when the picture cannot be in the answer.
import {
    SHOT_INLINE_BYTES_MAX,
    SHOT_PAGE_MS,
    SHOT_RUNNING_MAX,
    SHOT_WAITING_MAX,
    type ShotResponse,
} from "@spinner/protocol";
import type { ToolResultContent } from "./pi-api.js";
import type { DaemonClient } from "./tools.js";

/**
 * The longest a call can take: the last of a full line waits for every round before its
 * own, each at most one page's time, and the first call of all starts the browser.
 */
export const SHOT_REQUEST_TIMEOUT_MS =
    (SHOT_WAITING_MAX / SHOT_RUNNING_MAX + 1) * SHOT_PAGE_MS + 30_000;

/** What the daemon client puts before the daemon's own sentence. */
const CLIENT_PREFIX = /^POST \S+ → \d+: /;

function size_text(bytes: number): string {
    return bytes < 1024 * 1024
        ? `${Math.max(1, Math.round(bytes / 1024))} KB`
        : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The text part: the file first, on a line of its own. */
export function shot_text(
    shot: ShotResponse,
    picture: "shown" | "no images" | "too large",
): string {
    const lines = [
        `Saved ${shot.file}`,
        `${shot.width}x${shot.height} CSS px at ${shot.scale}x, ${shot.theme}, ` +
            `${size_text(shot.bytes)}.`,
        `URL: ${shot.url}`,
        `Title: ${shot.title === "" ? "(none)" : shot.title}`,
    ];
    if (shot.console_errors.length === 0) {
        lines.push("Console: no errors and no failed requests since load.");
    } else {
        lines.push(
            `Console errors and failed requests since load (${shot.console_errors.length}):`,
            ...shot.console_errors.map((line) => `- ${line}`),
        );
    }
    lines.push(...shot.notes);
    if (picture === "shown") {
        lines.push("The picture follows. If you do not see it, open the file with `read`.");
    } else if (picture === "too large") {
        lines.push(
            "The picture is too large to put in this answer: open it with `read`, or take " +
                "it again clipped by `selector`.",
        );
    } else {
        lines.push(
            "Your model takes no images, so the picture is not in this answer: open it with " +
                "`read` under a model that does, or hand its path to an agent that sees.",
        );
    }
    return lines.join("\n");
}

/**
 * Takes the picture. `images` is false when pi's current model takes no images. A refusal
 * of the daemon is thrown as its sentence alone, which is all the agent needs to act.
 */
export async function run_shot_tool(
    args: Record<string, unknown>,
    client: DaemonClient,
    session: string,
    agent: string,
    images: boolean,
): Promise<ToolResultContent[]> {
    let shot: ShotResponse;
    try {
        shot = await client.send<ShotResponse>(
            "POST",
            `${session}/shots?author=${encodeURIComponent(agent)}`,
            args,
            SHOT_REQUEST_TIMEOUT_MS,
        );
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (CLIENT_PREFIX.test(reason)) {
            throw new Error(reason.replace(CLIENT_PREFIX, ""));
        }
        throw new Error(
            `The daemon did not answer the screenshot call (${reason}); take the picture ` +
                "again, and tell the operator if it fails again.",
        );
    }
    if (!images) {
        return [{ type: "text", text: shot_text(shot, "no images") }];
    }
    if (shot.bytes > SHOT_INLINE_BYTES_MAX) {
        return [{ type: "text", text: shot_text(shot, "too large") }];
    }
    return [
        { type: "text", text: shot_text(shot, "shown") },
        { type: "image", data: shot.png, mimeType: "image/png" },
    ];
}
