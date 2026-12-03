// The model list of the fixture daemon: `GET /models` and `POST /models/refresh`. About 300
// invented models in the order pi lists them (by provider, a gateway's vendors in turn, the
// `:suffix` variants and the aliases wherever the catalog has them), so the picker's groups,
// order and search have something to work on. The first refresh finds four more.
import type { ModelsRefreshResponse, ModelsResponse, ModelView } from "@spinner/protocol";

/** How long before the fixture started its list was read: the foot says `read 3 h ago`. */
const READ_BEFORE_MS = 3 * 60 * 60_000 + 60_000;

const NOTE = "pi could not refresh its model catalog "
    + "(exit 1: Error: the catalog site did not answer).";

interface Family {
    /** The id up to the tier: `claude-fable-5-1`. */
    stem: string;
    tiers: string[];
    window: number;
    reasoning: boolean;
}

const family = (stem: string, tiers: string[], window: number, reasoning = true): Family => ({
    stem, tiers, window, reasoning,
});

const SIZES = ["", "-mini", "-nano"];
const DATED = ["", "-2026-06-01", "-2026-10-15"];
const OPEN = ["-8b", "-70b", "-405b"];

const ANTHROPIC: Family[] = [
    family("claude-fable-5-1", [""], 1_000_000),
    family("claude-opus-5-5", ["", "-fast"], 1_000_000),
    family("claude-sonnet-5-5", [""], 1_000_000),
    family("claude-haiku-5", ["", "-20260801"], 200_000),
    family("claude-opus-4-7", DATED, 200_000),
    family("claude-sonnet-4-6", [""], 200_000),
];
const OPENAI: Family[] = [
    family("gpt-6", SIZES, 400_000),
    family("gpt-6-codex", ["", "-max"], 400_000),
    family("gpt-5.5", SIZES, 272_000),
    family("o5", ["", "-pro"], 200_000),
    family("gpt-4.1", ["", "-mini"], 128_000, false),
];
const GOOGLE: Family[] = [
    family("gemini-4-flash", ["", "-lite"], 1_048_576),
    family("gemini-4-pro", ["", "-preview"], 2_000_000),
    family("gemini-3.5-flash", ["", "-lite", "-8b"], 1_048_576, false),
    family("gemini-3-pro", [""], 1_048_576),
];
const MISTRAL: Family[] = [
    family("mistral-large", ["-2512", "-2607"], 262_144, false),
    family("codestral", ["-2601", "-2608"], 256_000, false),
    family("devstral", ["-small", "-medium"], 262_144, false),
];
const XAI: Family[] = [
    family("grok-5", ["", "-fast", "-mini"], 2_000_000),
    family("grok-code", ["-fast-3"], 256_000),
];
const GROQ: Family[] = [
    family("llama-5", OPEN, 131_072, false),
    family("qwen4-coder", ["-30b"], 262_144, false),
    family("gpt-oss", ["-20b", "-120b"], 131_072),
];

/** The gateway's vendors in the catalog's order, each with its families. */
const GATEWAY: [string, Family[]][] = [
    ["anthropic", [
        family("claude-fable-5.1", [""], 1_000_000),
        family("claude-opus-5.5", ["", "-fast"], 1_000_000),
        family("claude-sonnet-5.5", [""], 1_000_000),
        family("claude-haiku-5", [""], 200_000),
        family("claude-opus-4.7", DATED, 200_000),
        family("claude-sonnet-4.6", DATED, 200_000),
        family("claude-3.9-haiku", DATED, 200_000, false),
        family("claude-opus-4.5", DATED, 200_000),
        family("claude-sonnet-4.5", DATED, 1_000_000),
    ]],
    ["google", [
        family("gemini-4-neon", ["", "-lite", "-preview"], 1_048_576),
        family("gemini-4-pro", ["", "-preview"], 2_000_000),
        family("gemini-3.5-flash", ["", "-lite", "-8b"], 1_048_576, false),
        family("gemini-3-pro", DATED, 1_048_576),
        family("gemma-4", ["-4b-it", "-12b-it", "-27b-it"], 131_072, false),
        family("gemini-3-flash", ["", "-lite", "-image"], 1_048_576, false),
        family("gemma-4n", ["-e2b-it", "-e4b-it"], 32_768, false),
    ]],
    ["openai", [
        family("gpt-6", SIZES, 400_000),
        family("gpt-6-codex", ["", "-max"], 400_000),
        family("gpt-5.5", SIZES, 272_000),
        family("gpt-5", SIZES, 272_000),
        family("o5", ["", "-pro", "-mini"], 200_000),
        family("gpt-4.1", SIZES, 128_000, false),
        family("gpt-oss", ["-20b", "-120b"], 131_072),
        family("gpt-5.5-codex", ["", "-mini", "-max"], 400_000),
        family("gpt-5-chat", DATED, 128_000, false),
        family("o4", ["", "-pro", "-mini", "-mini-high", "-deep-research"], 200_000),
        family("gpt-4o", ["", "-mini", "-2026-02-20"], 128_000, false),
    ]],
    ["meta-llama", [
        family("llama-5", OPEN, 131_072, false),
        family("llama-4.1", OPEN, 131_072, false),
        family("llama-4", ["-scout", "-maverick"], 1_048_576, false),
        family("llama-guard-5", ["-8b", "-12b"], 131_072, false),
        family("llama-3.3", ["-8b-instruct", "-70b-instruct"], 131_072, false),
    ]],
    ["mistralai", [
        family("mistral-large", ["-2512", "-2607"], 262_144, false),
        family("mistral-medium-4", ["", "-2608"], 131_072, false),
        family("mistral-small-4", ["", "-24b"], 131_072, false),
        family("codestral", ["-2601", "-2608"], 256_000, false),
        family("devstral", ["-small", "-medium", "-large"], 262_144, false),
        family("magistral", ["-small", "-medium"], 131_072),
        family("ministral", ["-3b", "-8b", "-14b"], 131_072, false),
    ]],
    ["deepseek", [
        family("deepseek-v4", ["", "-terminus", "-exacto"], 163_840),
        family("deepseek-r2", ["", "-distill-70b"], 163_840),
        family("deepseek-chat-v3.5", ["", "-0915"], 163_840, false),
    ]],
    ["qwen", [
        family("qwen4", ["-max", "-plus", "-turbo"], 262_144),
        family("qwen4-coder", ["", "-plus", "-flash", "-30b"], 262_144, false),
        family("qwen3.5", ["-235b", "-72b", "-32b", "-14b"], 131_072),
        family("qwq", ["-48b", "-plus"], 131_072),
    ]],
    ["x-ai", [
        family("grok-5", ["", "-fast", "-mini"], 2_000_000),
        family("grok-code", ["-fast-2", "-fast-3"], 256_000),
        family("grok-4.5", ["", "-fast"], 256_000),
    ]],
    ["moonshotai", [
        family("kimi-k3", ["", "-0905", "-thinking"], 262_144),
        family("kimi-k2.5", ["", "-turbo"], 262_144),
    ]],
    ["z-ai", [
        family("glm-5", ["", "-air", "-flash", "-v"], 204_800),
        family("glm-4.8", ["", "-air", "-flash"], 204_800),
    ]],
    ["minimax", [
        family("minimax-m3", ["", "-her"], 204_800),
        family("minimax-m2.5", ["", "-lightning"], 204_800),
    ]],
    ["cohere", [
        family("command-a", ["", "-reasoning", "-vision"], 256_000, false),
        family("command-r8", ["", "-plus"], 128_000, false),
    ]],
    ["amazon", [
        family("nova-3", ["-pro", "-lite", "-micro", "-premier"], 1_000_000, false),
    ]],
    ["nvidia", [
        family("nemotron-4", ["-nano-12b", "-super-49b", "-ultra-253b"], 131_072),
    ]],
    ["microsoft", [
        family("phi-5", ["", "-mini", "-reasoning", "-multimodal"], 131_072),
        family("mai-ds-r2", [""], 163_840),
    ]],
    ["perplexity", [
        family("sonar", ["", "-pro", "-reasoning", "-reasoning-pro", "-deep-research"], 200_000),
    ]],
    ["inception", [
        family("mercury-2", ["", "-coder"], 128_000, false),
    ]],
    ["ai21", [
        family("jamba-2", ["-mini", "-large"], 256_000, false),
    ]],
    ["nousresearch", [
        family("hermes-5", OPEN, 131_072, false),
        family("deephermes-4", ["-llama-8b", "-mistral-24b"], 131_072),
    ]],
    ["thedrummer", [
        family("anubis-70b-v1.2", [""], 131_072, false),
        family("cydonia-24b-v4.3", [""], 131_072, false),
        family("skyfall-36b-v3", [""], 131_072, false),
    ]],
    ["arcee-ai", [
        family("virtuoso", ["-large", "-medium-v3"], 131_072, false),
        family("coder-large", [""], 32_768, false),
        family("maestro-reasoning", [""], 131_072),
    ]],
    ["liquid", [
        family("lfm-3", ["-1.2b", "-2.6b", "-8b-a1b"], 32_768, false),
    ]],
    ["baidu", [
        family("ernie-5", ["", "-turbo", "-thinking"], 128_000),
    ]],
    ["bytedance", [
        family("seed-2", ["-pro", "-flash", "-code"], 256_000),
    ]],
    ["tencent", [
        family("hunyuan-t2", ["", "-a13b-instruct"], 131_072),
    ]],
    ["stepfun", [
        family("step-4", ["", "-flash"], 262_144),
    ]],
    ["xiaomi", [
        family("mimo-v3", ["", "-flash", "-omni"], 262_144),
    ]],
    ["alibaba", [
        family("tongyi-deepresearch-45b", [""], 131_072),
        family("wan-3-chat", [""], 131_072, false),
    ]],
    ["ibm-granite", [
        family("granite-5", ["-micro", "-small", "-medium"], 131_072, false),
    ]],
    ["inflection", [
        family("inflection-4", ["-pi", "-productivity"], 8_000, false),
    ]],
    ["upstage", [
        family("solar-pro-3", ["", "-preview"], 128_000),
    ]],
    ["writer", [
        family("palmyra-x6", [""], 1_040_000, false),
    ]],
    ["morph", [
        family("morph-v4", ["-fast", "-large"], 262_144, false),
    ]],
    ["relace", [
        family("relace-apply-4", [""], 256_000, false),
        family("relace-search", [""], 256_000, false),
    ]],
    ["sao10k", [
        family("l4-euryale-70b", ["", "-v2.4"], 131_072, false),
        family("l4-lunaris-8b", [""], 8_192, false),
    ]],
    ["aion-labs", [
        family("aion-2.0", ["", "-mini"], 131_072),
        family("aion-rp-llama-4.1-8b", [""], 32_768, false),
    ]],
    ["allenai", [
        family("olmo-3", ["-7b-instruct", "-32b-think"], 65_536),
    ]],
    ["kwaipilot", [
        family("kat-coder", ["-pro", "-air"], 256_000, false),
    ]],
];

/** The gateway ids that also come as a variant, and the suffix each has. */
const VARIANTS: [string, string][] = [
    ["anthropic/claude-fable-5.1", ":batch"],
    ["anthropic/claude-opus-5.5", ":batch"],
    ["anthropic/claude-sonnet-5.5", ":batch"],
    ["anthropic/claude-sonnet-5.5", ":thinking"],
    ["google/gemini-4-neon", ":batch"],
    ["google/gemini-4-pro", ":batch"],
    ["google/gemma-4-27b-it", ":free"],
    ["openai/gpt-6", ":batch"],
    ["openai/gpt-6-mini", ":batch"],
    ["openai/gpt-oss-120b", ":free"],
    ["meta-llama/llama-5-70b", ":free"],
    ["meta-llama/llama-5-405b", ":free"],
    ["mistralai/devstral-small", ":free"],
    ["deepseek/deepseek-v4", ":free"],
    ["deepseek/deepseek-r2", ":free"],
    ["qwen/qwen4-coder", ":free"],
    ["qwen/qwen4-coder", ":exacto"],
    ["x-ai/grok-5-fast", ":free"],
    ["moonshotai/kimi-k3", ":free"],
    ["z-ai/glm-5-air", ":free"],
    ["nvidia/nemotron-4-nano-12b", ":free"],
    ["microsoft/mai-ds-r2", ":free"],
];

/** The aliases a gateway keeps for a vendor's newest model, with pi's name for each. */
const ALIASES: [string, string, number][] = [
    ["~anthropic/claude-opus-latest", "Claude Opus (latest)", 1_000_000],
    ["~anthropic/claude-sonnet-latest", "Claude Sonnet (latest)", 1_000_000],
    ["~google/gemini-pro-latest", "Gemini Pro (latest)", 2_000_000],
    ["~google/gemini-flash-latest", "Gemini Flash (latest)", 1_048_576],
    ["~openai/gpt-latest", "GPT (latest)", 400_000],
    ["~openai/gpt-mini-latest", "GPT Mini (latest)", 400_000],
    ["~moonshotai/kimi-latest", "Kimi (latest)", 262_144],
];

/** Names that say more than the id does; every other model is named after its id. */
const NAMES: Record<string, string> = {
    "openrouter/google/gemini-4-neon-preview": "Gemini 4 Neon (experimental)",
    "openrouter/mistralai/mistral-large-2512": "Mistral Large 3",
    "openrouter/mistralai/mistral-large-2607": "Mistral Large 3.1",
    "openrouter/openai/gpt-6-codex-max": "GPT-6 Codex Max (high effort)",
    "openrouter/cohere/command-a": "Command A (08-2026)",
    "openrouter/perplexity/sonar-deep-research": "Sonar Deep Research (slow)",
};

/** What the first refresh finds: `[provider, id, window]`. */
const FOUND: [string, string, number][] = [
    ["anthropic", "claude-fable-5-3", 1_000_000],
    ["openrouter", "anthropic/claude-fable-5.3", 1_000_000],
    ["openrouter", "google/gemini-4.5-neon", 1_048_576],
    ["openrouter", "google/gemini-4.5-neon:batch", 1_048_576],
];

/** `Claude Fable 5.1` of `claude-fable-5.1`: the name pi's catalog gives most models. */
function nameOf(id: string): string {
    const words = id.slice(id.lastIndexOf("/") + 1).split(":")[0]?.split("-") ?? [];
    return words.map((word) => word.slice(0, 1).toUpperCase() + word.slice(1)).join(" ");
}

function model(provider: string, id: string, window: number, reasoning: boolean): ModelView {
    const name = NAMES[`${provider}/${id}`] ?? nameOf(id);
    return { provider, id, name, contextWindow: window, reasoning };
}

function direct(provider: string, families: Family[]): ModelView[] {
    return families.flatMap((item) => item.tiers.map(
        (tier) => model(provider, `${item.stem}${tier}`, item.window, item.reasoning),
    ));
}

/** The gateway's block: each vendor's models, then its variants and aliases after them all. */
function gateway(): ModelView[] {
    const plain = GATEWAY.flatMap(([vendor, families]) => families.flatMap(
        (item) => item.tiers.map((tier) => model(
            "openrouter", `${vendor}/${item.stem}${tier}`, item.window, item.reasoning,
        )),
    ));
    const byId = new Map(plain.map((entry) => [entry.id, entry]));
    const variants = VARIANTS.map(([id, suffix]) => {
        const base = byId.get(id);
        const reasoning = base?.reasoning === true;
        return model("openrouter", `${id}${suffix}`, base?.contextWindow ?? 0, reasoning);
    });
    const aliases = ALIASES.map(([id, name, window]): ModelView => ({
        provider: "openrouter", id, name, contextWindow: window, reasoning: true,
    }));
    return [...aliases.slice(0, 2), ...plain, ...variants, ...aliases.slice(2)];
}

function initialModels(): ModelView[] {
    return [
        // The two the fixture always had; pi gives them no name and one no window.
        { provider: "anthropic", id: "claude-x", contextWindow: 2000, reasoning: true },
        ...direct("anthropic", ANTHROPIC),
        { provider: "openai", id: "gpt-y", contextWindow: 0, reasoning: false },
        ...direct("openai", OPENAI),
        ...direct("google", GOOGLE),
        ...direct("mistral", MISTRAL),
        ...direct("xai", XAI),
        ...direct("groq", GROQ),
        ...gateway(),
    ];
}

export class ModelsFixture {
    private models = initialModels();
    private readAt = new Date(Date.now() - READ_BEFORE_MS).toISOString();
    private found = false;

    list(): ModelsResponse {
        return { models: this.models, read_at: this.readAt };
    }

    /** The first refresh finds `FOUND`; `fail` is a pi that could not reach its catalog. */
    refresh(fail: boolean): ModelsRefreshResponse {
        if (fail) {
            return { ...this.list(), refreshed: false, note: NOTE };
        }
        if (!this.found) {
            this.found = true;
            this.models = [
                ...this.models,
                ...FOUND.map(([provider, id, window]) => model(provider, id, window, true)),
            ];
        }
        this.readAt = new Date().toISOString();
        return { ...this.list(), refreshed: true };
    }
}
