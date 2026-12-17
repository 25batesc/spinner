import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { keepMachinesInStep } from "./MachineMark.tsx";
import { loadUiPlugins } from "./plugin-loader.ts";
import { setUiPlugins } from "./plugins.ts";
import { textMenu } from "./ReplyOffer.tsx";
// These three come last, after every sheet a component brings, and their rules win a tie
// in that order. Only this file may import them: a component that imports one moves it
// ahead of the other two in the bundle (`sheet-order.test.ts`).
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
if (window.spinnerDesktop?.textMenu) {
    // A chat column handles its selections first. Other documents can also contain code.
    window.addEventListener("contextmenu", (event) => {
        if (event.target instanceof Element && event.target.closest(".term-pane")) {
            event.preventDefault();
            return;
        }
        textMenu(event);
    });
}
createRoot(root).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
