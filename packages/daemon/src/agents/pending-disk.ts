// Texts waiting for an agent's next prompt. The manager used to keep them in memory, so a
// daemon restart dropped a notice or a note for an agent that was not hosted.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function pending_path(session_path: string, name: string): string {
    return join(session_path, "agents", name, "pending.json");
}

export function read_pending(session_path: string, name: string): string[] {
    const path = pending_path(session_path, name);
    if (!existsSync(path)) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter((item) => typeof item === "string" && item.length > 0);
}

export function write_pending(session_path: string, name: string, texts: readonly string[]): void {
    const path = pending_path(session_path, name);
    if (texts.length === 0) {
        if (existsSync(path)) {
            rmSync(path);
        }
        return;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(texts)}\n`);
}
