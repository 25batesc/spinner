import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        name: "daemon",
        include: ["src/**/*.test.ts"],
        environment: "node",
        // Many tests here start a daemon or a pi process. On a machine that runs other work
        // the default 5 seconds failed tests that pass alone (the usage route, the model
        // list, 2026-12-03). A test that hangs still fails, a little later.
        testTimeout: 20_000,
        // Session ids come from the test home only; the machine may run other sessions.
        // The pi settings come from a directory that does not exist, so a test daemon never
        // sees the operator's pi-subagents.
        env: { SPINNER_SESSION_IDS: "home", PI_CODING_AGENT_DIR: "/nonexistent/spinner-test-pi" },
    },
});
