import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        name: "plugin-aws",
        include: ["protocol/**/*.test.ts", "daemon/**/*.test.ts", "ui/**/*.test.ts"],
        environment: "node",
        // The daemon-side tests start a daemon and a stand-in `aws` per call: one apply is
        // some twenty processes. On a loaded machine each start takes a second or more, and
        // CI failed twice on these bounds (2026-12-07 and 2026-12-08) in tests that pass
        // alone. So a test gets a minute, and a wait for a state gets half a minute where
        // vitest's own default is one second.
        testTimeout: 60_000,
        expect: { poll: { timeout: 30_000 } },
        // As the daemon's tests: session ids come from the test home only, and a test
        // daemon never sees the operator's pi settings.
        env: { SPINNER_SESSION_IDS: "home", PI_CODING_AGENT_DIR: "/nonexistent/spinner-test-pi" },
    },
});
