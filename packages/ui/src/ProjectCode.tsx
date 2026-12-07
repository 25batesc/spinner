// The project's main checkout, on the project's page (the operator, 2026-12-07, asked
// whether he wants the project's main checkout on the project's page: "yes"). It is the
// tree and the reader of the Library's `Code` root (`SessionCode.tsx`) on another root: the
// primary checkout of a repo as it is on disk on this machine, read-only. The head says
// the branch and the commit, so it is never taken for a session's work. No comment is made
// here: a comment goes to an agent of a session. Where a live session of the project has
// the repo, one line links the same file in that session's Library.
import { useMemo, useRef, useState } from "react";

import type { CodeTarget } from "./code-view.ts";
import { checkoutLead, projectCodeHash, sessionLinks, type LiveSession } from "./project-code.ts";
import { fetchProjectCode, projectCodeBase, useLoaded } from "./remote.ts";
import { SessionCode } from "./SessionCode.tsx";

import "./session-files.css";

export interface ProjectCodeProps {
    name: string;
    /** The place the address names. */
    target: CodeTarget;
    /** The live sessions: the ones of this project are where a change is asked for. */
    sessions: readonly LiveSession[];
    /** He moved to another place of the checkout: the address follows. */
    onTarget: (target: CodeTarget) => void;
    /** Back to the project's page. */
    onClose: () => void;
}

export function ProjectCode(props: ProjectCodeProps) {
    const { name, target, sessions } = props;
    const [refresh, setRefresh] = useState(0);
    const loaded = useLoaded(`${name}#project-code#${refresh}`, (signal) =>
        fetchProjectCode(name, signal));
    const repos = loaded.value?.repos;
    const cloned = useMemo(
        () => (repos ?? []).filter((repo) => repo.cloned).map((repo) => repo.key),
        [repos],
    );
    // Each move of the address is one ask of the view, as a link into a session's code is.
    const asks = useRef(0);
    const hash = projectCodeHash(name, target);
    const asked = useMemo(() => {
        asks.current += 1;
        return { ...target, seq: asks.current };
    }, [hash]);
    const foot = (shown: CodeTarget) => {
        const links = shown.kind === "file" ? sessionLinks(sessions, name, shown) : [];
        if (links.length === 0) {
            return null;
        }
        return (
            <p className="sf-facts cv-ask">
                To ask for a change, open this file in a session:
                {links.map((link, index) => (
                    <span key={link.dir}>
                        {index === 0 ? " " : ", "}
                        <a href={link.href}>{link.title}</a>
                    </span>
                ))}
            </p>
        );
    };
    return (
        <section className="pane cv-page" aria-label={`Code of ${name}`}>
            <div className="sf">
                <SessionCode
                    base={projectCodeBase(name)}
                    session={null}
                    repos={cloned.includes(target.repo) ? cloned : [target.repo]}
                    vscode={loaded.value?.vscode === true}
                    target={asked}
                    state=""
                    backLabel={`Back to ${name}`}
                    lead={(repo) => checkoutLead(repos?.find((item) => item.key === repo))}
                    foot={foot}
                    onClose={props.onClose}
                    onTarget={props.onTarget}
                    onRefresh={() => setRefresh((old) => old + 1)}
                />
            </div>
        </section>
    );
}
