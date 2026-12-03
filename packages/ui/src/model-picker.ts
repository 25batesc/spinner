// The model picker as data: the menu's groups and rows from pi's list, the search, the
// models he used last, the foot's line and the bound on drawn rows. `ModelPicker.tsx` draws
// the result with the picker menu (`PickerMenu.tsx`).
import type { ModelView } from "@spinner/protocol";

import type { PickerGroup, PickerList } from "./picker-menu.ts";
import { agoText } from "./state.ts";

/** The rows the menu draws at most; pi's catalog is about 300, a long one 2000. */
export const MODEL_ROWS_MAX = 400;

/** The models under `Recent` at most. */
export const RECENT_MAX = 5;

const RECENT_LABEL = "Recent";

/** The provider whose ids carry a vendor before the first `/`. */
const GATEWAY = "openrouter";

export interface ModelRow {
    /** Unique in the menu: a model stands under `Recent` and in its group. */
    key: string;
    /** `provider/id`, what a choice sets; "" for the row that names no model. */
    value: string;
    /** The id without what the group's label already says. */
    text: string;
    /** pi's display name when it adds something to `text`, else "". */
    name: string;
    /** `200k`, `1.0M`; "" when pi gives no window. */
    window: string;
    reasoning: boolean;
    /** Found by the refresh of this menu. */
    fresh: boolean;
    /** False for the current model when pi's list does not hold it. */
    listed: boolean;
}

/** A model some agent of a session runs, and when that session was last spoken to. */
export interface ModelUse {
    model: string;
    at: string;
}

export function modelValue(model: ModelView): string {
    return `${model.provider}/${model.id}`;
}

/** `anthropic`, or `openrouter · google` for a gateway id `google/…` or `~google/…`. */
export function groupLabel(model: ModelView): string {
    const slash = model.id.indexOf("/");
    if (model.provider !== GATEWAY || slash === -1) {
        return model.provider;
    }
    return `${model.provider} · ${model.id.slice(model.id.startsWith("~") ? 1 : 0, slash)}`;
}

/** `gemini-4-neon` of `google/gemini-4-neon` under `openrouter · google`; an alias keeps `~`. */
export function rowText(model: ModelView): string {
    if (groupLabel(model) === model.provider) {
        return model.id;
    }
    const rest = model.id.slice(model.id.indexOf("/") + 1);
    return model.id.startsWith("~") ? `~${rest}` : rest;
}

/** `1.0M`, `200k`, `850`; "" for 0, which is how pi says it does not know. */
export function windowText(tokens: number): string {
    if (tokens <= 0) {
        return "";
    }
    if (tokens >= 1_000_000) {
        return `${(tokens / 1_000_000).toFixed(1)}M`;
    }
    return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

/** `claude-x` of `claude-x:batch`: the model a `:suffix` variant is a variant of. */
function baseId(id: string): string {
    const colon = id.indexOf(":");
    return colon === -1 ? id : id.slice(0, colon);
}

const lettersOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * pi's name when it says more than the id does: `Gemini 4 Neon` beside `gemini-4-neon`, or
 * beside its `:batch` variant, says nothing new and is left out.
 */
export function nameText(model: ModelView): string {
    const name = model.name ?? "";
    const said = lettersOf(name);
    const ids = [rowText(model), model.id, baseId(rowText(model)), baseId(model.id)];
    return ids.some((id) => lettersOf(id) === said) ? "" : name;
}

function rowOf(model: ModelView, text: string, fresh: ReadonlySet<string>): ModelRow {
    const value = modelValue(model);
    return {
        key: value,
        value,
        text,
        name: nameText(model),
        window: windowText(model.contextWindow),
        reasoning: model.reasoning,
        fresh: fresh.has(value),
        listed: true,
    };
}

/**
 * One group in the menu's order: pi's, but a `:suffix` variant directly after its base
 * model, and the aliases (`~…`) after the plain ids.
 */
export function orderGroup(models: readonly ModelView[]): ModelView[] {
    const ids = new Set(models.map((model) => model.id));
    const variants = new Map<string, ModelView[]>();
    const heads: ModelView[] = [];
    for (const model of models) {
        const base = baseId(model.id);
        if (base !== model.id && ids.has(base)) {
            variants.set(base, [...(variants.get(base) ?? []), model]);
        } else {
            heads.push(model);
        }
    }
    const plain: ModelView[] = [];
    const aliases: ModelView[] = [];
    for (const head of heads) {
        const into = head.id.startsWith("~") ? aliases : plain;
        into.push(head, ...(variants.get(head.id) ?? []));
    }
    return [...plain, ...aliases];
}

/** Every model in its group; the groups in pi's order of first appearance. */
export function modelGroups(
    models: readonly ModelView[],
    fresh: ReadonlySet<string> = new Set(),
): PickerGroup<ModelRow>[] {
    const byLabel = new Map<string, ModelView[]>();
    for (const model of models) {
        const label = groupLabel(model);
        byLabel.set(label, [...(byLabel.get(label) ?? []), model]);
    }
    return [...byLabel].map(([label, group]) => ({
        label,
        rows: orderGroup(group).map((model) => rowOf(model, rowText(model), fresh)),
    }));
}

/**
 * True when every part of the search, split at spaces, occurs in `provider/id name`,
 * whatever its case: `gem neon` finds `openrouter/google/gemini-4-neon`.
 */
export function matchesSearch(model: ModelView, query: string): boolean {
    const hay = `${modelValue(model)} ${model.name ?? ""}`.toLowerCase();
    return query.toLowerCase().split(/\s+/).every((part) => hay.includes(part));
}

/** The part of a session's view that says which models it ran, and when. */
export interface ModelUseSource {
    summary: { session: {
        created: string;
        last_interaction?: string;
        agents: Record<string, { model: string }>;
    } };
}

/** The models of every session's agents; `default` names no model and is left out. */
export function modelUses(sessions: readonly [string, ModelUseSource][]): ModelUse[] {
    const uses: ModelUse[] = [];
    for (const [, view] of sessions) {
        const session = view.summary.session;
        const at = session.last_interaction ?? session.created;
        for (const agent of Object.values(session.agents)) {
            if (agent.model.includes("/")) {
                uses.push({ model: agent.model, at });
            }
        }
    }
    return uses;
}

/**
 * Up to `RECENT_MAX` models: the one chosen now first, then those of the sessions spoken to
 * last, each once. Only the current one may be a model the list does not hold.
 */
export function recentModels(
    current: string,
    uses: readonly ModelUse[],
    known: ReadonlySet<string>,
): string[] {
    const recent = current === "" ? [] : [current];
    const byTime = [...uses].sort((a, b) => b.at.localeCompare(a.at));
    for (const use of byTime) {
        if (recent.length >= RECENT_MAX) {
            break;
        }
        if (known.has(use.model) && !recent.includes(use.model)) {
            recent.push(use.model);
        }
    }
    return recent;
}

export interface ModelMenuInput {
    models: readonly ModelView[];
    /** The model chosen now, or "". */
    current: string;
    uses: readonly ModelUse[];
    fresh: ReadonlySet<string>;
    /** The row that names no model (`default model`), drawn first; null in the chat box. */
    none: string | null;
}

function recentGroup(input: ModelMenuInput): PickerGroup<ModelRow>[] {
    const byValue = new Map(input.models.map((model) => [modelValue(model), model]));
    const rows = recentModels(input.current, input.uses, new Set(byValue.keys())).map((value) => {
        const model = byValue.get(value);
        const row: ModelRow = model === undefined
            ? {
                key: value, value, text: value, name: "", window: "", reasoning: false,
                fresh: false, listed: false,
            }
            : rowOf(model, value, input.fresh);
        return { ...row, key: `recent ${value}` };
    });
    return rows.length === 0 ? [] : [{ label: RECENT_LABEL, rows }];
}

function noneGroup(none: string | null): PickerGroup<ModelRow>[] {
    if (none === null) {
        return [];
    }
    const row: ModelRow = {
        key: "none", value: "", text: none, name: "", window: "", reasoning: false,
        fresh: false, listed: true,
    };
    return [{ label: null, rows: [row] }];
}

/** The first `max` rows of the groups in their order, and how many rows are left out. */
export function boundGroups(
    groups: readonly PickerGroup<ModelRow>[],
    max: number = MODEL_ROWS_MAX,
): { shown: PickerGroup<ModelRow>[]; hidden: number } {
    const shown: PickerGroup<ModelRow>[] = [];
    let room = max;
    let hidden = 0;
    for (const group of groups) {
        const rows = group.rows.slice(0, room);
        room -= rows.length;
        hidden += group.rows.length - rows.length;
        if (rows.length > 0) {
            shown.push({ label: group.label, rows });
        }
    }
    return { shown, hidden };
}

/**
 * What the menu draws. Without a search: the row for no model, `Recent`, then every group.
 * With one: the groups as labels over their matches, or one line that says it missed.
 */
export function modelMenu(input: ModelMenuInput, query: string): PickerList<ModelRow> {
    const text = query.trim();
    if (text === "") {
        const all = [...noneGroup(input.none), ...recentGroup(input)];
        const { shown, hidden } = boundGroups([...all, ...modelGroups(input.models, input.fresh)]);
        return { groups: shown, notes: hidden === 0 ? [] : [moreLine(hidden)] };
    }
    const matches = input.models.filter((model) => matchesSearch(model, text));
    if (matches.length === 0) {
        return { groups: [], notes: [`No model matches “${text}”.`] };
    }
    const { shown, hidden } = boundGroups(modelGroups(matches, input.fresh));
    return { groups: shown, notes: hidden === 0 ? [] : [moreLine(hidden)] };
}

function moreLine(hidden: number): string {
    return `${hidden} more match. Type to find one.`;
}

/** What the last refresh of this menu did; null before one. */
export type RefreshOutcome =
    | { kind: "done"; added: number }
    | { kind: "note"; note: string };

export interface FootLine {
    text: string;
    warn: boolean;
}

/**
 * The foot's one line: `298 models · read 3 h ago`, after a refresh `302 models · +4 new`,
 * or why pi could not refresh, in the warn tone.
 */
export function footLine(
    count: number,
    readAt: string | null,
    outcome: RefreshOutcome | null,
    now: Date,
): FootLine {
    if (outcome?.kind === "note") {
        return { text: outcome.note, warn: true };
    }
    const read = agoText(readAt ?? undefined, now);
    if (read === null) {
        return { text: "not read yet", warn: false };
    }
    const models = `${count} model${count === 1 ? "" : "s"}`;
    if (outcome !== null && outcome.added > 0) {
        return { text: `${models} · +${outcome.added} new`, warn: false };
    }
    return { text: `${models} · read ${read}`, warn: false };
}

/** The ids of `after` that `before` did not hold. */
export function addedModels(
    before: readonly ModelView[],
    after: readonly ModelView[],
): Set<string> {
    const had = new Set(before.map(modelValue));
    return new Set(after.map(modelValue).filter((value) => !had.has(value)));
}
