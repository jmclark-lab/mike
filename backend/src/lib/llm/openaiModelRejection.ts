/**
 * GPT-6.3 Astra is the newest OpenAI id Mike calls. If the API rejects that
 * id, the same call continues on GPT-6.2 Astra. Timeouts, rate limits, and
 * empty answers stay on 6.3 and do not substitute.
 */

export const OPENAI_FLAGSHIP_MODEL = "gpt-6.3-astra";
export const OPENAI_FLAGSHIP_FALLBACK_MODEL = "gpt-6.2-astra";

export function openAIFlagshipFallback(model: string): string | null {
  return model === OPENAI_FLAGSHIP_MODEL ? OPENAI_FLAGSHIP_FALLBACK_MODEL : null;
}

/**
 * True when the provider refused the model id (unknown, missing, or no
 * access). Other failures stay on the requested id.
 */
export function isOpenAIModelRejected(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  if (msg.includes("model_not_found")) return true;
  if (msg.includes("does not exist")) return true;
  if (msg.includes("do not have access")) return true;
  if (msg.includes("don't have access")) return true;
  if (msg.includes("invalid model")) return true;
  if (msg.includes("unknown model")) return true;
  if (/\bmodel\b/.test(msg) && (msg.includes("not found") || msg.includes("not_found"))) {
    return true;
  }
  return /request failed \(404\)/.test(msg);
}

/**
 * Insert gpt-6.2-astra immediately after a rejected gpt-6.3-astra hop.
 * Returns the inserted id, or null when this error is not that rejection.
 */
export function insertOpenAIFlagshipFallback(
  chain: string[],
  index: number,
  err: unknown,
): string | null {
  const model = chain[index];
  const fallback = model ? openAIFlagshipFallback(model) : null;
  if (!fallback || chain.includes(fallback) || !isOpenAIModelRejected(err)) return null;
  chain.splice(index + 1, 0, fallback);
  return fallback;
}
