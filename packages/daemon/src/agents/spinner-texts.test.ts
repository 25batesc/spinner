// Every message the daemon itself writes to an agent starts in a way the chat and the
// agent's brief both know (`SPINNER_TEXT_STARTS`). pi records such a message as the user's;
// with another start the chat shows it as the operator's words, as the wake messages were
// (2026-12-01). Each producer of such a message is listed here; a new one belongs here too.
import { SPINNER_TEXT_STARTS } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { SPEND_RESUME_NOTICE } from "../costs/spend.js";
import { autopilot_text } from "../pipeline/autopilot.js";
import { update_lead_notice } from "../pipeline/repo-update.js";
import { render_notice } from "../watch/mission-diff.js";
import { notes_notice } from "./delivery.js";
import { RESTART_PROMPT } from "./silence.js";
import { wake_prompt } from "./wakes.js";

function from_spinner(text: string): boolean {
    return SPINNER_TEXT_STARTS.some((start) => text.startsWith(start));
}

describe("the messages Spinner writes to an agent", () => {
    it("start with a prefix that names Spinner", () => {
        const texts = [
            wake_prompt("w1", "check the checks", "The file exists."),
            RESTART_PROMPT,
            SPEND_RESUME_NOTICE,
            notes_notice("bot"),
            autopilot_text(["web#1 has a failing check."]),
            update_lead_notice("main", "web", "merge", 3, 2),
            update_lead_notice("develop", "api", "rebase", 1, 0),
            render_notice(
                "bot", [{ section: "Open questions", added: 1, lines: ["- a"], more: 0 }], true,
            ),
        ];
        for (const text of texts) {
            expect(from_spinner(text), text).toBe(true);
        }
    });

    it("do not claim an operator's sentence", () => {
        expect(from_spinner("Wake me when the checks are green.")).toBe(false);
        expect(from_spinner("please fix what Spinner: said")).toBe(false);
    });

    it("say a wake's note once, with one full stop, and no empty output", () => {
        expect(wake_prompt("w2", "Read the checks.", "The command exited 0."))
            .toBe("Spinner: wake w2: Read the checks. The command exited 0.");
    });
});
