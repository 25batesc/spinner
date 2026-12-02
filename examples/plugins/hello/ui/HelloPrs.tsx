// The plugin's section at the top of the PRs panel: one quiet line about the open session.
// A section that has nothing to say returns null, and the panel shows no gap for it.
import type { SessionView } from "@spinner/protocol";

import "./hello.css";
import { countLine } from "./hello.ts";

export function HelloPrs({ view }: { view: SessionView }) {
    const line = countLine(view);
    return line === null ? null : <p className="hello-count">{line}</p>;
}
