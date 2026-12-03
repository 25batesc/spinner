// Goal: the script of the sign-in page ends each way it can, within its bounds, and fills an
// input a framework owns. Method: `run_login` on a stand-in for the window and the frame,
// with a clock the test steps; the real browser run is the proof script's work.
import { describe, expect, it } from "vitest";
import { run_login, type LoginFrameWindow, type LoginPageConfig } from "./page-script.js";

const config: LoginPageConfig = {
    page: "/auth/signIn",
    left: "/auth",
    next: "/orders?tab=open",
    fill: [
        { into: "#email", value: "dev@acme.example" },
        { into: "#password", value: "hunter2" },
    ],
    submit: "#go",
    report: "/__spinner/login/t/done",
    poll_ms: 100,
    settle_ms: 400,
    total_ms: 20_000,
    report_wait_ms: 1_500,
};

class InputProto {
    stored = "";
    events: string[] = [];
    // The setter every input shares: what `el.value = x` reaches on a plain page.
    set value(text: string) {
        this.stored = text;
    }
    get value(): string {
        return this.stored;
    }
    click(): void {}
    dispatchEvent(event: object): boolean {
        this.events.push("type" in event ? String(event.type) : "");
        return true;
    }
}

class AreaProto extends InputProto {}

/** An input a framework owns: its own `value` setter swallows a write, as React's does. */
function owned_input(): InputProto {
    const input = new InputProto();
    Object.defineProperty(input, "value", { set: () => {}, get: () => input.stored });
    return input;
}

interface World {
    frame: LoginFrameWindow;
    elements: Record<string, InputProto>;
    went: string[];
    reports: string[];
    clicks: number;
    advance(ms: number): void;
}

function world(path: string): World {
    const timers: { at: number; run: () => void }[] = [];
    let now = 0;
    const elements: Record<string, InputProto> = {};
    const frame: LoginFrameWindow = {
        location: { href: `http://web.s001.localhost${path}`, pathname: path },
        document: { querySelector: (selector) => elements[selector] ?? null },
        HTMLInputElement: InputProto,
        HTMLTextAreaElement: AreaProto,
        Event: class {
            constructor(readonly type: string, readonly init: { bubbles: boolean }) {}
        },
    };
    const made: World = {
        frame,
        elements,
        went: [],
        reports: [],
        clicks: 0,
        advance(ms) {
            const until = now + ms;
            for (let ran = 0; ran < 10_000; ran += 1) {
                const ready = timers.filter((timer) => timer.at <= until);
                const due = ready.sort((a, b) => a.at - b.at)[0];
                if (due === undefined) {
                    break;
                }
                timers.splice(timers.indexOf(due), 1);
                now = due.at;
                due.run();
            }
            now = until;
        },
    };
    run_login(config, {
        document: { getElementById: () => ({ contentWindow: frame }) },
        location: { replace: (url) => made.went.push(url) },
        setTimeout: (run, ms) => timers.push({ at: now + ms, run }),
        fetch: (_url, init) => {
            made.reports.push(init.body);
            // Never settles: the window must move on by its own bound.
            return new Promise(() => {});
        },
    });
    return made;
}

function form(made: World): void {
    made.elements["#email"] = owned_input();
    made.elements["#password"] = owned_input();
    const button = new InputProto();
    button.click = () => {
        made.clicks += 1;
    };
    made.elements["#go"] = button;
}

describe("run_login", () => {
    it("goes to next at once when the app left its login pages by itself", () => {
        const made = world("/auth/signIn");
        made.advance(250);
        made.frame.location.pathname = "/";
        made.advance(100);
        expect(made.reports).toEqual(['{"result":"already"}']);
        expect(made.went).toEqual([]);
        made.advance(config.report_wait_ms);
        expect(made.went).toEqual(["/orders?tab=open"]);
    });

    it("fills past a framework's own setter, sends both events, presses, and waits", () => {
        const made = world("/auth/signIn");
        made.advance(200);
        form(made);
        made.advance(300);
        expect(made.elements["#email"]?.stored).toBe("");
        made.advance(300);
        expect(made.elements["#email"]?.stored).toBe("dev@acme.example");
        expect(made.elements["#password"]?.stored).toBe("hunter2");
        expect(made.elements["#email"]?.events).toEqual(["input", "change"]);
        made.advance(100);
        expect(made.clicks).toBe(1);
        expect(made.reports).toEqual([]);
        made.frame.location.pathname = "/dashboard";
        made.advance(100);
        expect(made.reports).toEqual(['{"result":"signed-in"}']);
        made.advance(config.report_wait_ms);
        expect(made.went).toEqual(["/orders?tab=open"]);
        expect(made.clicks).toBe(1);
    });

    it("does not fill an app that leaves during the pause before the fill", () => {
        const made = world("/auth/signIn");
        form(made);
        made.advance(200);
        made.frame.location.pathname = "/";
        made.advance(400);
        expect(made.elements["#email"]?.stored).toBe("");
        expect(made.reports).toEqual(['{"result":"already"}']);
    });

    it("leaves it to the person when the form never shows, after the whole wait", () => {
        const made = world("/auth/signIn");
        made.advance(config.total_ms - 200);
        expect(made.reports).toEqual([]);
        made.advance(200);
        expect(made.reports).toEqual(['{"result":"by-hand","reason":"no-form"}']);
        made.advance(config.report_wait_ms);
        expect(made.went).toEqual(["/auth/signIn"]);
    });

    it("leaves it to the person when the app stays on its login pages after the submit", () => {
        const made = world("/auth/signIn");
        form(made);
        made.frame.location.pathname = "/auth/second-factor";
        made.advance(config.total_ms);
        expect(made.clicks).toBe(1);
        expect(made.reports).toEqual(['{"result":"by-hand","reason":"stayed"}']);
    });

    it("leaves it to the person when the frame cannot be read", () => {
        const made = world("/auth/signIn");
        Object.defineProperty(made.frame, "location", {
            get: () => {
                throw new Error("cross-origin");
            },
        });
        made.advance(100);
        expect(made.reports).toEqual(['{"result":"by-hand","reason":"unreadable"}']);
    });

    it("names nothing outside its own body, so its source runs alone", () => {
        const source = run_login.toString();
        const alone = new Function("config", "win", `(${source})(config, win);`);
        const went: string[] = [];
        alone(
            { ...config, total_ms: 100 },
            {
                document: { getElementById: () => null },
                location: { replace: (url: string) => went.push(url) },
                setTimeout: () => 0,
                fetch: () => Promise.resolve({}),
            },
        );
        expect(went).toEqual([]);
    });
});
