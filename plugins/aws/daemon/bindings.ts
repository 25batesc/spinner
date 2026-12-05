// The bindings in the plugin's store, `<home>/plugins/aws/state.json`: one document,
// `{ version: 1, bindings: { <project>: <binding> } }`. It is per machine and holds no
// secret. No project file and no export carries any of it: a coworker binds a profile of
// his own. The document is read once and kept, because the plugin is its only writer and
// the base asks for a session's view often.
import type { PluginBlock, PluginStore } from "@spinner/protocol";
import { BINDINGS_MAX, STORE_VERSION, binding_of, type AwsBinding } from "../protocol/aws.js";

function is_block(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class Bindings {
    private known: Map<string, AwsBinding> | null = null;
    /** Why the store cannot be written; null when it can. */
    private refusal: string | null = null;

    constructor(private readonly store: PluginStore) {}

    /** Reads the store once. An entry that is not a binding is left out, never repaired. */
    private load(): Map<string, AwsBinding> {
        if (this.known !== null) {
            return this.known;
        }
        const known = new Map<string, AwsBinding>();
        const document = this.store.read();
        const { version, bindings } = document;
        if (typeof version === "number" && version > STORE_VERSION) {
            // A later Spinner wrote it. Reading it as this version could bind wrongly, and
            // writing it would lose what the later one knows.
            this.refusal = `The AWS bindings were written by a later Spinner (store version ` +
                `${version}; this one knows ${STORE_VERSION}). Update Spinner.`;
        } else if (is_block(bindings)) {
            for (const [project, value] of Object.entries(bindings).slice(0, BINDINGS_MAX)) {
                const binding = binding_of(value);
                if (binding !== null) {
                    known.set(project, binding);
                }
            }
        }
        this.known = known;
        return known;
    }

    /** Why a binding cannot be written now, in a sentence; null when it can. */
    problem(): string | null {
        this.load();
        return this.refusal;
    }

    get(project: string): AwsBinding | null {
        return this.load().get(project) ?? null;
    }

    all(): [string, AwsBinding][] {
        return [...this.load()];
    }

    /** Stores the binding, or removes it for null. Throws the store's own refusal. */
    set(project: string, binding: AwsBinding | null): void {
        const known = this.load();
        if (this.refusal !== null) {
            throw new Error(this.refusal);
        }
        const next = new Map(known);
        if (binding === null) {
            next.delete(project);
        } else {
            if (!next.has(project) && next.size >= BINDINGS_MAX) {
                throw new Error(`at most ${BINDINGS_MAX} projects can be bound`);
            }
            next.set(project, binding);
        }
        this.store.write({ version: STORE_VERSION, bindings: Object.fromEntries(next) });
        this.known = next;
    }
}
