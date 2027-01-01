/**
 * xAI Grok provider adapter.
 *
 * Grok is OpenAI-compatible at https://api.x.ai/v1 (Chat Completions and
 * Responses). Mike reuses the Responses adapter with this base URL. Grok is
 * selectable in chat (second hop of the unpinned chain) and is the fourth
 * legal-council seat (`grok-4.7`, or `grok-5-beta` when
 * `GROK_5_BETA_ENABLED=true` and `/v1/models` lists it). grok-4.7 omitted
 * effort sends reasoning.effort xhigh. grok-5-beta uses max, not xhigh.
 */

import {
    completeOpenAIText,
    streamOpenAI,
    type OpenAICompatibleClient,
} from "./openai";
import type { AskEffort, ReasoningEffort, StreamChatParams, StreamChatResult } from "./types";
import { xaiMaxOutputTokens, xaiReasoningEffort } from "./effort";
import { isOpenAIModelRejected } from "./openaiModelRejection";

/** Council xAI seat when GROK_5_BETA_ENABLED is not exactly "true". */
export const GROK_47_MODEL = "grok-4.7";
/**
 * Enterprise beta. Not selectable. The council uses it only while
 * GROK_5_BETA_ENABLED is exactly "true" and GET /v1/models lists it.
 */
export const GROK_5_BETA_MODEL = "grok-5-beta";
export const GROK_5_BETA_ENABLED_ENV = "GROK_5_BETA_ENABLED";

export const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

export function xaiApiKey(override?: string | null): string {
    const key = override?.trim() || process.env.XAI_API_KEY?.trim() || "";
    if (!key) {
        throw new Error(
            "xAI API key is not configured. Set XAI_API_KEY or add a user xAI key.",
        );
    }
    return key;
}

export function xaiBaseUrl(): string {
    return (process.env.XAI_BASE_URL?.trim() || DEFAULT_XAI_BASE_URL).replace(
        /\/$/,
        "",
    );
}

/**
 * Off unless GROK_5_BETA_ENABLED is exactly "true" after trimming.
 * "1", "yes", "on", and "TRUE" stay off.
 */
export function isGrok5BetaEnabled(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return env[GROK_5_BETA_ENABLED_ENV]?.trim() === "true";
}

/** True when an xAI error means the model id is missing or not enabled for this key. */
export function isXaiModelMissing(err: unknown): boolean {
    return isOpenAIModelRejected(err);
}

type XaiModelListPayload = { data?: Array<{ id?: string }> };

export function xaiModelIsListed(payload: unknown, model: string): boolean {
    if (!payload || typeof payload !== "object") return false;
    const data = (payload as XaiModelListPayload).data;
    if (!Array.isArray(data)) return false;
    return data.some((row) => row?.id === model);
}

/**
 * GET {XAI_BASE_URL}/models. A missing key, a non-200, or a transport
 * error means the id is unavailable. Callers fall back; this does not throw.
 */
export async function xaiListsModel(
    model: string,
    options?: {
        fetchFn?: typeof fetch;
        apiKey?: string | null;
        env?: NodeJS.ProcessEnv;
    },
): Promise<boolean> {
    const env = options?.env ?? process.env;
    const key =
        options?.apiKey?.trim() ||
        env.XAI_API_KEY?.trim() ||
        "";
    if (!key) return false;
    const base = (env.XAI_BASE_URL?.trim() || DEFAULT_XAI_BASE_URL).replace(/\/$/, "");
    const fetchFn = options?.fetchFn ?? globalThis.fetch;
    try {
        const response = await fetchFn(`${base}/models`, {
            headers: { Authorization: `Bearer ${key}` },
        });
        if (!response.ok) return false;
        return xaiModelIsListed(await response.json(), model);
    } catch {
        return false;
    }
}

export function xaiClient(override?: string | null): OpenAICompatibleClient {
    return {
        provider: "xai",
        baseUrl: xaiBaseUrl(),
        apiKey: xaiApiKey(override),
    };
}

export async function streamXai(
    params: StreamChatParams,
): Promise<StreamChatResult> {
    const result = await streamOpenAI(params, xaiClient(params.apiKeys?.xai));
    return {
        ...result,
        providerMetadata: {
            provider_name: "xai",
            model_name: params.model,
            ...(result.providerMetadata?.provider_response_id
                ? { provider_response_id: result.providerMetadata.provider_response_id }
                : {}),
        },
    };
}

export async function completeXaiText(params: {
    model: string;
    systemPrompt?: string;
    user: string;
    maxTokens?: number;
    apiKeys?: { xai?: string | null };
    reasoningEffort?: ReasoningEffort;
    effort?: AskEffort;
}): Promise<string> {
    const reasoningEffort =
        params.reasoningEffort ?? xaiReasoningEffort(params.model, params.effort);
    return completeOpenAIText(
        {
            ...params,
            reasoningEffort,
            maxTokens: xaiMaxOutputTokens(
                params.model,
                reasoningEffort,
                params.maxTokens,
            ),
        },
        xaiClient(params.apiKeys?.xai),
    );
}
