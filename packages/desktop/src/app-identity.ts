// The name, bundle id and About text the packaged app and a dev run share. Pure so a test
// can check the labels without starting Electron. The menu-bar title in a dev run is the
// Electron bundle's name; macOS does not let the process change that, so these labels are
// the menu items only.
import { join } from "node:path";

export const APP_NAME = "Spinner";

/** Notification permission is stored per bundle id. Do not change this once shipped. */
export const APP_BUNDLE_ID = "dev.spinner.desktop";

export interface AboutPanelText {
    applicationName: string;
    applicationVersion: string;
    /** Build commit when the package step recorded one; empty in a dev run that has none. */
    version: string;
}

export interface AppMenuLabels {
    about: string;
    hide: string;
    quit: string;
}

export function about_panel_text(version: string, commit: string | null): AboutPanelText {
    return {
        applicationName: APP_NAME,
        applicationVersion: version,
        version: commit ?? "",
    };
}

export function app_menu_labels(): AppMenuLabels {
    return {
        about: `About ${APP_NAME}`,
        hide: `Hide ${APP_NAME}`,
        quit: `Quit ${APP_NAME}`,
    };
}

/** Packager fields that put the name and icon on the bundle. `icon` is the committed icns. */
export function packager_identity(package_root: string): {
    name: string;
    executableName: string;
    appBundleId: string;
    icon: string;
} {
    return {
        name: APP_NAME,
        executableName: APP_NAME,
        appBundleId: APP_BUNDLE_ID,
        icon: join(package_root, "assets", "icon.icns"),
    };
}

/** The 512 px PNG, for the Dock in dev and the About panel. Null when the file was not built. */
export function icon_png_path(dist_dir: string, exists: (path: string) => boolean): string | null {
    const baked = join(dist_dir, "icon.png");
    if (exists(baked)) {
        return baked;
    }
    const dev = join(dist_dir, "..", "assets", "icon.png");
    return exists(dev) ? dev : null;
}
