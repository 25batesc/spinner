// Goal: a session with no project that has a stack spec of its own is named as its owner in
// the Services panel and the title bar, in the one phrase the docs use; a session of a
// project, and one with no stack spec at all, are not, and the last has nothing to spin up.
// Method: the pure rules on the fixture's sessions.
import { describe, expect, it } from "vitest";

import { initialSessions, initialWorkSessions, OWN_STACK_DIR } from "../fixture/data.ts";
import { lacksProject } from "./NoProject.tsx";
import { listRow } from "./session-list.ts";
import {
    OWN_STACK_SPEC, lacksStackSpec, ownsStackSpec, spinUpTitle, stackOwnerLine, stackUpTitle,
} from "./stack-owner.ts";

function fixtureView(dir: string) {
    const found = [...initialSessions(), ...initialWorkSessions()]
        .find((entry) => entry.summary.dir === dir);
    if (found === undefined) {
        throw new Error(`the fixture has no session ${dir}`);
    }
    return found;
}

describe("the owner of a session's stack spec", () => {
    it("is the session when it has no project and a stack spec of its own", () => {
        const own = fixtureView(OWN_STACK_DIR);
        expect(own.summary.session.project).toBeUndefined();
        expect(ownsStackSpec(own)).toBe(true);
        expect(OWN_STACK_SPEC).toBe("the session's own stack spec");
        expect(stackOwnerLine(own)).toBe(
            "Runs from the session's own stack spec, in artifacts/.",
        );
        expect(spinUpTitle(own)).toBe(
            "Spin up the stack of the session's own stack spec on this machine.",
        );
        expect(stackUpTitle(own)).toBe("stack up, from the session's own stack spec");
        // Its previews show: the card that offers a project is for a session with neither.
        expect(lacksProject(own)).toBe(false);
        // Its row says `stack up`, as the row of a project's stack does.
        const item = { dir: OWN_STACK_DIR, view: own, archived: false };
        expect(listRow(item, new Date(), {}).stack).toBe("up");
    });

    it("is not named for a project's stack, nor for a session with no stack spec", () => {
        const project = fixtureView("s17-refund-flow");
        expect(ownsStackSpec(project)).toBe(false);
        expect(stackOwnerLine(project)).toBeNull();
        expect(spinUpTitle(project)).toBe("Spin up this session's stack on this machine.");
        expect(stackUpTitle(project)).toBe("stack up");
        const neither = fixtureView("s210-csv-export");
        expect(ownsStackSpec(neither)).toBe(false);
        expect(stackOwnerLine(neither)).toBeNull();
        expect(lacksProject(neither)).toBe(true);
        expect(ownsStackSpec(undefined)).toBe(false);
    });

    it("has nothing to spin up with no stack spec, and the tooltip names both ways", () => {
        const neither = fixtureView("s210-csv-export");
        expect(lacksStackSpec(neither)).toBe(true);
        expect(spinUpTitle(neither)).toBe(
            "Nothing to spin up: this session has no stack spec. Ask in the chat for a " +
                "stack spec of the session's own, or attach a project.",
        );
        // A stack that is down has a stack spec; so has the session's own, and a project's.
        expect(lacksStackSpec(fixtureView("s001-bootstrap"))).toBe(false);
        expect(lacksStackSpec(fixtureView(OWN_STACK_DIR))).toBe(false);
        expect(lacksStackSpec(fixtureView("s17-refund-flow"))).toBe(false);
        expect(lacksStackSpec(undefined)).toBe(false);
    });
});
