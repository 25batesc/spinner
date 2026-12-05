// A plugin's store (docs/PLUGINS.md, "The data rule"): one JSON document per plugin, at
// `<home>/plugins/<id>/state.json`. It holds what must outlive a session, which a block of
// `session.yaml` cannot: the session is archived and the plugin still has work for it. The
// host binds a store to a plugin's id; a daemon without the plugin never opens the
// directory, so the file waits there untouched.
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { PLUGIN_STORE_BYTES_MAX, type PluginBlock, type PluginStore } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";

/** The directories under `<home>/plugins` are the operator's alone, as the home's `run` is. */
const STORE_DIR_MODE = 0o700;
const STORE_FILE_MODE = 0o600;
const STORE_FILE = "state.json";

/** `<home>/plugins/<id>`. */
export function plugin_store_dir(home: SpinnerHome, id: string): string {
    return join(home.root, "plugins", id);
}

function is_block(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The document of the file, or the sentence that says why it cannot be one. */
function parse_document(path: string): PluginBlock | string {
    const bytes = statSync(path).size;
    if (bytes > PLUGIN_STORE_BYTES_MAX) {
        return `it holds ${bytes} bytes, over ${PLUGIN_STORE_BYTES_MAX}`;
    }
    try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
        return is_block(parsed) ? parsed : "it is not a JSON mapping";
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/**
 * The store of plugin `id`. A file that cannot be the document is moved aside, never
 * deleted, and the read answers the empty document: the plugin goes on, a person can look
 * at the file, and the log says so once because the file is gone from its place.
 */
export function plugin_store(
    home: SpinnerHome,
    id: string,
    log: (line: string) => void,
): PluginStore {
    const dir = plugin_store_dir(home, id);
    const path = join(dir, STORE_FILE);
    const made_dir = (): string => {
        mkdirSync(dir, { recursive: true, mode: STORE_DIR_MODE });
        chmodSync(dir, STORE_DIR_MODE);
        return dir;
    };
    return {
        dir: made_dir,
        read: () => {
            if (!existsSync(path)) {
                return {};
            }
            const document = parse_document(path);
            if (typeof document !== "string") {
                return document;
            }
            const aside = join(dir, `state.bad-${Date.now()}.json`);
            renameSync(path, aside);
            log(`plugin ${id}: its store did not load (${document}); the file is kept as ` +
                `${aside} and the plugin starts from an empty one`);
            return {};
        },
        write: (document) => {
            const text = `${JSON.stringify(document, null, 4)}\n`;
            const bytes = Buffer.byteLength(text);
            if (bytes > PLUGIN_STORE_BYTES_MAX) {
                throw new Error(
                    `its store would hold ${bytes} bytes, over ${PLUGIN_STORE_BYTES_MAX}`,
                );
            }
            made_dir();
            // A crash between write and rename leaves a temp file, not half a document.
            const temp = join(dir, `.${STORE_FILE}.${randomBytes(4).toString("hex")}`);
            writeFileSync(temp, text, { mode: STORE_FILE_MODE });
            renameSync(temp, path);
        },
    };
}
