/**
 * Per-model request bodies.
 *
 * Adapters must send the object returned here and must not re-add sampling,
 * thinking-budget, prefill, or explicit-cache fields afterwards. Tests assert
 * the forbidden keys are absent from that object.
 */

export const GEMINI_4_ARGON = "gemini-4-argon";
export const GEMINI_4_CARBON = "gemini-4-carbon";
export const GEMINI_4_NEON = "gemini-4-neon";
export const GEMINI_4_HYDROGEN = "gemini-4-hydrogen";
/**
 * Gemini 4 Neon and Hydrogen accept thinking_level low | medium | high |
 * xhigh and default to high (ai.google.dev thinking docs, 1 Dec 2026).
 * API outputTokenLimit is 65,536 for both, so they reuse the Argon caps.
 */
const GEMINI_4_XHIGH_MODELS = new Set<string>([GEMINI_4_NEON, GEMINI_4_HYDROGEN]);

export function geminiSupportsXhigh(model: string): boolean {
  return GEMINI_4_XHIGH_MODELS.has(model);
}
/** Non-streaming REST cap, and the minimum cap Google tells callers to set. */
export const GEMINI_4_ARGON_MIN_OUTPUT_TOKENS = 32_768;
/** One streaming response cap. Still above the 32K floor. */
export const GEMINI_4_ARGON_STREAM_OUTPUT_TOKENS = 65_536;
/**
 * Gemini API `outputTokenLimit` for `gemini-4-carbon`. Thinking tokens count
 * against it. Argon's streaming cap (65536) is above this limit.
 */
export const GEMINI_4_CARBON_MAX_OUTPUT_TOKENS = 32_768;
/** generateContent migration note: at least 20 minutes per call. */
export const GEMINI_4_ARGON_TIMEOUT_MS = 20 * 60 * 1000;

export function usesGemini4RequestShape(model: string): boolean {
  return (
    model === GEMINI_4_ARGON ||
    model === GEMINI_4_CARBON ||
    GEMINI_4_XHIGH_MODELS.has(model)
  );
}

const CLAUDE_SAMPLING_REJECT_MODELS = new Set([
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
]);

const GEMINI_FORBIDDEN_KEYS = [
  "temperature",
  "topP",
  "top_p",
  "topK",
  "top_k",
  "candidateCount",
  "candidate_count",
  "cachedContent",
  "cached_content",
] as const;

export function geminiClientTimeoutMs(model: string): number | undefined {
  return usesGemini4RequestShape(model) ? GEMINI_4_ARGON_TIMEOUT_MS : undefined;
}

type GeminiThinkingConfig = {
  includeThoughts?: boolean;
  thinkingBudget?: number;
  thinkingLevel?: "low" | "medium" | "high" | "xhigh";
};

export type GeminiThinkingLevelName = NonNullable<
  GeminiThinkingConfig["thinkingLevel"]
>;

/**
 * Gemini generateContent config. Gemini 4 Argon and Carbon drop sampling
 * params and explicit cache handles, and replace thinking_budget with
 * thinking_level. Argon never sends a max output below 32,768. Carbon
 * clamps maxOutputTokens to 32,768. Carbon's thinking_level default is
 * high (not the API default of medium). High uses the full 32,768 cap so
 * thinking tokens, which count against maxOutputTokens, leave room for
 * the answer.
 */
export function buildGeminiRequestConfig(params: {
  model: string;
  streaming: boolean;
  systemInstruction?: string;
  tools?: unknown;
  enableThinking?: boolean;
  /**
   * Chat streaming already sends a thinking config. One-shot completion
   * does not, except for Gemini 4 Argon and Carbon, which must not send
   * thinking_budget. Carbon always sends thinking_level.
   */
  applyThinkingConfig?: boolean;
  /** Overrides the Gemini 4 thinking_level. Carbon defaults to high. */
  thinkingLevel?: GeminiThinkingLevelName;
  maxTokens?: number;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  const thinkingConfig: GeminiThinkingConfig = params.enableThinking
    ? { includeThoughts: true }
    : { thinkingBudget: 0 };

  const config: Record<string, unknown> = {
    ...(params.systemInstruction
      ? { systemInstruction: params.systemInstruction }
      : {}),
    ...(params.tools ? { tools: params.tools } : {}),
    ...(params.applyThinkingConfig ? { thinkingConfig } : {}),
    ...(params.extra ?? {}),
  };

  if (!usesGemini4RequestShape(params.model)) return config;

  for (const key of GEMINI_FORBIDDEN_KEYS) delete config[key];

  if (params.model === GEMINI_4_CARBON) {
    const thinkingLevel = params.thinkingLevel ?? "high";
    config.thinkingConfig = {
      includeThoughts: true,
      thinkingLevel,
    };
    const requested =
      typeof params.maxTokens === "number" && Number.isFinite(params.maxTokens)
        ? params.maxTokens
        : GEMINI_4_CARBON_MAX_OUTPUT_TOKENS;
    const floor =
      thinkingLevel === "high" ? GEMINI_4_CARBON_MAX_OUTPUT_TOKENS : 0;
    config.maxOutputTokens = Math.min(
      Math.max(requested, floor),
      GEMINI_4_CARBON_MAX_OUTPUT_TOKENS,
    );
    return config;
  }

  if (params.enableThinking || params.thinkingLevel) {
    const thinking: GeminiThinkingConfig = {
      ...((config.thinkingConfig as GeminiThinkingConfig | undefined) ?? {}),
    };
    delete thinking.thinkingBudget;
    thinking.includeThoughts = true;
    // Argon's API default is medium. Neon and Hydrogen default to high.
    thinking.thinkingLevel =
      params.thinkingLevel ??
      thinking.thinkingLevel ??
      (GEMINI_4_XHIGH_MODELS.has(params.model) ? "high" : "medium");
    config.thinkingConfig = thinking;
  } else {
    // thinking_budget is not sent. Omitting thinking_level leaves the API
    // default (medium on Argon, high on Neon and Hydrogen).
    delete config.thinkingConfig;
  }

  const cap = params.streaming
    ? GEMINI_4_ARGON_STREAM_OUTPUT_TOKENS
    : GEMINI_4_ARGON_MIN_OUTPUT_TOKENS;
  const requested = params.maxTokens ?? cap;
  config.maxOutputTokens = Math.min(
    Math.max(requested, GEMINI_4_ARGON_MIN_OUTPUT_TOKENS),
    cap,
  );
  return config;
}

export type ClaudeMessage = { role: string; content: unknown };

/**
 * Messages API body. Sonnet 5.5 and Haiku 5.5 return 400 for temperature,
 * top_p, top_k, thinking budgets, and a trailing assistant prefill.
 */
export function buildClaudeMessageParams<T extends ClaudeMessage>(input: {
  model: string;
  max_tokens: number;
  system?: string;
  messages: T[];
  tools?: unknown;
  enableThinking?: boolean;
  /** ask_mike effort. When set, adaptive thinking is on and this effort is sent. */
  effort?: "low" | "medium" | "high" | "max";
  temperature?: number;
  top_p?: number;
  top_k?: number;
  thinking?: Record<string, unknown>;
}): Record<string, unknown> {
  const thinkingOn = input.enableThinking === true || input.effort !== undefined;
  const thinking = thinkingOn
    ? { type: "adaptive", ...(input.thinking ?? {}) }
    : input.thinking;
  const effort = input.effort ?? (thinkingOn ? "high" : undefined);
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens: input.max_tokens,
    ...(input.system !== undefined ? { system: input.system } : {}),
    messages: input.messages,
    ...(input.tools ? { tools: input.tools } : {}),
    ...(thinking ? { thinking } : {}),
    ...(effort ? { output_config: { effort } } : {}),
  };
  if (input.temperature !== undefined) body.temperature = input.temperature;
  if (input.top_p !== undefined) body.top_p = input.top_p;
  if (input.top_k !== undefined) body.top_k = input.top_k;
  return sanitizeClaudeMessageParams(input.model, body);
}

export function sanitizeClaudeMessageParams(
  model: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (!CLAUDE_SAMPLING_REJECT_MODELS.has(model)) return body;
  const next: Record<string, unknown> = { ...body };
  delete next.temperature;
  delete next.top_p;
  delete next.top_k;
  delete next.budget_tokens;

  if (next.thinking && typeof next.thinking === "object") {
    const thinking = {
      ...(next.thinking as Record<string, unknown>),
    };
    delete thinking.budget_tokens;
    if (thinking.type === "enabled") {
      delete next.thinking;
    } else {
      next.thinking = thinking;
    }
  }

  if (Array.isArray(next.messages)) {
    const messages = [...(next.messages as ClaudeMessage[])];
    while (messages.length > 0 && messages[messages.length - 1]?.role === "assistant") {
      messages.pop();
    }
    next.messages = messages;
  }
  return next;
}

export function openAIPersistedReasoningContext(
  model: string,
): "all_turns" | undefined {
  if (
    model.startsWith("gpt-5.6") ||
    model === "gpt-6-astra" ||
    model === "gpt-6-sol" ||
    model === "gpt-6.1-sol"
  ) {
    return "all_turns";
  }
  return undefined;
}

/**
 * Responses API body. GPT-6.1 Sol and GPT-6.2 / GPT-6.3 Astra and GPT-6.2 Sol do not accept reasoning effort `none`
 * (use `low`) or `minimal`, and sampling / logprob fields 400 while reasoning
 * is on. GPT-6 Sol keeps its existing body, including `none`.
 */
export function buildOpenAIResponsesBody(params: {
  model: string;
  instructions?: string;
  input: unknown;
  tools?: unknown[];
  stream?: boolean;
  maxTokens: number;
  previousResponseId?: string;
  reasoningSummary?: boolean;
  reasoningEffort?: string;
  reasoningContext?: "auto" | "current_turn" | "all_turns";
  temperature?: number;
  top_p?: number;
  top_logprobs?: number;
  logprobs?: boolean;
  include?: string[];
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: params.model,
    instructions: params.instructions || undefined,
    input: params.input,
    tools: params.tools?.length ? params.tools : undefined,
    stream: params.stream,
    max_output_tokens: params.maxTokens,
    previous_response_id: params.previousResponseId,
    reasoning:
      params.reasoningSummary || params.reasoningEffort || params.reasoningContext
        ? {
            ...(params.reasoningSummary ? { summary: "auto" } : {}),
            ...(params.reasoningEffort ? { effort: params.reasoningEffort } : {}),
            ...(params.reasoningContext ? { context: params.reasoningContext } : {}),
          }
        : undefined,
  };
  if (params.temperature !== undefined) body.temperature = params.temperature;
  if (params.top_p !== undefined) body.top_p = params.top_p;
  if (params.top_logprobs !== undefined) body.top_logprobs = params.top_logprobs;
  if (params.logprobs !== undefined) body.logprobs = params.logprobs;
  if (params.include) body.include = params.include;
  return sanitizeGrok5BetaResponsesBody(
    params.model,
    sanitizeOpenAIResponsesBody(params.model, body),
  );
}

/**
 * Responses body for grok-5-beta.
 *
 * That id accepts reasoning.effort low, medium, high, and max. xhigh is
 * the grok-4.7 top value and is not a grok-5-beta value. Omitted effort
 * is max, matching the council seat. The Responses API returns
 * reasoning.encrypted_content for this model; the include list asks for
 * it explicitly.
 */
export function sanitizeGrok5BetaResponsesBody(
  model: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (model !== "grok-5-beta") return body;
  const next: Record<string, unknown> = { ...body };
  const reasoning =
    next.reasoning && typeof next.reasoning === "object"
      ? { ...(next.reasoning as Record<string, unknown>) }
      : {};
  const effort = reasoning.effort;
  if (
    effort === undefined ||
    effort === "xhigh" ||
    effort === "none" ||
    effort === "minimal"
  ) {
    reasoning.effort = "max";
  }
  next.reasoning = reasoning;
  const include = Array.isArray(next.include)
    ? (next.include as unknown[]).filter(
        (item) => item !== "reasoning.encrypted_content",
      )
    : [];
  include.push("reasoning.encrypted_content");
  next.include = include;
  return next;
}

const KIMI_OMITTED_KEYS = [
  "temperature",
  "top_p",
  "n",
  "presence_penalty",
  "frequency_penalty",
] as const;

/**
 * Moonshot chat-completions body. Kimi K3.1 Pro fixes sampling params and
 * tells callers to omit them. `reasoning_effort` is the K3 control
 * (`low` | `high` | `max`). Omit it to keep Moonshot's default (`max`).
 * `medium` is not a Moonshot value; callers map it before this function.
 * The completion cap is `max_completion_tokens` (default 131072, max
 * 1048576). Reasoning tokens count against that cap.
 */
export function buildKimiChatBody(params: {
  model: string;
  messages: unknown;
  maxTokens?: number;
  stream?: boolean;
  tools?: unknown;
  reasoningEffort?: "low" | "high" | "max";
  temperature?: number;
  top_p?: number;
  n?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    max_completion_tokens: params.maxTokens,
    stream: params.stream,
    ...(params.reasoningEffort
      ? { reasoning_effort: params.reasoningEffort }
      : {}),
    ...(params.tools ? { tools: params.tools } : {}),
  };
  if (params.temperature !== undefined) body.temperature = params.temperature;
  if (params.top_p !== undefined) body.top_p = params.top_p;
  if (params.n !== undefined) body.n = params.n;
  if (params.presence_penalty !== undefined) {
    body.presence_penalty = params.presence_penalty;
  }
  if (params.frequency_penalty !== undefined) {
    body.frequency_penalty = params.frequency_penalty;
  }
  if (params.model.startsWith("kimi-")) {
    for (const key of KIMI_OMITTED_KEYS) delete body[key];
  }
  for (const key of Object.keys(body)) {
    if (body[key] === undefined) delete body[key];
  }
  return body;
}

/**
 * Ids that reject sampling / logprob fields while reasoning is on and do not
 * accept reasoning effort `none` (or `minimal`). GPT-6.2 Astra and Sol share
 * GPT-6.1 Sol's migration notes (OpenAI "Using GPT-6.2" guide, 1 Dec 2026).
 * GPT-6.3 Astra uses that same body so a sampling field cannot 400 the new id.
 */
const OPENAI_STRICT_REASONING_MODELS = new Set([
  "gpt-6.1-sol",
  "gpt-6.3-astra",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
]);

export function sanitizeOpenAIResponsesBody(
  model: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (!OPENAI_STRICT_REASONING_MODELS.has(model)) return body;
  const next: Record<string, unknown> = { ...body };
  delete next.temperature;
  delete next.top_p;
  delete next.top_logprobs;
  delete next.logprobs;
  if (Array.isArray(next.include)) {
    const include = (next.include as unknown[]).filter(
      (item) => item !== "message.output_text.logprobs",
    );
    if (include.length) next.include = include;
    else delete next.include;
  }
  if (next.reasoning && typeof next.reasoning === "object") {
    const reasoning = { ...(next.reasoning as Record<string, unknown>) };
    if (reasoning.effort === "none" || reasoning.effort === "minimal") {
      reasoning.effort = "low";
    }
    next.reasoning = reasoning;
  }
  return next;
}
