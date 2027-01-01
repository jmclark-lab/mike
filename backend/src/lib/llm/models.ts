import type { Provider } from "./types";
import { isSponsorCiFencedModel } from "../sponsorCiMode";
import { isOrchestratorModelId, orchestratorWireModel } from "./orchestratorIds";

export { isOrchestratorModelId, orchestratorWireModel, ORCHESTRATOR_MODEL_PREFIX } from "./orchestratorIds";

// ---------------------------------------------------------------------------
// Canonical model IDs
// ---------------------------------------------------------------------------
// Main-chat tier (top-end) — user picks one of these per message.
export const CLAUDE_MAIN_MODELS = [
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-fable-5",
    "claude-opus-5-6",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-sonnet-5-6",
    "claude-sonnet-5-5",
    "claude-sonnet-4-6",
] as const;
export const GEMINI_MAIN_MODELS = [
    "gemini-helium",
    "gemini-4-neon",
    "gemini-4-argon",
    "gemini-4-carbon",
    "gemini-3.5-flash",
    "gemini-3.1-pro-preview",
    "gemini-3-flash-preview",
] as const;
export const OPENAI_MAIN_MODELS = [
    "gpt-6.3-astra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6-sol",
    "gpt-5.6-sol",
    "gpt-5.5",
    "gpt-5.4",
] as const;
// Retired 9 Oct 2026. Not in ALL_MODELS and not on any selectable path
// (resolveModel, the picker, the connector enum, or the chat chain).
// The ids stay so a stale LLM_MODEL / SAKANA_MODEL is dropped by
// isSakanaModelId instead of being sent to the retired API. The Sakana
// adapter stays for the same reason: chat rejects these ids before it
// runs, and deleting the adapter would leave that reject path untested.
export const FUGU_MAIN_MODELS = [
    "fugu-ultra-20260615",
    "fugu-20260615",
] as const;
export const GROK_MAIN_MODELS = ["grok-4.7"] as const;
// Official OpenAI-compat ids as of 2026-09-05 (V4 Flash + V4 Pro).
export const DEEPSEEK_MAIN_MODELS = [
    "deepseek-v4-flash",
    "deepseek-v4-pro",
] as const;
// Public alias and verified Moonshot chat-completions id are the same
// string: kimi-k3.1-pro. Selectable only while KIMI_K31_PRO_ENABLED is
// exactly "true" and MOONSHOT_API_KEY is set. Not a council seat and not
// on the unpinned chat chain.
export const MOONSHOT_MAIN_MODELS = ["kimi-k3.1-pro"] as const;
// NVIDIA Nemotron 3 Ultra. Selectable in chat and on ask_mike.
// Not a council seat. It is the last hop of the unpinned chat chain.
export const NVIDIA_MAIN_MODELS = ["nvidia/nemotron-3-ultra-550b-a55b"] as const;

// Default Sakana Fugu model.
export const DEFAULT_SAKANA_MODEL = "fugu-ultra-20260615";

// Mid-tier (used for tabular review) — user picks one in account settings.
// First entry is the current mid-tier pick. Later entries stay resolvable
// so a saved account preference still loads.
export const CLAUDE_MID_MODELS = ["claude-sonnet-5-6", "claude-sonnet-5-5"] as const;
// First entry is the current mid-tier pick. Later entries stay resolvable
// so a saved account preference still loads.
export const GEMINI_MID_MODELS = [
    "gemini-4-hydrogen",
    "gemini-3.5-flash",
    "gemini-3-flash-preview",
] as const;
export const OPENAI_MID_MODELS = ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-5.4"] as const;

// Low-tier (used for title generation, lightweight extractions) — user picks
// one in account settings.
export const CLAUDE_LOW_MODELS = ["claude-haiku-5-5"] as const;
/** Previous low-tier id. Kept resolvable so a saved account preference still loads. */
export const CLAUDE_LEGACY_LOW_MODELS = ["claude-haiku-4-5"] as const;
export const GEMINI_LOW_MODELS = ["gemini-3.1-flash-lite"] as const;
export const OPENAI_LOW_MODELS = ["gpt-5.4-lite"] as const;

/**
 * Unpinned chat primary. Julio's rule: the default chain only counts on a
 * model that is not Claude and not OpenAI. Pinned Claude and OpenAI ids
 * still resolve when the caller names them.
 */
export const DEFAULT_MAIN_MODEL = "gemini-4-carbon";
/** Unpinned chat tail, in order. No Claude and no OpenAI. */
export const DEFAULT_FALLBACK_MODELS = [
    "grok-4.7",
    "nvidia/nemotron-3-ultra-550b-a55b",
] as const;
export const DEFAULT_TITLE_MODEL = "gemini-3.1-flash-lite";
export const DEFAULT_TABULAR_MODEL = "gemini-3-flash-preview";

/**
 * Context windows for the January 2027 adds.
 * Claude product pages state a 1M window and do not print a second integer;
 * 1_000_000 is that 1M figure. Gemini Helium's model card prints 1,048,576.
 */
export const MODEL_CONTEXT_TOKENS = {
    "claude-opus-5-6": 1_000_000,
    "claude-sonnet-5-6": 1_000_000,
    "gemini-helium": 1_048_576,
} as const;

const ALL_MODELS = new Set<string>([
    ...CLAUDE_MAIN_MODELS,
    ...GEMINI_MAIN_MODELS,
    ...OPENAI_MAIN_MODELS,
    ...GROK_MAIN_MODELS,
    ...DEEPSEEK_MAIN_MODELS,
    ...MOONSHOT_MAIN_MODELS,
    ...NVIDIA_MAIN_MODELS,
    ...CLAUDE_MID_MODELS,
    ...GEMINI_MID_MODELS,
    ...OPENAI_MID_MODELS,
    ...CLAUDE_LOW_MODELS,
    ...CLAUDE_LEGACY_LOW_MODELS,
    ...GEMINI_LOW_MODELS,
    ...OPENAI_LOW_MODELS,
]);

// ---------------------------------------------------------------------------
// Provider inference
// ---------------------------------------------------------------------------

export function providerForModel(model: string): Provider {
    if (isOrchestratorModelId(model)) return "orchestrator";
    if (model.startsWith("claude")) return "claude";
    if (model.startsWith("gemini")) return "gemini";
    if (model.startsWith("gpt-")) return "openai";
    if (model.startsWith("fugu-")) return "sakana";
    if (model.startsWith("grok-")) return "xai";
    if (model.startsWith("deepseek-")) return "deepseek";
    if (model.startsWith("kimi-")) return "moonshot";
    if (model.startsWith("nvidia/")) return "nvidia";
    throw new Error(`Unknown model id: ${model}`);
}

/** Nemotron ids and the ask_mike aliases. Council selection must ignore these. */
export function isNvidiaModelId(model: string): boolean {
    const id = model.trim().toLowerCase();
    return (
        id === "nvidia" ||
        id === "nemotron" ||
        id.startsWith("nvidia/") ||
        id.startsWith("nemotron")
    );
}

/**
 * Off unless KIMI_K31_PRO_ENABLED is exactly "true" after trimming.
 * "1", "yes", "on", and "TRUE" stay off. The pin does not fall back.
 */
export function isKimiK31ProEnabled(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return env.KIMI_K31_PRO_ENABLED?.trim() === "true";
}

export function isKimiModelId(model: string): boolean {
    return model.trim().toLowerCase().startsWith("kimi-");
}

/**
 * Kimi ids are selectable only while their flag is on. Orchestrator ids only while ORCHESTRATOR_ENABLED is exactly
 * "true", a key is set, and the id is a pinned catalog id (never perplexity/auto). Every other id is selectable.
 * Orchestrator ids are never in ALL_MODELS, so resolveModel, account settings and the picker cannot select them;
 * they are reachable only by an operator naming one in LLM_MODEL / LLM_FALLBACK_MODEL.
 */
export function isSelectableModelId(
    model: string,
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    if (isKimiModelId(model)) return isKimiK31ProEnabled(env);
    if (isOrchestratorModelId(model)) {
        return (
            env.ORCHESTRATOR_ENABLED?.trim() === "true" &&
            Boolean((env.ORCHESTRATOR_API_KEY ?? env.PERPLEXITY_API_KEY)?.trim()) &&
            orchestratorWireModel(model) !== null
        );
    }
    return true;
}

export function assertKimiSelectable(
    model: string,
    env: NodeJS.ProcessEnv = process.env,
): void {
    if (!isKimiModelId(model)) return;
    const id = model.trim();
    if (!isKimiK31ProEnabled(env)) {
        throw new Error(
            `Kimi K3.1 Pro is switched off (${id}). Set KIMI_K31_PRO_ENABLED=true to pin it. The pin is rejected and does not fall back to another model.`,
        );
    }
    if (!env.MOONSHOT_API_KEY?.trim()) {
        throw new Error(
            `Kimi K3.1 Pro pin ${id} requires MOONSHOT_API_KEY. No Moonshot API key is configured, so the pin is rejected and does not fall back to another model.`,
        );
    }
}

/** True for retired Sakana Fugu ids. Chat and council must not call these. */
export function isSakanaModelId(model: string): boolean {
    return model.startsWith("fugu-");
}

export function resolveModel(
    id: string | null | undefined,
    fallback: string,
    env: NodeJS.ProcessEnv = process.env,
): string {
    if (
        id &&
        ALL_MODELS.has(id) &&
        !isSponsorCiFencedModel(id, env) &&
        isSelectableModelId(id, env)
    ) {
        return id;
    }
    if (isSponsorCiFencedModel(fallback, env) || !isSelectableModelId(fallback, env)) {
        return DEFAULT_MAIN_MODEL;
    }
    return fallback;
}
