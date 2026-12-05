/**
 * The loud Home (docs/DESIGN.md, "Loud and quiet"). The factory shows where he arrives and
 * nothing is yet happening, and Home is that place: one cutter far larger than the window
 * behind the start box, a line of machines on the floor, a maker's plate over the question
 * and the wordmark in the title bar. All of it is decoration: a screen reader hears none of
 * it and the pointer passes through it.
 */
import { BladeOutline, MachineMark, type MachineKind } from "./MachineMark.tsx";

import "./home.css";

/**
 * The big blade, behind everything Home holds. It fills the work area and does not scroll
 * with the page. It turns one tooth when Home appears and rests (`home.css`).
 */
export function HomeBlade() {
    return (
        <div className="home-factory" aria-hidden="true">
            <div className="home-blade">
                <BladeOutline />
            </div>
        </div>
    );
}

/** The family in the order of the line, repeated across the floor. */
const FLOOR_MACHINES: readonly MachineKind[] = ["press", "blade", "conveyor", "gear", "stack-up"];

/** Groups of the family the floor holds: 26 are 3,950 px, wider than a 4K work area. */
const FLOOR_GROUPS = 26;

/** The line of machines along the floor of Home: small, far and still. */
export function HomeFloor() {
    return (
        <div className="home-floor" aria-hidden="true">
            {Array.from({ length: FLOOR_GROUPS }, (_, group) => (
                <span key={group} className="home-floor-group">
                    {FLOOR_MACHINES.map((kind) => <MachineMark key={kind} kind={kind} size={18} />)}
                </span>
            ))}
        </div>
    );
}

/**
 * The maker's plate over Home's question. It repeats the app's name, which the title bar
 * and the question already say, so a screen reader does not hear it.
 */
export function MakersPlate() {
    return <span className="makers-plate" aria-hidden="true">Spinner · software factory</span>;
}

/**
 * The app's name as its wordmark: the cutter and the name in the plate face. The text is
 * `Spinner` as before; the capitals are the style sheet's.
 */
export function Wordmark() {
    return (
        <span className="wordmark">
            <MachineMark kind="blade" size={14} />
            Spinner
        </span>
    );
}
