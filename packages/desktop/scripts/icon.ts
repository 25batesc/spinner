// Renders assets/icon.svg to an .iconset and assets/icon.icns. Electron captures the SVG
// (transparent corners; Quick Look paints them white), then sips and the Mac's iconutil
// make the iconset. No extra package. A packaged build uses the committed icns.
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const package_root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const svg_path = join(package_root, "assets", "icon.svg");
const icns = join(package_root, "assets", "icon.icns");
const png_512 = join(package_root, "assets", "icon.png");
const CAPTURE_PX = 1024;

/** iconutil's names. The pixel size is the file's, including the @2x variants. */
const ICONSET: { name: string; size: number }[] = [
    { name: "icon_16x16.png", size: 16 },
    { name: "icon_16x16@2x.png", size: 32 },
    { name: "icon_32x32.png", size: 32 },
    { name: "icon_32x32@2x.png", size: 64 },
    { name: "icon_128x128.png", size: 128 },
    { name: "icon_128x128@2x.png", size: 256 },
    { name: "icon_256x256.png", size: 256 },
    { name: "icon_256x256@2x.png", size: 512 },
    { name: "icon_512x512.png", size: 512 },
    { name: "icon_512x512@2x.png", size: 1024 },
];

const CAPTURE_CJS = `
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("fs");
const svg = readFileSync(process.argv[2], "utf8");
const out = process.argv[3];
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: ${CAPTURE_PX},
        height: ${CAPTURE_PX},
        show: false,
        transparent: true,
        frame: false,
        backgroundColor: "#00000000",
    });
    const html = "<!doctype html><style>html,body{margin:0;background:transparent}</style>" + svg;
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    const image = await win.webContents.capturePage();
    writeFileSync(out, image.toPNG());
    app.exit(0);
}).catch((error) => {
    console.error(error);
    app.exit(1);
});
`;

if (!existsSync(svg_path)) {
    throw new Error(`${svg_path} is missing`);
}

const work = mkdtempSync(join(tmpdir(), "spinner-icon-"));
try {
    const rendered = join(work, "icon-1024.png");
    capture_svg(work, svg_path, rendered);
    const iconset = join(work, "icon.iconset");
    mkdirSync(iconset);
    for (const entry of ICONSET) {
        execFileSync("sips", [
            "-z",
            String(entry.size),
            String(entry.size),
            rendered,
            "--out",
            join(iconset, entry.name),
        ]);
    }
    execFileSync("sips", ["-z", "512", "512", rendered, "--out", png_512]);
    execFileSync("iconutil", ["-c", "icns", iconset, "-o", icns]);
    console.log(`wrote ${icns} and ${png_512}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}

/** Electron's capture, so the rounded square keeps transparent corners. */
function capture_svg(dir: string, svg: string, png: string): void {
    const require = createRequire(import.meta.url);
    // SAFETY: required from plain Node, electron's package exports the binary path.
    const electron = require("electron") as string;
    const script = join(dir, "capture.cjs");
    writeFileSync(script, CAPTURE_CJS);
    const run = spawnSync(electron, [script, svg, png], { stdio: "inherit" });
    if (run.status !== 0 || !existsSync(png)) {
        throw new Error("Electron did not capture the icon SVG");
    }
}

