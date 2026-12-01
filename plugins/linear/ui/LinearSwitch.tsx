// The control of the Linear row in Settings, Integrations: one switch. The row itself, its
// name and its state line are the base's, from the daemon's `GET /integrations`.
import type { Settings } from "@spinner/protocol";

import { linearSwitchOn, withLinearEnabled } from "./tickets.ts";

export function LinearSwitch({ settings, save }: {
    settings: Settings;
    save: (next: Settings) => void;
}) {
    const on = linearSwitchOn(settings);
    return (
        <span className="set-switch">
            <button
                type="button"
                className="ui-toggle"
                aria-pressed={on}
                aria-label="Linear"
                onClick={() => save(withLinearEnabled(settings, !on))}
            />
            <span>{on ? "On" : "Off"}</span>
        </span>
    );
}
