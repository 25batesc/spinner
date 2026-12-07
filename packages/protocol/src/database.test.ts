// Goal: a column whose name looks like a secret's is told from one that only holds the same
// letters. Method: call `is_secret_column` with the names of real schemas.
import { describe, expect, it } from "vitest";
import { is_secret_column } from "./database.js";

describe("is_secret_column", () => {
    it.each([
        "password", "password_hash", "PASSWORD", "passwd", "client_secret", "reset_token",
        "token", "api_key", "apiKey", "API_KEY", "salt", "hash", "private_key",
        "access-key", "refreshToken", "apikey",
    ])("hides %s", (name) => {
        expect(is_secret_column(name)).toBe(true);
    });

    it.each([
        "id", "name", "hashtags", "tokens_used", "input_tokens", "key", "primary_key",
        "salted", "secretary", "keyboard", "email",
    ])("shows %s", (name) => {
        expect(is_secret_column(name)).toBe(false);
    });
});
