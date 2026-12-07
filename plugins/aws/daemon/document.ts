// The plugin's store, `<home>/plugins/aws/state.json`: one document,
//   { version: 2, bindings: { <project>: <binding> }, next_plan: <n>, plans: [ <plan> ],
//     reads: { "<project>/<environment>": <what was last read of its cloud stack> },
//     live: { <project>: <the last answer of the live read of its account> },
//     pins: { <project>: [ { kind, id, name } ] } }
// It is per machine and holds no secret. No project file and no export carries any of it.
// Version 1 held the bindings alone: it loads as it is, and the next write stores version
// 2. `live` came later and did not raise the version: a document without it loads, and an
// older Spinner that writes the document leaves the key out, which only costs the next
// read of AWS. `pins` came the same way: a document without it has no pin, and an older
// Spinner that writes the document drops the pins. A document of a later version is left
// alone: reading it as this version could act on the wrong account, and writing it would
// lose what the later one knows. The document is read once and kept, because the plugin
// is its only writer and the base asks for a session's view often.
import type { PluginBlock, PluginStore } from "@spinner/protocol";
import {
    BINDINGS_MAX, STORE_VERSION, binding_of, kind_is_a_guess, type AwsBinding,
} from "../protocol/aws.js";
import {
    LIVE_KEPT_MAX, LIVE_STORED_BYTES_MAX, PINS_MAX, live_of, pin_of, type AwsLive,
    type AwsPin,
} from "../protocol/live.js";
import {
    ENDED, PLANS_KEPT_MAX, plan_of, read_of, type AwsPlan, type AwsStackRead,
} from "../protocol/plans.js";

function is_block(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A project name holds no newline, so the key of one project is no prefix of another's. */
export function profile_key(project: string, profile: string): string {
    return `${project}\n${profile}`;
}

/** Environments whose last read is kept; a project has at most 8. */
const READS_MAX = BINDINGS_MAX * 8;

interface Loaded {
    bindings: Map<string, AwsBinding>;
    /**
     * The profiles of projects (`profile_key`) whose kind of sign-in the file does not
     * state: a Spinner before the kinds stored them. `state.ts` looks each one up once.
     */
    guessed: Set<string>;
    plans: AwsPlan[];
    reads: Map<string, AwsStackRead>;
    /** The last answer of the live read, by project, oldest first (`live.ts`). */
    live: Map<string, AwsLive>;
    /** The things of the account pinned for a project, in the order they were pinned. */
    pins: Map<string, AwsPin[]>;
    next_plan: number;
}

export class AwsDocument {
    private known: Loaded | null = null;
    /** Why the store cannot be written; null when it can. */
    private refusal: string | null = null;

    constructor(private readonly store: PluginStore) {}

    /** Reads the store once. An entry that is not what it should be is left out. */
    load(): Loaded {
        if (this.known !== null) {
            return this.known;
        }
        const known: Loaded = {
            bindings: new Map(), guessed: new Set(), plans: [], reads: new Map(),
            live: new Map(), pins: new Map(), next_plan: 1,
        };
        const document = this.store.read();
        const { version, bindings, plans, reads, next_plan, live, pins } = document;
        if (typeof version === "number" && version > STORE_VERSION) {
            this.refusal = `The AWS store was written by a later Spinner (store version ` +
                `${version}; this one knows ${STORE_VERSION}). Update Spinner.`;
            this.known = known;
            return known;
        }
        if (is_block(bindings)) {
            for (const [project, value] of Object.entries(bindings).slice(0, BINDINGS_MAX)) {
                const binding = binding_of(value);
                if (binding === null) {
                    continue;
                }
                known.bindings.set(project, binding);
                if (kind_is_a_guess(value)) {
                    known.guessed.add(profile_key(project, binding.profile));
                }
                const agents = is_block(value) ? value["agents"] : undefined;
                if (binding.agents !== undefined && kind_is_a_guess(agents)) {
                    known.guessed.add(profile_key(project, binding.agents.profile));
                }
            }
        }
        for (const value of Array.isArray(plans) ? plans.slice(-PLANS_KEPT_MAX * 2) : []) {
            const plan = plan_of(value);
            if (plan !== null) {
                known.plans.push(plan);
            }
        }
        const read_entries = is_block(reads) ? Object.entries(reads).slice(0, READS_MAX) : [];
        for (const [key, value] of read_entries) {
            const read = read_of(value);
            if (read !== null) {
                known.reads.set(key, read);
            }
        }
        const live_entries = is_block(live) ? Object.entries(live).slice(0, LIVE_KEPT_MAX) : [];
        for (const [project, value] of live_entries) {
            const answer = live_of(value);
            if (answer !== null) {
                known.live.set(project, answer);
            }
        }
        const pin_entries = is_block(pins) ? Object.entries(pins).slice(0, BINDINGS_MAX) : [];
        for (const [project, value] of pin_entries) {
            const found: AwsPin[] = [];
            for (const entry of Array.isArray(value) ? value.slice(0, PINS_MAX) : []) {
                const pin = pin_of(entry);
                if (pin !== null) {
                    found.push(pin);
                }
            }
            if (found.length > 0) {
                known.pins.set(project, found);
            }
        }
        const highest = known.plans.reduce(
            (most, plan) => Math.max(most, Number.parseInt(plan.id.slice(2), 10)), 0,
        );
        known.next_plan = Math.max(typeof next_plan === "number" ? next_plan : 1, highest + 1);
        this.known = known;
        return known;
    }

    /** Why the store cannot be written now, in a sentence; null when it can. */
    problem(): string | null {
        this.load();
        return this.refusal;
    }

    /**
     * Writes the document as it is held. The plans that ended leave oldest first past
     * `PLANS_KEPT_MAX`; one that has not ended is never dropped. A live read's answer is
     * written only while it is under `LIVE_STORED_BYTES_MAX`, so the document stays far
     * under the store's bound. Throws the refusal of a store this Spinner must not write.
     */
    save(): void {
        const known = this.load();
        if (this.refusal !== null) {
            throw new Error(this.refusal);
        }
        const extra = known.plans.length - PLANS_KEPT_MAX;
        if (extra > 0) {
            const drop = new Set(known.plans.filter((plan) => ENDED.includes(plan.state))
                .slice(0, extra).map((plan) => plan.id));
            known.plans = known.plans.filter((plan) => !drop.has(plan.id));
        }
        this.store.write({
            version: STORE_VERSION,
            bindings: Object.fromEntries(known.bindings),
            next_plan: known.next_plan,
            plans: known.plans,
            reads: Object.fromEntries(known.reads),
            live: Object.fromEntries([...known.live].filter(([, answer]) =>
                Buffer.byteLength(JSON.stringify(answer)) <= LIVE_STORED_BYTES_MAX)),
            pins: Object.fromEntries(known.pins),
        });
    }
}
