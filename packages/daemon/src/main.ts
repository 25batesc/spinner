#!/usr/bin/env node
// Binary entry point: `spinnerd`. Reads `<home>/config.yaml` once (`config.ts`), then the
// environment on top: SPINNER_HOME, SPINNER_PI, SPINNER_PORT, SPINNER_DEFAULT_MODEL,
// SPINNER_SLACK_CHANNEL, SPINNER_UI_DIR, SPINNER_POLL_SECONDS, SPINNER_NOTIFY,
// SPINNER_GITHUB_FIXTURE, SPINNER_BROWSER (the browser that takes the agents' pictures,
// read when the first one is taken), SPINNER_BROWSER_IDLE_SECONDS (how long that browser
// stays without a picture; 60), SPINNER_TEST_STEP_MINUTE_MS (a proof's shorter minute
// for the step watch, `agents/step-watch.ts`; not a setting) and SPINNER_TEST_RETRY_MINUTE_MS
// (the same for the model retry, `agents/model-retry.ts`). Writes `<home>/daemon.pid`
// once it listens, so `spinner daemon status|stop` find it, and refuses to start while
// another daemon holds that file. Stops on SIGINT or SIGTERM.
import { AssertionError } from "node:assert";
import { appendFileSync, fstatSync, mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
    build_checkout,
    build_identity,
    daemon_log_file,
    describe_build,
    load_config,
    pid_alive,
    read_daemon_pid,
    remove_daemon_pid,
    write_daemon_pid,
    type LoadedConfig,
} from "./config.js";
import { check_home_build, refusal_exit_code, stamp_of } from "./home-build.js";
import { resolve_home } from "./home.js";
import { retry_minute_of } from "./agents/model-retry.js";
import { step_minute_of } from "./agents/step-watch.js";
import { github_fixture } from "./pipeline/github-fixture.js";
import { silent_notifier } from "./pipeline/notify.js";
import { base_fetch_ms_of } from "./pipeline/sync.js";
import { default_plugins_dir, discover_plugins } from "./plugins/discover.js";
import { start_daemon, type DaemonOptions } from "./server.js";
import { BROWSER_IDLE_ENV } from "./shots/browser.js";

const home = resolve_home(process.env);
mkdirSync(home.root, { recursive: true });

let loaded: LoadedConfig;
try {
    loaded = load_config(home, process.env);
} catch (error) {
    console.error(`spinnerd: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
}
const config = loaded.config;

// The settings go into the process environment where the environment was unset, so every
// module that already reads `SPINNER_PI` or `SPINNER_SLACK_CHANNEL` sees the file's value
// without a second code path. The environment wins because `load_config` applied it last.
if (config.pi_bin !== undefined) {
    process.env["SPINNER_PI"] = config.pi_bin;
}
if (config.slack.channel !== undefined) {
    process.env["SPINNER_SLACK_CHANNEL"] = config.slack.channel;
}

const previous = read_daemon_pid(home);
if (previous !== null && previous !== process.pid && pid_alive(previous)) {
    console.error(`spinnerd: another spinnerd (pid ${previous}) runs on ${home.root}`);
    process.exit(3);
}

// Before any session is adopted or any other home file is written. A refusal leaves the
// home as it was, apart from one log line, so an older schema cannot drop fields.
const build = build_identity();
const guard = check_home_build(
    home,
    stamp_of(build),
    build_checkout(),
    process.env["SPINNER_ALLOW_OLDER_BUILD"] === "1",
    new Date().toISOString(),
);
if (guard.action === "refuse" && guard.sentence !== null) {
    refuse_home(guard.sentence);
}
if (guard.log !== null) {
    console.error(guard.log);
}

const options: DaemonOptions = { home, build };
if (config.port !== undefined) {
    options.port = config.port;
}
if (config.default_model !== undefined) {
    options.default_model = config.default_model;
}
const poll_seconds = integer_env("SPINNER_POLL_SECONDS");
if (poll_seconds !== undefined) {
    options.poll_seconds = poll_seconds;
}
const ui_dir = process.env["SPINNER_UI_DIR"];
if (ui_dir !== undefined && ui_dir !== "") {
    options.ui_dir = resolve(ui_dir);
}
const browser_idle_seconds = integer_env(BROWSER_IDLE_ENV);
if (browser_idle_seconds !== undefined && browser_idle_seconds > 0) {
    options.browser_idle_ms = browser_idle_seconds * 1000;
}
if (process.env["SPINNER_NOTIFY"] === "off") {
    options.notify = silent_notifier;
}
const step_minute_ms = step_minute_of(process.env);
if (step_minute_ms !== undefined) {
    options.step_minute_ms = step_minute_ms;
}
const retry_minute_ms = retry_minute_of(process.env);
if (retry_minute_ms !== undefined) {
    options.retry_minute_ms = retry_minute_ms;
}
const base_fetch_ms = base_fetch_ms_of(process.env);
if (base_fetch_ms !== undefined) {
    options.base_fetch_ms = base_fetch_ms;
}
// The plugins of this checkout (docs/PLUGINS.md). One that fails to load is listed as
// failed and the daemon runs on; a checkout without `plugins/` has none.
options.plugins = await discover_plugins(default_plugins_dir());
const github_fixture_dir = process.env["SPINNER_GITHUB_FIXTURE"]; // engine: fake gh for UI/ext runs
if (github_fixture_dir !== undefined && github_fixture_dir !== "") {
    const fixture = github_fixture(resolve(github_fixture_dir));
    options.gh = fixture.gh;
    options.writer = fixture.writer;
}

console.error(`spinnerd: build ${describe_build(build)}`);
console.error(`spinnerd: config ${loaded.path}${loaded.found ? "" : " (absent, defaults)"}`);
const daemon = await start_daemon(options);
write_daemon_pid(home, process.pid);

const stop = (signal: string): void => {
    console.error(`spinnerd: ${signal}, shutting down`);
    daemon.close().then(
        () => {
            remove_daemon_pid(home, process.pid);
            process.exit(0);
        },
        (error) => {
            console.error("spinnerd: shutdown failed:", error);
            remove_daemon_pid(home, process.pid);
            process.exit(1);
        },
    );
};
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));

// The daemon hosts every agent's pi, so a rejected background probe (a `docker ps` killed
// at a shutdown ended the daemon on 2026-11-10) is logged and survived. A failed assertion
// is a programmer error: the only correct response to that is to stop.
process.on("unhandledRejection", (reason) => {
    console.error("spinnerd: unhandled rejection:", reason);
    if (reason instanceof AssertionError) {
        process.exit(70);
    }
});

function refuse_home(sentence: string): never {
    const log_file = daemon_log_file(home);
    console.error(sentence);
    // The CLI already points stderr at the log. A second append would write the sentence twice.
    if (!stderr_is(log_file)) {
        try {
            appendFileSync(log_file, `${sentence}\n`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`spinnerd: could not write the refusal to the log (${message})`);
        }
    }
    process.exit(refusal_exit_code(process.env));
}

function stderr_is(path: string): boolean {
    try {
        const stderr = fstatSync(2);
        const file = statSync(path);
        return stderr.dev === file.dev && stderr.ino === file.ino;
    } catch {
        return false;
    }
}

function integer_env(name: string): number | undefined {
    const text = process.env[name];
    if (text === undefined || text === "") {
        return undefined;
    }
    const value = Number.parseInt(text, 10);
    if (Number.isNaN(value) || value < 0) {
        console.error(`spinnerd: ${name} "${text}" is not a non-negative integer`);
        process.exit(2);
    }
    return value;
}
