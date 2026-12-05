#!/bin/sh
# Proves that the example plugin can be copied into a working plugin (docs/PLUGINS.md,
# "The 10-minute path"). It copies this checkout to a temporary directory, makes
# plugins/greeter there with tools/new-plugin.sh, installs and builds the plugin and what
# it is built on, runs the plugin's own checks, and starts a daemon on an empty temporary
# home. Then it reads GET /integrations, switches the plugin on, and calls its routes, its
# line of a project's check, and its guard.
# Usage: tools/check-plugin-template.sh        (KEEP=1 leaves the temporary directory)
# It never touches this checkout, the operator's home or the operator's daemon, and it
# calls no service: the poller is off and the home has no session of another machine.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/spinner-plugin-template-XXXXXX")"
daemon_pid=""
# How long the daemon has to answer /health: 100 looks, 0.2 seconds apart.
HEALTH_TRIES_MAX=100

# Runs a command with its output kept in a file, and shows the file only when it fails.
quiet() {
    if ! "$@" > "$work/step.log" 2>&1; then
        cat "$work/step.log" >&2
        exit 1
    fi
}

cleanup() {
    if [ -n "$daemon_pid" ]; then kill "$daemon_pid" 2>/dev/null || true; fi
    if [ "${KEEP:-0}" = "1" ]; then echo "kept $work"; else rm -rf "$work"; fi
}
trap cleanup EXIT

echo "1. copy the checkout to $work/checkout"
rsync -a --exclude node_modules --exclude dist --exclude .git --exclude '*.tsbuildinfo' \
    "$root/" "$work/checkout/"
cd "$work/checkout"

echo "2. tools/new-plugin.sh greeter"
tools/new-plugin.sh greeter
if grep -rIil hello plugins/greeter; then
    echo "the copy still names the example in the files above" >&2
    exit 1
fi

echo "3. install and build the plugins and the packages they are built on"
# No install script runs: the desktop app's Electron download is not needed here.
quiet pnpm install --offline --ignore-scripts --filter "{./plugins/*}..."
quiet pnpm --filter "{./plugins/*}..." build

echo "4. the plugin's own typecheck and tests"
quiet pnpm --filter @spinner/plugin-greeter typecheck
# A failed test stops the check: a pipe into grep would answer grep's exit code.
if ! pnpm --filter @spinner/plugin-greeter test > "$work/test.log" 2>&1; then
    cat "$work/test.log" >&2
    exit 1
fi
grep -E "Test Files|Tests " "$work/test.log" | sed 's/^ */   /'

echo "5. the UI build has the plugin's chunk"
chunk="$(grep -l "Greeter notes" packages/ui/dist/assets/*.js | head -1)"
echo "   ${chunk:?the UI build has no chunk of the plugin}"

echo "6. a daemon on an empty home, with one project"
mkdir -p "$work/home/projects/demo"
printf 'name: demo\nbase: main\nrepos: {}\nservices: {}\n' > "$work/home/projects/demo/spinner.yaml"
port="$(node -e '
const server = require("node:net").createServer();
server.listen(0, "127.0.0.1", () => { console.log(server.address().port); server.close(); });
')"
env -u LINEAR_API_KEY \
    SPINNER_HOME="$work/home" SPINNER_PROXY_DIR="$work/proxy" SPINNER_PORT="$port" \
    SPINNER_POLL_SECONDS=0 SPINNER_NOTIFY=off SPINNER_SESSION_IDS=home \
    SPINNER_PI=/usr/bin/false PI_CODING_AGENT_DIR=/nonexistent/spinner-template-pi \
    node packages/daemon/dist/main.js > "$work/daemon.log" 2>&1 &
daemon_pid=$!
tries=0
until curl -fs "http://127.0.0.1:$port/health" >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -ge "$HEALTH_TRIES_MAX" ]; then
        echo "the daemon did not answer /health; its log:" >&2
        cat "$work/daemon.log" >&2
        exit 1
    fi
    sleep 0.2
done
# A plugin that did not load is a line of the log that starts with `plugin <id>:`.
grep "^plugin " "$work/daemon.log" | sed 's/^/   log: /' || true

BASE="http://127.0.0.1:$port" node --input-type=module -e '
const base = process.env.BASE;
const SESSION_TRIES_MAX = 50;
async function call(method, path, body) {
    const response = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
}
function check(what, ok, got) {
    console.log(`   ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
    if (!ok) {
        process.exit(1);
    }
}
const row = async () => (await call("GET", "/integrations")).body.integrations
    .find((entry) => entry.id === "greeter");
const off = await row();
console.log(`   GET /integrations: ${JSON.stringify(off)}`);
check("the daemon lists the plugin, off as its manifest says",
    off !== undefined && off.enabled === false && off.state === "off", off);
const refused = await call("POST", "/sessions/none/greeter/note", { note: "hi" });
check("its route refuses while it is off (409)", refused.status === 409, refused);
const put = await call("PUT", "/settings", {
    theme: "system", integrations: { greeter: { enabled: true } },
});
check("PUT /settings switches it on", put.status === 200, put);
const on = await row();
console.log(`   GET /integrations: ${JSON.stringify(on)}`);
check("its row carries its own status line",
    on.enabled === true && on.detail === "Greeter: 0 sessions have a note", on);
await call("POST", "/sessions", { title: "Template check" });
let dir;
for (let tries = 0; tries < SESSION_TRIES_MAX && dir === undefined; tries += 1) {
    dir = (await call("GET", "/sessions")).body.sessions[0]?.summary.dir;
    await new Promise((resolve) => setTimeout(resolve, 100));
}
check("a session exists on the empty home", dir !== undefined, dir);
const set = await call("POST", `/sessions/${dir}/greeter/note`, { note: "copied" });
console.log(`   POST /sessions/${dir}/greeter/note: ${set.status} ` +
    JSON.stringify(set.body.session?.plugins));
check("its route sets the note and answers the session with its slice",
    set.status === 200 && set.body.session.plugins.greeter.note === "copied", set);
const greeting = await call("GET", "/projects/demo/greeter/greeting");
check("its project route answers its own JSON",
    greeting.status === 200 && greeting.body.line === "Greeter, demo", greeting);
const lines = (await call("GET", "/projects/demo/check")).body.lines;
check("the project check has its line, under its id",
    lines.some((line) => line.id === "greeter.greeted" && line.fix !== undefined), lines);
const seam = (await call("GET", `/sessions/${dir}`)).body.session.agent_seam;
check("the note is a prompt line of the session, and its guard has a trigger",
    seam?.prompt_lines[0] === "Greeter note: copied" && seam.bash_triggers.length === 1, seam);
const guard = await call("POST", `/sessions/${dir}/bash-guard`, { command: "greeter-shout" });
check("its guard refuses its one command, through the route the pi extension asks",
    typeof guard.body.refuse === "string", guard);
'
echo "the example copies into a working plugin"
