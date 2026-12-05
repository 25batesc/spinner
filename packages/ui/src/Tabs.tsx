// A row of tab buttons. It holds no state: the parent owns the selected tab.
import { StateMark, wordMark } from "./StateMark.tsx";

export interface TabsProps {
    labels: string[];
    selected: string | undefined;
    onSelect: (label: string) => void;
    /** Labels drawn grey, for example a preview whose service is not healthy yet. */
    grey?: string[];
    /** A state's mark before a label: the state word, which is its tone, name and tooltip. */
    dots?: Partial<Record<string, string>>;
    /** `sub`: the small underlined tabs under the agent chips. Default: bordered buttons. */
    variant?: "sub";
}

export function Tabs({ labels, selected, onSelect, grey = [], dots = {}, variant }: TabsProps) {
    return (
        <div className={variant === undefined ? "tabs" : `tabs tabs-${variant}`} role="tablist">
            {labels.map((label) => (
                <button
                    key={label}
                    role="tab"
                    aria-selected={label === selected}
                    className={[
                        "tab",
                        label === selected ? "tab-selected" : "",
                        grey.includes(label) ? "tab-grey" : "",
                    ].join(" ")}
                    onClick={() => onSelect(label)}
                >
                    {dots[label] !== undefined && (
                        <StateMark
                            state={wordMark(dots[label])}
                            size={10}
                            label={dots[label]}
                            title={dots[label]}
                        />
                    )}
                    {label}
                </button>
            ))}
        </div>
    );
}
