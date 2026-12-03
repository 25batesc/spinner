// `GET /models` and `POST /models/refresh`: the models pi can run, asked from a short-lived
// `pi --mode rpc --no-session`. pi's answer is `get_available_models` in
// `@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-types.d.ts` (a `Model` of pi-ai); only
// the fields the picker shows are kept. The list is read again when it is older than
// `MODELS_FRESH_MS`, and on a refresh, which first has pi refresh its own catalog with
// `pi update --models`.
import { spawn } from "node:child_process";
import type { ModelsRefreshResponse, ModelsResponse, ModelView } from "@spinner/protocol";
import { spawn_pi } from "./pi-rpc.js";

/** Upper bound on models listed; pi's catalog is a few hundred entries. */
const MODELS_MAX = 2_000;

export async function fetch_models(pi: string, cwd: string): Promise<ModelView[]> {
    const process_ = await spawn_pi({
        pi,
        cwd,
        session_dir: cwd,
        session_id: "spinner-models",
        extra_args: ["--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates"],
    });
    try {
        const response = await process_.send({ type: "get_available_models" });
        return models_of(response.data);
    } finally {
        await process_.stop();
    }
}

/** Pure: pi's `{ models: Model[] }` into `ModelView[]`. Entries without an id are dropped. */
export function models_of(data: unknown): ModelView[] {
    if (typeof data !== "object" || data === null || !("models" in data)) {
        return [];
    }
    const list = (data as { models: unknown }).models;
    if (!Array.isArray(list)) {
        return [];
    }
    const models: ModelView[] = [];
    for (const entry of list.slice(0, MODELS_MAX)) {
        if (typeof entry !== "object" || entry === null) {
            continue;
        }
        const record = entry as Record<string, unknown>;
        if (typeof record["id"] !== "string" || typeof record["provider"] !== "string") {
            continue;
        }
        const model: ModelView = {
            provider: record["provider"],
            id: record["id"],
            contextWindow: number_or_zero(record["contextWindow"]),
            reasoning: record["reasoning"] === true,
        };
        if (typeof record["name"] === "string" && record["name"] !== "") {
            model.name = record["name"];
        }
        models.push(model);
    }
    return models;
}

function number_or_zero(value: unknown): number {
    return typeof value === "number" ? value : 0;
}

/** How long `pi update --models` may run before it is killed. */
export const PI_UPDATE_MS_MAX = 60_000;

/** Upper bound on the output kept of `pi update`; only its last line is quoted. */
const PI_UPDATE_OUTPUT_CHARS_MAX = 4_000;

/** Upper bound on the part of pi's last line a note quotes. */
const PI_UPDATE_REASON_CHARS_MAX = 160;

/** How one `pi update` call ended: its exit code and output, or null when it was killed. */
interface PiUpdateRun {
    code: number | null;
    output: string;
}

/** Runs `pi update <args>` to its end, or kills it at the bound. Rejects when it cannot start. */
function run_pi_update(
    pi: string,
    cwd: string,
    args: string[],
    bound_ms: number,
): Promise<PiUpdateRun | null> {
    return new Promise((resolve, reject) => {
        const child = spawn(pi, ["update", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const keep = (chunk: Buffer): void => {
            output = (output + chunk.toString("utf8")).slice(-PI_UPDATE_OUTPUT_CHARS_MAX);
        };
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        let killed = false;
        const timer = setTimeout(() => {
            killed = true;
            child.kill("SIGKILL");
        }, bound_ms);
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve(killed ? null : { code, output });
        });
    });
}

/**
 * Has pi refresh its own model catalog. Answers null when pi did, else one sentence that
 * says why not. An older pi has no `--models` and would update itself and every package
 * instead, so the flag is looked up in `pi update --help` before the command runs.
 */
export async function update_pi_models(
    pi: string,
    cwd: string,
    bound_ms: number = PI_UPDATE_MS_MAX,
): Promise<string | null> {
    const seconds = Math.round(bound_ms / 1000);
    const late = `pi did not refresh its model catalog within ${seconds} s.`;
    const help = await run_pi_update(pi, cwd, ["--help"], bound_ms);
    if (help === null) {
        return late;
    }
    if (!help.output.includes("--models")) {
        return "This pi cannot refresh its model catalog (it has no `pi update --models`).";
    }
    const run = await run_pi_update(pi, cwd, ["--models"], bound_ms);
    if (run === null) {
        return late;
    }
    if (run.code !== 0) {
        const last = run.output.trim().split("\n").at(-1)?.trim() ?? "";
        const reason = last === "" ? "" : `: ${last.slice(0, PI_UPDATE_REASON_CHARS_MAX)}`;
        return `pi could not refresh its model catalog (exit ${run.code}${reason}).`;
    }
    return null;
}

/** After a failed read, the list is asked again only after this long, not on every call. */
export const MODELS_RETRY_MS = 5 * 60_000;

/** A list older than this is read again in the background on the next `GET /models`. */
export const MODELS_FRESH_MS = 6 * 60 * 60_000;

export interface ModelCatalogOptions {
    /** Called after every read that succeeded, so the views can show the windows. */
    on_loaded?: () => void;
    log?: (line: string) => void;
    now?: () => number;
    /** `update_pi_models`: null when pi refreshed its catalog, else why it did not. */
    update?: () => Promise<string | null>;
}

function reason_of(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The model list, with a synchronous context window lookup for the session view (dogfood
 * #45). `window_of` never waits: before the list is loaded it starts one read in the
 * background and answers null. One read runs at a time. A failed read keeps the list that
 * was there and its time, and is asked again only after `MODELS_RETRY_MS`.
 */
export class ModelCatalog {
    private cached: ModelView[] | null = null;
    private read_ms: number | null = null;
    private loading: Promise<ModelView[]> | null = null;
    private refreshing: Promise<ModelsRefreshResponse> | null = null;
    private failed_at: number | null = null;
    private windows = new Map<string, number>();
    private readonly now: () => number;

    constructor(
        private readonly fetch_list: () => Promise<ModelView[]>,
        private readonly options: ModelCatalogOptions = {},
    ) {
        this.now = options.now ?? (() => Date.now());
    }

    /**
     * `GET /models`: the list and when it was read. Concurrent callers share one read; a
     * stale list is answered at once and starts one read behind the answer.
     */
    async current(): Promise<ModelsResponse> {
        if (this.cached === null) {
            await this.read();
        } else if (this.stale() && this.loading === null && !this.backing_off()) {
            this.read().catch((error: unknown) => this.log_failure(error));
        }
        return this.answer();
    }

    /**
     * `POST /models/refresh`: pi refreshes its catalog, then the list is read again. A
     * second call while one runs joins it. A pi that could not refresh is a note, not a
     * failure; only a daemon with no list at all rejects.
     */
    refresh(): Promise<ModelsRefreshResponse> {
        this.refreshing ??= this.run_refresh().finally(() => {
            this.refreshing = null;
        });
        return this.refreshing;
    }

    private async run_refresh(): Promise<ModelsRefreshResponse> {
        const update = this.options.update ?? (() => Promise.resolve(null));
        let note = await update().catch(
            (error: unknown) => `pi did not run (${reason_of(error)}).`,
        );
        // A read that began before pi's catalog changed would answer the old list.
        await this.loading?.catch(() => undefined);
        try {
            await this.read();
        } catch (error) {
            if (this.cached === null) {
                throw error;
            }
            note = `${note ?? ""} The list could not be read again (${reason_of(error)}).`.trim();
        }
        const { models, read_at } = this.answer();
        const said = note === null ? "refreshed" : `not refreshed (${note})`;
        this.options.log?.(`models: ${said}, ${models.length} models`);
        if (note === null) {
            return { models, read_at, refreshed: true };
        }
        return { models, read_at, refreshed: false, note };
    }

    private answer(): ModelsResponse {
        return {
            models: this.cached ?? [],
            read_at: this.read_ms === null ? null : new Date(this.read_ms).toISOString(),
        };
    }

    private stale(): boolean {
        return this.read_ms !== null && this.now() - this.read_ms >= MODELS_FRESH_MS;
    }

    private backing_off(): boolean {
        return this.failed_at !== null && this.now() - this.failed_at < MODELS_RETRY_MS;
    }

    private log_failure(error: unknown): void {
        this.options.log?.(`models: the list did not load (${reason_of(error)})`);
    }

    /** One read of pi's list; concurrent callers share it. */
    private read(): Promise<ModelView[]> {
        // `pi()` throws before it returns a promise when pi is not on PATH. A session view
        // calls `window_of` and must not 500; that failure is the same as a rejected read.
        this.loading ??= this.start_fetch().then(
            (models) => {
                this.loading = null;
                this.failed_at = null;
                this.cached = models;
                this.read_ms = this.now();
                const windows = new Map<string, number>();
                for (const model of models) {
                    if (model.contextWindow > 0) {
                        windows.set(`${model.provider}/${model.id}`, model.contextWindow);
                    }
                }
                this.windows = windows;
                this.options.on_loaded?.();
                return models;
            },
            (error: unknown) => {
                this.loading = null;
                this.failed_at = this.now();
                throw error;
            },
        );
        return this.loading;
    }

    /** Starts one fetch. A throw from `fetch_list` becomes a rejection, like a failed spawn. */
    private start_fetch(): Promise<ModelView[]> {
        try {
            return Promise.resolve(this.fetch_list());
        } catch (error) {
            return Promise.reject(error);
        }
    }

    /** The window of `provider/id` in tokens, or null while unknown. Never waits. */
    window_of(model: string): number | null {
        if (this.cached !== null) {
            return this.windows.get(model) ?? null;
        }
        if (this.loading === null && !this.backing_off()) {
            this.read().catch((error: unknown) => this.log_failure(error));
        }
        return null;
    }
}
