import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { keepMachinesInStep } from "./MachineMark.tsx";
import { loadUiPlugins } from "./plugin-loader.ts";
import { setUiPlugins } from "./plugins.ts";
import "./styles.css";
import "./ui.css";
import "./session-chrome.css";

const root = document.getElementById("root");
if (root === null) {
    throw new Error("index.html has no #root element.");
}
// The plugins register before the first render: the dock reads the saved layout then, and
// a panel it does not know is dropped from the tree.
const loaded = await loadUiPlugins();
setUiPlugins(loaded.plugins, loaded.defaultOn);
keepMachinesInStep(document);
createRoot(root).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
