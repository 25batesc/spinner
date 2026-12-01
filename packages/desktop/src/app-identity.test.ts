// Goal: the packaged app and the About panel are named Spinner, the bundle id stays the one
// notification permission is stored under, and the menu items say Spinner. Method: the pure
// helpers, no Electron.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    APP_BUNDLE_ID,
    APP_NAME,
    about_panel_text,
    app_menu_labels,
    icon_png_path,
    packager_identity,
} from "./app-identity.js";

describe("app identity", () => {
    it("names the About panel Spinner and adds the commit when one was recorded", () => {
        expect(about_panel_text("0.35.0", null)).toEqual({
            applicationName: "Spinner",
            applicationVersion: "0.35.0",
            version: "",
        });
        expect(about_panel_text("0.35.0", "abc1234").version).toBe("abc1234");
    });

    it("labels About, Hide and Quit with Spinner", () => {
        expect(app_menu_labels()).toEqual({
            about: "About Spinner",
            hide: "Hide Spinner",
            quit: "Quit Spinner",
        });
    });

    it("gives the packager the bundle id and the committed icon", () => {
        const identity = packager_identity("/repo/packages/desktop");
        expect(identity.name).toBe(APP_NAME);
        expect(identity.executableName).toBe("Spinner");
        expect(identity.appBundleId).toBe(APP_BUNDLE_ID);
        expect(identity.appBundleId).toBe("dev.spinner.desktop");
        expect(identity.icon).toBe(join("/repo/packages/desktop", "assets", "icon.icns"));
    });

    it("prefers the PNG baked into dist, then the dev asset", () => {
        const present = new Set(["/app/dist/icon.png", "/app/assets/icon.png"]);
        expect(icon_png_path("/app/dist", (path) => present.has(path))).toBe("/app/dist/icon.png");
        present.delete("/app/dist/icon.png");
        expect(icon_png_path("/app/dist", (path) => present.has(path))).toBe(
            "/app/assets/icon.png",
        );
        expect(icon_png_path("/app/dist", () => false)).toBeNull();
    });
});
