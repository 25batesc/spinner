// The pause strip: one line and the three ways to lift it. Drawn with the job notice's
// classes, so it sits with the other strips and takes no new colour.
import { useState } from "react";

import type { SessionView } from "@spinner/protocol";

import { pauseSentence, raiseTo } from "./spend.ts";

export interface SpendChoiceProps {
    /** The limit in force, so Raise can name the next amount. Null when there is none. */
    limitUsd: number | null;
    onSet: (limitUsd: number | null) => void;
}

/** Raise, a number, or no limit. The daemon refuses a number that is not above the cost. */
export function SpendChoices(props: SpendChoiceProps) {
    const [custom, setCustom] = useState("");
    const [open, setOpen] = useState(false);
    const raised = props.limitUsd !== null && props.limitUsd > 0 ? raiseTo(props.limitUsd) : null;
    const commit = () => {
        const value = Number(custom);
        if (Number.isFinite(value) && value > 0) {
            props.onSet(value);
        }
    };
    return (
        <span className="confirm-actions">
            {raised !== null && (
                <button type="button" onClick={() => props.onSet(raised)}>
                    Raise to ${raised}
                </button>
            )}
            {open ? (
                <input
                    aria-label="Spending limit"
                    inputMode="decimal"
                    value={custom}
                    placeholder="USD"
                    onChange={(event) => setCustom(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            commit();
                        }
                    }}
                    onBlur={commit}
                />
            ) : (
                <button type="button" onClick={() => setOpen(true)}>Set a limit…</button>
            )}
            <button type="button" onClick={() => props.onSet(null)}>
                No limit for this session
            </button>
        </span>
    );
}

export interface SpendPauseProps {
    view: SessionView;
    onSet: (limitUsd: number | null) => void;
}

/** The warn line under the agents pane's tabs, while the session is paused at the limit. */
export function SpendPause(props: SpendPauseProps) {
    const paused = props.view.summary.session.paused;
    if (paused?.reason !== "spend") {
        return null;
    }
    return (
        <div className="job-notice" role="status">
            <span className="needs-human">
                {pauseSentence(paused.cost_usd, paused.limit_usd)}
            </span>
            <SpendChoices limitUsd={paused.limit_usd} onSet={props.onSet} />
        </div>
    );
}
