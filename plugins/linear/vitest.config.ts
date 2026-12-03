import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        name: "plugin-linear",
        include: ["protocol/**/*.test.ts", "daemon/**/*.test.ts", "ui/**/*.test.ts"],
        environment: "node",
        // The daemon-side tests start a daemon. The default 5 seconds failed them on a loaded
        // machine while they passed alone (2026-12-03), so they get the daemon suite's bound.
        testTimeout: 20_000,
        // As the daemon's tests: session ids come from the test home only, and a test
        // daemon never sees the operator's pi settings.
        env: { SPINNER_SESSION_IDS: "home", PI_CODING_AGENT_DIR: "/nonexistent/spinner-test-pi" },
    },
});
