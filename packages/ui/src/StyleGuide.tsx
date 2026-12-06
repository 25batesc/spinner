// The style-guide page (`/#style`). No tab leads to it. It is the check that each component
// exists once, and that a theme's text still reads on each layer.
import { useEffect, useState } from "react";

import { contrastRatio } from "./contrast.ts";
import { MakersPlate, Wordmark } from "./HomeFactory.tsx";
import { MachineMark, type MachineKind, type MachineMotion } from "./MachineMark.tsx";
import { StateMark } from "./StateMark.tsx";
import { LAYER_TOKENS, STYLE_GUIDE_TOKENS, TEXT_TOKENS, TONES } from "./style-guide.ts";

export function StyleGuide() {
    const values = useTokenValues(STYLE_GUIDE_TOKENS);
    return (
        <main className="sg">
            <h1>Style guide</h1>
            <TokenTable values={values} />
            <CardSample values={values} />
            <MachinesSample />
            <LoudSample />
            <GroupSample />
            {LAYER_TOKENS.map((layer) => (
                <section key={layer} className="sg-layer" style={{ background: `var(--${layer})` }}>
                    <h2 className="ui-label">{layer}</h2>
                    <Samples />
                </section>
            ))}
        </main>
    );
}

function TokenTable({ values }: { values: Record<string, string> }) {
    return (
        <table className="sg-tokens">
            <thead>
                <tr>
                    <th>Token</th><th>Value</th>
                    {LAYER_TOKENS.map((layer) => (
                        <th key={layer}>On {layer.replace("bg-", "")}</th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {STYLE_GUIDE_TOKENS.map((token) => (
                    <tr key={token}>
                        <td>
                            <span className="sg-chip" style={{ background: `var(--${token})` }} />
                            --{token}
                        </td>
                        <td>{values[token] ?? ""}</td>
                        {TEXT_TOKENS.includes(token)
                            ? LAYER_TOKENS.map((layer) => (
                                <td key={layer}>{ratio(values[token], values[layer])}</td>
                            ))
                            : <td colSpan={LAYER_TOKENS.length} />}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function ratio(foreground: string | undefined, background: string | undefined): string {
    if (foreground === undefined || background === undefined) {
        return "";
    }
    if (foreground === "" || background === "") {
        return "";
    }
    return contrastRatio(foreground, background).toFixed(2);
}

/**
 * A card on the window: its edge and corner make the structure, and its fill is the
 * window's. In it, the four tones with what each is for, and a state's mark in each of its
 * states beside plain words.
 */
function CardSample({ values }: { values: Record<string, string> }) {
    return (
        <section className="sg-card" id="sg-card" aria-label="A card, the tones and the mark">
            <h2 className="ui-label">A card: one fill, an edge, a corner</h2>
            <ul className="sg-tones">
                {TONES.map(({ token, use }) => (
                    <li key={token}>
                        <span className="sg-tone" style={{ background: `var(--${token})` }} />
                        <code>--{token}</code>
                        <span className="muted">{values[token] ?? ""} · {use}</span>
                    </li>
                ))}
            </ul>
            <h2 className="ui-label">A state's mark (StateMark): the cutter in the state's tone</h2>
            <ul className="sg-marks">
                <li><StateMark state="needs" /> a line that needs him, not seen yet: warn</li>
                <li><StateMark state="seen" /> seen, or a warning: the dimmed warn tone</li>
                <li><StateMark state="failed" /> a failure</li>
                <li><StateMark state="ok" /> a healthy service, a state that passed</li>
                <li><StateMark state="plain" /> a state with no colour: the hint tone</li>
                <li><StateMark state="working" /> work that runs: the one that turns</li>
                <li>
                    <span className="ui-badge"><StateMark state="needs" size={10} />a badge</span>
                    10 px inside a badge or a label
                </li>
            </ul>
        </section>
    );
}

/** Each machine's one job, and how it moves while its state holds. */
const MACHINE_JOBS: readonly {
    kind: MachineKind;
    motion?: MachineMotion;
    job: string;
    moves: string;
}[] = [
    {
        kind: "blade", motion: "run", job: "Running: work that runs, an agent's turn",
        moves: "one tooth (72°) in 0.38 s, then a rest of 0.62 s; every blade on one clock",
    },
    {
        kind: "press", motion: "run", job: "an agent compacting its context",
        moves: "the platen comes down 4 px on three lines and leaves one slab, 2.8 s a cycle",
    },
    {
        kind: "press", motion: "settle", job: "a compaction that just ended",
        moves: "still: open over the slab for 0.6 s, then the mark leaves",
    },
    {
        kind: "conveyor", job: "a group of pull requests on its way to the merge",
        moves: "still; one pass of 1.2 s when a pull request of the group becomes merged",
    },
    { kind: "gear", job: "setting up, and Settings", moves: "still (the choice)" },
    {
        kind: "gear", motion: "run", job: "setting up, turning: shown, not used",
        moves: "one tooth (60°) every 1.5 s",
    },
    {
        kind: "stack-starting", motion: "run", job: "a stack that is coming up",
        moves: "two plates land on the first, 2.4 s a cycle",
    },
    { kind: "stack-up", job: "a stack that is up", moves: "still" },
];

/**
 * The machine marks (docs/DESIGN.md, "The machine marks"): the family at 12 and 14 px, each
 * mark's one job and its motion. The conveyor's pass plays on a click here; in the app only a merge
 * plays it.
 */
function MachinesSample() {
    const [pass, setPass] = useState(0);
    return (
        <section className="sg-card" id="sg-machines" aria-label="The machine marks">
            <h2 className="ui-label">The machine marks (MachineMark)</h2>
            <ul className="sg-marks">
                {MACHINE_JOBS.map(({ kind, motion, job, moves }) => (
                    <li key={`${kind}/${motion ?? "still"}`} data-machine={kind}>
                        <MachineMark kind={kind} motion={motion} />
                        <MachineMark kind={kind} size={14} motion={motion} />
                        <span>{job}</span>
                        <span className="muted">{moves}</span>
                    </li>
                ))}
                <li data-machine="conveyor-pass">
                    <MachineMark key={pass} kind="conveyor" size={14} motion="run" />
                    <button type="button" className="ui-btn" onClick={() => setPass(pass + 1)}>
                        play the conveyor's pass
                    </button>
                </li>
            </ul>
            <p className="muted">
                Still under the system's reduced motion and with Settings, Motion off. Nothing
                larger than 14 px moves; transform and opacity only.
            </p>
        </section>
    );
}

/**
 * Loud and quiet (docs/DESIGN.md): the rule, the plate face, the maker's plate and the
 * wordmark. The big blade and the line of machines are Home's and are shown there.
 */
function LoudSample() {
    return (
        <section className="sg-card" id="sg-loud" aria-label="Loud and quiet">
            <h2 className="ui-label">Loud and quiet</h2>
            <p>
                The factory shows where he arrives and nothing is yet happening. Where he reads
                and decides it is the tool. A loud thing is one per screen, made of scale,
                darkness and repetition and never of an effect, and it moves only to mark an
                arrival.
            </p>
            <p className="muted">
                It may stand on Home. A session, Projects, Settings and every panel are quiet.
            </p>
            <ul className="sg-marks">
                <li>
                    <span className="sg-plate">What should Spinner build?</span>
                    <span className="muted">
                        the plate face (--font-plate), 30 px, capitals by the style sheet
                    </span>
                </li>
                <li>
                    <MakersPlate />
                    <span className="muted">the maker's plate: flat, a hairline box</span>
                </li>
                <li>
                    <Wordmark />
                    <span className="muted">the wordmark, in Home's title bar only</span>
                </li>
            </ul>
            <p className="muted">
                Home's big blade is the lighter step (--bg-raised) on the fill, 1.05 to 1.15
                against it. It turns one tooth when Home appears and rests.
            </p>
        </section>
    );
}

/**
 * A group in a container, on the pane where it stands in the app: the rows, one of them
 * selected, and under it the one case of a single row.
 */
function GroupSample() {
    return (
        <section className="sg-layer" id="sg-group" style={{ background: "var(--bg-pane)" }}>
            <h2 className="ui-label">A group in a container (ui-group)</h2>
            <div className="sg-samples">
                <ul className="ui-group" aria-label="A group of rows">
                    <li className="ui-row">A row in the outline, on the card's fill</li>
                    <li className="ui-row" data-selected="">The selected row is the band</li>
                    <li className="ui-row">
                        A row with a control
                        <button type="button" className="ui-btn">Action</button>
                    </li>
                    <li className="ui-row">
                        A row with a box he types in
                        <input className="ui-input" aria-label="A box in a row" />
                    </li>
                </ul>
                <ul className="ui-group" aria-label="A group of one">
                    <li className="ui-row">A group of one row</li>
                </ul>
            </div>
        </section>
    );
}

function Samples() {
    return (
        <div className="sg-samples">
            <ChromeSamples />
            <ControlSamples />
            <FeedbackSamples />
        </div>
    );
}

function ChromeSamples() {
    return (
        <>
            <div className="ui-pane-head">
                <span className="ui-pane-title">Pane</span>
                <div className="ui-tabs" role="tablist">
                    <button type="button" className="ui-tab" role="tab" aria-selected="true">
                        Selected
                    </button>
                    <button type="button" className="ui-tab" role="tab" aria-selected="false">
                        Other
                    </button>
                </div>
                <button type="button" className="ui-btn ui-btn-icon" aria-label="More">…</button>
            </div>
            <div className="ui-toolbar">
                <span>Toolbar</span>
                <button type="button" className="ui-btn">Filter</button>
            </div>
            <button type="button" className="ui-row">Row</button>
            <button type="button" className="ui-row" aria-selected="true">Selected row</button>
            <div className="ui-row" data-selected="true">Selected by data</div>
            <article className="ui-card">Card</article>
            <article className="ui-card" data-selected="true">Selected card</article>
        </>
    );
}

function ControlSamples() {
    return (
        <>
            <p>
                <button type="button" className="ui-btn">Default</button>{" "}
                <button type="button" className="ui-btn ui-btn-primary">Primary</button>{" "}
                <button type="button" className="ui-btn ui-btn-danger">Danger</button>{" "}
                <button type="button" className="ui-btn ui-btn-fill">Confirm</button>{" "}
                <button type="button" className="ui-btn" disabled>Disabled</button>{" "}
                <button type="button" className="ui-btn ui-btn-icon" aria-label="Icon">+</button>
            </p>
            <p>
                <input className="ui-input" aria-label="Text" placeholder="Input" />{" "}
                <select className="ui-select" aria-label="Choice"><option>Select</option></select>
            </p>
            <p><textarea className="ui-textarea" aria-label="Note" defaultValue="Textarea" /></p>
            <p>
                <input className="ui-check" type="checkbox" aria-label="Check" defaultChecked />
                {" "}
                <button type="button" className="ui-toggle" aria-pressed="false" aria-label="Off" />
                {" "}
                <button type="button" className="ui-toggle" aria-pressed="true" aria-label="On" />
                {" "}
                <a className="ui-link" href="#style">Link</a> <kbd className="ui-kbd">⌘K</kbd>
            </p>
            <div className="ui-menu" role="menu">
                <button type="button" className="ui-menu-item" role="menuitem">Item</button>
                <button type="button" className="ui-menu-item" role="menuitem" disabled>
                    Disabled
                </button>
            </div>
            <div className="ui-dialog" role="dialog" aria-label="Example">
                <h3>Dialog</h3>
                <p>A short explanation.</p>
                <div className="ui-dialog-actions">
                    <button type="button" className="ui-btn">Cancel</button>
                    <button type="button" className="ui-btn ui-btn-primary">Send</button>
                </div>
            </div>
        </>
    );
}

function FeedbackSamples() {
    return (
        <>
            <p>
                <span className="ui-badge">Neutral</span>{" "}
                <span className="ui-badge ui-badge-ok">Ok</span>{" "}
                <span className="ui-badge ui-badge-warn">Warn</span>{" "}
                <span className="ui-badge ui-badge-fail">Fail</span>{" "}
                <span className="ui-badge ui-badge-info">Info</span>
            </p>
            <p>
                <StateMark state="plain" title="idle" />{" "}
                <StateMark state="ok" title="ok" />{" "}
                <StateMark state="seen" title="warn" />{" "}
                <StateMark state="needs" />{" "}
                <StateMark state="failed" />
            </p>
            <p className="ui-notice">Info notice</p>
            <p className="ui-notice ui-notice-ok">Ok notice</p>
            <p className="ui-notice ui-notice-warn">Warn notice</p>
            <p className="ui-notice ui-notice-fail">Fail notice</p>
            <div className="ui-empty">
                Nothing here <button type="button" className="ui-btn">Action</button>
            </div>
            <p>
                <span className="ui-avatar">A</span>
                {" "}
                <span className="ui-avatar ui-avatar-lead">L</span>
            </p>
            <WorkSamples />
        </>
    );
}

function WorkSamples() {
    return (
        <>
            <table className="ui-table">
                <thead><tr><th>service</th><th>cpu</th></tr></thead>
                <tbody><tr><td>web</td><td>1 %</td></tr></tbody>
            </table>
            <p>
                <button
                    type="button"
                    className="ui-btn ui-btn-primary ui-btn-square"
                    aria-label="Send"
                >
                    ↑
                </button>
            </p>
            <p className="ui-notice ui-notice-quiet">Running quietly</p>
            <pre className="ui-well">preview</pre>
        </>
    );
}

function useTokenValues(names: readonly string[]): Record<string, string> {
    const [values, setValues] = useState<Record<string, string>>({});
    useEffect(() => {
        const style = getComputedStyle(document.documentElement);
        const next: Record<string, string> = {};
        for (const name of names) {
            next[name] = style.getPropertyValue(`--${name}`).trim();
        }
        setValues(next);
    }, [names]);
    return values;
}

export function useStyleGuide(): boolean {
    const [on, setOn] = useState(() => window.location.hash === "#style");
    useEffect(() => {
        const sync = () => setOn(window.location.hash === "#style");
        window.addEventListener("hashchange", sync);
        return () => window.removeEventListener("hashchange", sync);
    }, []);
    return on;
}
