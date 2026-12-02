// The capability in a site-file URL. A sandboxed page's subresources send no Origin and no
// Referer, and the browser marks them cross-site, which is also what an attacker's image
// sends. The token is the proof. It is HMAC-SHA256 of the session directory, cut to 128
// bits, under a key this daemon keeps in the home.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 32 random bytes. A shorter file is not a key and is replaced. */
export const SITE_KEY_BYTES = 32;

/** 128 bits of the HMAC, as hex. */
export const SITE_TOKEN_HEX = 32;

const RUN_DIR_MODE = 0o700;
const KEY_FILE_MODE = 0o600;

export function site_key_path(root: string): string {
    return join(root, "run", "site-key");
}

/** The key for this home. Created once, mode 0600, and reused on the next start. */
export function load_site_key(root: string): Buffer {
    const dir = join(root, "run");
    mkdirSync(dir, { recursive: true, mode: RUN_DIR_MODE });
    chmodSync(dir, RUN_DIR_MODE);
    const path = site_key_path(root);
    const current = read_key(path);
    if (current !== null) {
        return current;
    }
    const next = randomBytes(SITE_KEY_BYTES);
    // A crash between write and rename leaves a temp file, not a half-written key.
    const temp = join(dir, `.site-key.${randomBytes(4).toString("hex")}`);
    writeFileSync(temp, next, { mode: KEY_FILE_MODE });
    chmodSync(temp, KEY_FILE_MODE);
    renameSync(temp, path);
    chmodSync(path, KEY_FILE_MODE);
    return next;
}

function read_key(path: string): Buffer | null {
    try {
        const bytes = readFileSync(path);
        return bytes.length === SITE_KEY_BYTES ? bytes : null;
    } catch {
        return null;
    }
}

/** `HMAC-SHA256(key, dir)` cut to 128 bits, hex. */
export function site_token(key: Buffer, dir: string): string {
    return createHmac("sha256", key).update(dir).digest().subarray(0, 16).toString("hex");
}

/** Equal-length compare. A token that is not 32 hex characters is not this session's. */
export function site_token_matches(key: Buffer, dir: string, token: string): boolean {
    if (!/^[0-9a-f]{32}$/.test(token)) {
        return false;
    }
    const expected = Buffer.from(site_token(key, dir), "hex");
    const given = Buffer.from(token, "hex");
    return timingSafeEqual(expected, given);
}
