// The plugin's section of a session's Services panel, drawn by the base under its own
// services while the plugin is on. The base hands it the session's view and the window's
// jobs; this one needs the view alone. A section that has nothing to say returns null.
import type { UiServicesSectionProps } from "@spinner/ui/plugin-kit";

import "./hello.css";
import { servicesLine } from "./hello.ts";

export function HelloServices({ view }: UiServicesSectionProps) {
    const line = servicesLine(view);
    return line === null ? null : <p className="hello-count hello-services">{line}</p>;
}
