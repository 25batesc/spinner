// Renders the one icon drawing, assets/icon.svg, to an .iconset and assets/icon.icns.
// Electron draws the SVG at each iconset size and captures it (transparent corners; Quick
// Look paints them white), then the Mac's iconutil makes the icns. No extra package. A
// packaged build uses the committed icns. The web UI's tab icon is a copy of the same file.
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const package_root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const svg_icon = join(package_root, "assets", "icon.svg");
const favicon = resolve(package_root, "..", "ui", "public", "favicon.svg");
const icns = join(package_root, "assets", "icon.icns");
const png_512 = join(package_root, "assets", "icon.png");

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

/** Each pixel size once. The @2x files share a size with a 1x file. */
const SIZES = [...new Set(ICONSET.map((entry) => entry.size))];
/** The window holds the largest size. A smaller one is drawn in its top left corner. */
const WINDOW_PX = Math.max(...SIZES);

// The page is drawn off screen, so the capture is the same on every display: one CSS pixel
// is one captured pixel on a Retina display too, and the colours are sRGB, not the display's.
const CAPTURE_CJS = `
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("fs");
const { join } = require("path");
const svg = readFileSync(process.argv[2], "utf8");
const out_dir = process.argv[3];
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-color-profile", "srgb");
app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: ${WINDOW_PX},
        height: ${WINDOW_PX},
        show: false,
        transparent: true,
        frame: false,
        backgroundColor: "#00000000",
        webPreferences: { offscreen: { deviceScaleFactor: 1 } },
    });
    for (const size of ${JSON.stringify(SIZES)}) {
        const style = "html,body{margin:0;background:transparent}"
            + "svg{display:block;width:" + size + "px;height:" + size + "px}";
        const html = "<!doctype html><style>" + style + "</style>" + svg;
        await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
        const rect = { x: 0, y: 0, width: size, height: size };
        const png = (await win.webContents.capturePage(rect)).toPNG();
        const width = png.readUInt32BE(16);
        const height = png.readUInt32BE(20);
        if (width !== size || height !== size) {
            throw new Error("the capture for " + size + " px is " + width + " x " + height);
        }
        writeFileSync(join(out_dir, size + ".png"), png);
    }
    app.exit(0);
}).catch((error) => {
    console.error(error);
    app.exit(1);
});
`;

const work = mkdtempSync(join(tmpdir(), "spinner-icon-"));
try {
    capture_sizes(work, svg_icon);
    const iconset = join(work, "icon.iconset");
    mkdirSync(iconset);
    for (const entry of ICONSET) {
        copyFileSync(join(work, `${entry.size}.png`), join(iconset, entry.name));
    }
    copyFileSync(join(work, "512.png"), png_512);
    execFileSync("iconutil", ["-c", "icns", iconset, "-o", icns]);
    copyFileSync(svg_icon, favicon);
    console.log(`wrote ${icns}, ${png_512} and ${favicon}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}

/** Electron's captures as `<size>.png` in `dir`: the rounded square keeps transparent corners. */
function capture_sizes(dir: string, svg: string): void {
    const require = createRequire(import.meta.url);
    // SAFETY: required from plain Node, electron's package exports the binary path.
    const electron = require("electron") as string;
    const script = join(dir, "capture.cjs");
    writeFileSync(script, CAPTURE_CJS);
    const run = spawnSync(electron, [script, svg, dir], { stdio: "inherit" });
    if (run.status !== 0 || !SIZES.every((size) => existsSync(join(dir, `${size}.png`)))) {
        throw new Error("Electron did not capture the icon SVG");
    }
}
