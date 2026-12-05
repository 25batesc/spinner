// The plugin's section of a project's page, drawn by the base after `This machine` while
// the plugin is on. The base hands it the project's name and summary. It reads the
// plugin's own project route and changes it with a button; nothing here is about a session.
// `Wave` starts the plugin's job, which asks the operator: the base draws that approval on
// this page, and the section's `Review` only brings him to it.
import { useEffect, useState } from "react";

import {
    pluginProjectDelete, pluginProjectGet, pluginProjectPost, reviewApproval,
    type UiProjectSectionProps,
} from "@spinner/ui/plugin-kit";

import { HELLO_ID, project_hello } from "../protocol/hello.ts";
import "./hello.css";
import { greetingOf } from "./hello.ts";

export function HelloProject({ name, summary, approvals = [] }: UiProjectSectionProps) {
    // The first paint is from the summary, which `project_summary` answered; the route
    // then says the line, and a press of the button answers the new state.
    const [greeted, setGreeted] = useState(project_hello(summary.plugins?.[HELLO_ID]).greeted);
    const [line, setLine] = useState("");
    const [error, setError] = useState<string | null>(null);
    const show = (body: Awaited<ReturnType<typeof pluginProjectGet>>) => {
        const greeting = greetingOf(body);
        if (greeting !== null) {
            setLine(greeting.line);
            setGreeted(greeting.greeted);
        }
    };
    const failed = (failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure));
    };
    useEffect(() => {
        const abort = new AbortController();
        pluginProjectGet(HELLO_ID, name, "greeting", abort.signal).then(show, (failure) => {
            if (!abort.signal.aborted) {
                failed(failure);
            }
        });
        return () => abort.abort();
    }, [name]);
    const toggle = () => {
        setError(null);
        const call = greeted
            ? pluginProjectDelete(HELLO_ID, name, "greeting")
            : pluginProjectPost(HELLO_ID, name, "greeting", {});
        call.then(show, failed);
    };
    const waiting = approvals[0];
    // An approval that was answered leaves the list; the route then says what it changed.
    useEffect(() => {
        if (waiting === undefined) {
            pluginProjectGet(HELLO_ID, name, "greeting").then(show, failed);
        }
    }, [waiting?.id]);
    const wave = () => {
        setError(null);
        pluginProjectPost(HELLO_ID, name, "wave", {}).catch(failed);
    };
    return (
        <section className="hub-section" aria-label="Hello">
            <h3 className="ui-label">Hello</h3>
            <p className="hello-project">
                <span>{greeted ? line : "Not said yet."}</span>
                <button type="button" className="ui-btn" onClick={toggle}>
                    {greeted ? "Take it back" : "Say hello"}
                </button>
                {waiting === undefined
                    ? <button type="button" className="ui-btn" onClick={wave}>Wave</button>
                    : (
                        <button
                            type="button"
                            className="ui-btn"
                            onClick={() => reviewApproval(waiting.id)}
                        >
                            Review
                        </button>
                    )}
            </p>
            {error !== null && <p className="hello-error">{error}</p>}
        </section>
    );
}
