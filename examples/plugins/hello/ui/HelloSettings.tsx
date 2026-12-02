// The plugin's own setting, drawn by the base under the plugin's row in Settings while the
// plugin is on. The row itself, its status line and its switch are the base's. The base
// hands this component the plugin's own keys of `integrations.hello` and a `save` for
// them; the daemon half's `check_settings` has the last word on what is stored.
import { useEffect, useState } from "react";

import { SettingRow, type UiSettingsProps } from "@spinner/ui/plugin-kit";

import { GREETING_CHARS_MAX, hello_settings } from "../protocol/hello.ts";
import { withGreeting } from "./hello.ts";

export function HelloSettings({ block, save }: UiSettingsProps) {
    const { greeting } = hello_settings(block);
    const [text, setText] = useState(greeting);
    useEffect(() => {
        setText(greeting);
    }, [greeting]);
    // Saved when the box is left, as the base's own text settings are.
    const commit = () => {
        if (text.trim() !== greeting) {
            save(withGreeting(block, text));
        }
    };
    return (
        <SettingRow title="Greeting" hint="The word the Hello status line starts with.">
            <input
                className="ui-input"
                aria-label="Greeting"
                maxLength={GREETING_CHARS_MAX}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        commit();
                    }
                }}
            />
        </SettingRow>
    );
}
