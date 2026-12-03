// The script of the sign-in page, as one function that takes everything it uses: the page
// embeds its source (`run_login.toString()`) and calls it with the window, and a test calls
// it with a stand-in. It must not name anything outside its own body.

export interface LoginPageConfig {
    /** The app's login page, a path on this origin. */
    page: string;
    /** The app is signed in when the frame's path no longer starts with this. */
    left: string;
    /** Where the window goes after the sign-in. */
    next: string;
    fill: { into: string; value: string }[];
    submit: string;
    /** Where the one report is posted, a path on this origin. */
    report: string;
    /** The bounds, from `page.ts`: the poll, the pause before the fill, the whole wait. */
    poll_ms: number;
    settle_ms: number;
    total_ms: number;
    /** How long the window waits for the report before it moves on. */
    report_wait_ms: number;
}

export interface LoginElement {
    click(): void;
    dispatchEvent(event: object): boolean;
}

/** What the script reads of the frame that shows the app's login page. */
export interface LoginFrameWindow {
    location: { href: string; pathname: string };
    document: { querySelector(selector: string): LoginElement | null } | null;
    HTMLInputElement: { prototype: object };
    HTMLTextAreaElement: { prototype: object } & (new () => object);
    Event: new (type: string, init: { bubbles: boolean }) => object;
}

/** What the script uses of its own window. */
export interface LoginWindow {
    document: { getElementById(id: string): { contentWindow: LoginFrameWindow | null } | null };
    location: { replace(url: string): void };
    setTimeout(run: () => void, ms: number): unknown;
    fetch(
        url: string,
        init: { method: string; headers: Record<string, string>; body: string; keepalive: boolean },
    ): Promise<object>;
}

export function run_login(config: LoginPageConfig, win: LoginWindow): void {
    type Result = "signed-in" | "already" | "by-hand";
    type Found = { inputs: LoginElement[]; submit: LoginElement };
    const frame = win.document.getElementById("app");
    let state: "looking" | "settling" | "filled" | "submitted" = "looking";
    let settle_ticks = 0;
    let ticks_left = Math.ceil(config.total_ms / config.poll_ms);
    let finished = false;

    const finish = (result: Result, reason: string | null): void => {
        if (finished) {
            return;
        }
        finished = true;
        // By hand: the app's own login page, with nothing filled. Else where he was going.
        const target = result === "by-hand" ? config.page : config.next;
        let gone = false;
        const go = (): void => {
            if (!gone) {
                gone = true;
                win.location.replace(target);
            }
        };
        const body = JSON.stringify(reason === null ? { result } : { result, reason });
        const headers = { "content-type": "application/json" };
        win.fetch(config.report, { method: "POST", headers, body, keepalive: true }).then(go, go);
        win.setTimeout(go, config.report_wait_ms);
    };

    // Every input and the submit control, or null while one is missing. A selector the
    // browser cannot parse throws, which reads as missing.
    const find = (inner: LoginFrameWindow): Found | null => {
        try {
            const inputs: LoginElement[] = [];
            for (const entry of config.fill) {
                const input = inner.document?.querySelector(entry.into) ?? null;
                if (input === null) {
                    return null;
                }
                inputs.push(input);
            }
            const submit = inner.document?.querySelector(config.submit) ?? null;
            return submit === null ? null : { inputs, submit };
        } catch {
            return null;
        }
    };

    // A framework that owns an input (React) replaces the element's own `value` setter to
    // track what it wrote. The prototype's setter writes past that, and the events that
    // bubble make the framework read the new value into its state.
    const fill = (inner: LoginFrameWindow, found: Found): void => {
        found.inputs.forEach((input, index) => {
            const area = input instanceof inner.HTMLTextAreaElement;
            const kind = area ? inner.HTMLTextAreaElement : inner.HTMLInputElement;
            const setter = Object.getOwnPropertyDescriptor(kind.prototype, "value")?.set;
            setter?.call(input, config.fill[index]?.value ?? "");
            input.dispatchEvent(new inner.Event("input", { bubbles: true }));
            input.dispatchEvent(new inner.Event("change", { bubbles: true }));
        });
    };

    const step = (inner: LoginFrameWindow): void => {
        const found = find(inner);
        if (state === "looking" && found !== null) {
            state = "settling";
            settle_ticks = Math.ceil(config.settle_ms / config.poll_ms);
        } else if (state === "settling") {
            settle_ticks -= 1;
            if (found === null) {
                state = "looking";
            } else if (settle_ticks <= 0) {
                fill(inner, found);
                state = "filled";
            }
        } else if (state === "filled") {
            // One poll after the fill, so a framework has drawn the form with its new state.
            if (found === null) {
                state = "looking";
            } else {
                found.submit.click();
                state = "submitted";
            }
        }
    };

    const tick = (): void => {
        if (finished) {
            return;
        }
        let inner: LoginFrameWindow | null = null;
        let loaded = false;
        let left = false;
        try {
            inner = frame?.contentWindow ?? null;
            if (inner !== null) {
                loaded = inner.location.href !== "about:blank";
                left = loaded && !inner.location.pathname.startsWith(config.left);
            }
        } catch {
            // Another origin (a single sign-on) or a page that refuses to be framed.
            inner = null;
        }
        if (inner === null || inner.document === null) {
            finish("by-hand", "unreadable");
            return;
        }
        if (left) {
            // Before the submit the app left its login pages by itself: it was signed in.
            finish(state === "submitted" ? "signed-in" : "already", null);
            return;
        }
        if (loaded) {
            step(inner);
        }
        ticks_left -= 1;
        if (ticks_left <= 0) {
            finish("by-hand", state === "submitted" ? "stayed" : "no-form");
            return;
        }
        win.setTimeout(tick, config.poll_ms);
    };
    tick();
}
