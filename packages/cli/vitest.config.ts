import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        name: "cli",
        include: ["src/**/*.test.ts"],
        environment: "node",
        // Several tests here start a daemon or run a script. On a machine that runs other
        // work the default 5 seconds failed a test that passes alone (`stack-proof.sh`,
        // 2026-12-04, at a load average near 40). The daemon's suite has the same bound.
        testTimeout: 20_000,
        // Session ids come from the test home only; the machine may run other sessions.
        env: { SPINNER_SESSION_IDS: "home" },
    },
});
