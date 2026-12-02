// One row of a Settings section. It is a file of its own so that a plugin's own settings
// (`plugin-kit.ts`) are drawn with the row the base's are.
import type { ReactNode } from "react";

/** One setting: the label and hint on the left, the control on the right. */
export function SettingRow(props: {
    title: string;
    hint?: string;
    switchRow?: boolean;
    children: ReactNode;
}) {
    const row = props.switchRow === true ? "set-row set-row-switch" : "set-row";
    return (
        <div className={row}>
            <div>
                <h4>{props.title}</h4>
                {props.hint !== undefined && props.hint !== "" && <p>{props.hint}</p>}
            </div>
            {props.children}
        </div>
    );
}
