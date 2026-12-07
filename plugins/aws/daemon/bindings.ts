// The bindings of the plugin's store (`document.ts`): which AWS CLI profile of this machine
// a project uses, the account the operator confirmed, and the region. A coworker binds a
// profile of his own.
import { BINDINGS_MAX, type AwsBinding } from "../protocol/aws.js";
import type { AwsDocument } from "./document.js";

export class Bindings {
    constructor(private readonly document: AwsDocument) {}

    /** Why a binding cannot be written now, in a sentence; null when it can. */
    problem(): string | null {
        return this.document.problem();
    }

    get(project: string): AwsBinding | null {
        return this.document.load().bindings.get(project) ?? null;
    }

    all(): [string, AwsBinding][] {
        return [...this.document.load().bindings];
    }

    /** Stores the binding, or removes it for null. Throws the store's own refusal. */
    set(project: string, binding: AwsBinding | null): void {
        const { bindings, live, pins } = this.document.load();
        const before = bindings.get(project);
        const pinned = pins.get(project);
        // What was read of the account of the old binding is not the new binding's.
        live.delete(project);
        // Another account has other things: the pins stay only with the account.
        if (binding?.account !== before?.account) {
            pins.delete(project);
        }
        if (binding === null) {
            bindings.delete(project);
        } else {
            if (before === undefined && bindings.size >= BINDINGS_MAX) {
                throw new Error(`at most ${BINDINGS_MAX} projects can be bound`);
            }
            bindings.set(project, binding);
        }
        try {
            this.document.save();
        } catch (error) {
            // What is held is what the file holds: a write that failed changes neither.
            if (before === undefined) {
                bindings.delete(project);
            } else {
                bindings.set(project, before);
            }
            if (pinned !== undefined) {
                pins.set(project, pinned);
            }
            throw error;
        }
    }
}
