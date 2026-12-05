#!/usr/bin/env node
// Stands in for a daemon that dies without closing its browser: it takes one picture with
// `BrowserShots` on the home in argv, prints the browser's pid on one line, and then waits
// until it is killed. The browser test kills it with SIGKILL and looks for the browser.
// Run from source: `node --experimental-transform-types --import ts-imports.mjs <this> <home>`.
import { resolve_home } from "../../src/home.js";
import { BrowserShots } from "../../src/shots/browser.js";

const home = resolve_home({ SPINNER_HOME: process.argv[2] ?? "" });
const engine = new BrowserShots({ home, log: () => undefined });
await engine.shoot({
    url: "data:text/html,<title>held</title><p>held</p>",
    width: 320,
    height: 320,
    scale: 1,
    theme: "dark",
    selector: null,
    wait: null,
});
process.stdout.write(`${engine.pid() ?? 0}\n`);
setInterval(() => undefined, 60_000);
