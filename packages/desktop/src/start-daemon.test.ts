// Goal: the start command runs the checkout's CLI with Node from PATH, falls back to
// Electron-as-Node, and refuses a checkout without a built CLI. Method: a scratch checkout
// with an empty `packages/cli/dist/main.js` and a scratch PATH with or without `node`.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
    NodeMissingError,
    daemon_failure_message,
    daemon_path,
    find_node_on_path,
    repo_root,
    start_command,
} from "./start-daemon.js";

function scratch_checkout(): string {
    const root = mkdtempSync(join(tmpdir(), "spinner-desktop-"));
    mkdirSync(join(root, "packages", "cli", "dist"), { recursive: true });
    writeFileSync(join(root, "packages", "cli", "dist", "main.js"), "");
    return root;
}

function scratch_bin(with_node: boolean): string {
    const bin = mkdtempSync(join(tmpdir(), "spinner-desktop-bin-"));
    if (with_node) {
        const node = join(bin, "node");
        writeFileSync(node, "#!/bin/sh\n");
        chmodSync(node, 0o755);
    }
    return bin;
}

describe("start_command", () => {
    it("uses node from PATH when there is one", () => {
        const root = scratch_checkout();
        const bin = scratch_bin(true);
        const command = start_command(root, { PATH: bin }, "/Electron");
        expect(command.command).toBe(join(bin, "node"));
        expect(command.args).toEqual([join(root, "packages/cli/dist/main.js"), "daemon", "start"]);
        expect(command.cwd).toBe(root);
        expect(command.env["ELECTRON_RUN_AS_NODE"]).toBeUndefined();
        expect(command.env["PATH"]).toContain(join(bin, ""));
        expect(command.env["PATH"]).toContain("/opt/homebrew/bin");
        expect(command.env["PATH"]).toContain("/.local/bin");
        // The tray's "Restart daemon" asks the same CLI to restart.
        const restart = start_command(root, { PATH: bin }, "/Electron", "restart");
        expect(restart.args.slice(1)).toEqual(["daemon", "restart"]);
    });

    it("falls back to Electron as Node", () => {
        const root = scratch_checkout();
        const bin = scratch_bin(false);
        const command = start_command(root, { PATH: bin }, "/Electron");
        expect(command.command).toBe("/Electron");
        expect(command.env["ELECTRON_RUN_AS_NODE"]).toBe("1");
    });

    it("refuses a checkout without a built CLI", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-desktop-empty-"));
        expect(() => start_command(root, { PATH: "" }, "/Electron")).toThrow(/pnpm -r build/);
    });
});

describe("daemon_failure_message", () => {
    const sentence =
        "This Spinner build (d4e3a50, 0.35.0) is older than the one that last used " +
        "/Users/x/.spinner (dc64d34, 0.35.0); start the newer Spinner, or set " +
        "SPINNER_ALLOW_OLDER_BUILD=1 to run this one anyway.";

    it("shows the refusal sentence instead of the CLI wrapper", () => {
        const error = new Error(`spinner daemon exited 78:\n${sentence}`);
        expect(daemon_failure_message(error)).toBe(sentence);
        const side = sentence.replace("is older than", "is not a later version of");
        expect(daemon_failure_message(new Error(`spinner daemon exited 78:\n${side}`))).toBe(side);
    });

    it("leaves any other failure as the command reported it", () => {
        const error = new Error("spinner daemon exited 1:\nspinnerd: config.yaml: bad");
        expect(daemon_failure_message(error)).toBe(error.message);
    });
});

describe("find_node_on_path", () => {
    it("is null for an empty or absent PATH", () => {
        expect(find_node_on_path({})).toBeNull();
        expect(find_node_on_path({ PATH: "" })).toBeNull();
    });
});

describe("recorded node", () => {
    it("uses the packaged Node and refuses when that binary is gone", () => {
        const root = scratch_checkout();
        const node_file = join(root, "node.json");
        const node = join(root, "node");
        writeFileSync(node, "#!/bin/sh\n");
        chmodSync(node, 0o755);
        writeFileSync(node_file, JSON.stringify({ node }));
        const command = start_command(
            root,
            { PATH: "", HOME: "/Users/me" },
            "/Electron",
            "start",
            node_file,
        );
        expect(command.command).toBe(node);
        expect(command.env["ELECTRON_RUN_AS_NODE"]).toBeUndefined();
        expect(command.env["PATH"]).toContain("/Users/me/.local/bin");
        writeFileSync(node_file, JSON.stringify({ node: "/missing/node" }));
        expect(() => start_command(root, { PATH: "" }, "/Electron", "start", node_file)).toThrow(
            NodeMissingError,
        );
        expect(() => start_command(root, { PATH: "" }, "/Electron", "start", node_file)).toThrow(
            /install-app/,
        );
    });
});

describe("daemon_path", () => {
    it("puts Node and the usual bins before an empty Finder PATH", () => {
        const path = daemon_path("/Users/me/.fnm/node/bin", "/Users/me", undefined);
        expect(path.startsWith("/Users/me/.fnm/node/bin:")).toBe(true);
        expect(path).toContain("/Users/me/.local/bin");
        expect(path).toContain("/usr/bin");
    });
});

describe("repo_root", () => {
    it("takes SPINNER_REPO first, then the package's grandparent", () => {
        expect(repo_root({ SPINNER_REPO: "/tmp/x" })).toBe("/tmp/x");
        // The grandparent of packages/desktop is the checkout, whatever its directory is named.
        expect(repo_root({})).toBe(resolve(import.meta.dirname, "..", "..", ".."));
    });
});
