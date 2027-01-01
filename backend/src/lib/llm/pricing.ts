/**
 * Published token prices for models this repo can select.
 *
 * Rates are USD per 1M tokens and come from the provider's pricing page.
 * Gemini 4 Argon and Carbon changed rate on 2026-12-01. Other entries are the
 * base (short-context) rate; see `note` when a model has a second band.
 * Verified against ai.google.dev/gemini-api/docs/pricing and
 * platform.openai.com/docs/pricing on 2026-12-01. gpt-6.3-astra (released
 * 2026-12-11) uses the same short-context rate as gpt-6.2-astra.
 * January 2027 adds were checked on 2027-01-01 against the Anthropic
 * Opus and Sonnet product pages and the Gemini Helium model card.
 */

export type TokenPrice = {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  /** Inclusive UTC date (YYYY-MM-DD). Omit when the rate has no start. */
  effectiveFrom?: string;
  /** Inclusive UTC date (YYYY-MM-DD). Omit when the rate has no scheduled end. */
  effectiveUntil?: string;
  note?: string;
};

export const MODEL_TOKEN_PRICES: Record<string, readonly TokenPrice[]> = {
  "claude-fable-5-2": [
    {
      inputUsdPerMillion: 8,
      outputUsdPerMillion: 40,
      note: "Cache reads 0.025x per Anthropic Fable family pricing.",
    },
  ],
  "claude-opus-5-6": [
    {
      inputUsdPerMillion: 4,
      outputUsdPerMillion: 20,
      note: "1M-token context. Same per-token price as Opus 5.5. Cache reads $0.20 / 1M. https://www.anthropic.com/claude/opus",
    },
  ],
  "claude-sonnet-5-6": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      note: "1M-token context. Same per-token price as Sonnet 5.5. https://www.anthropic.com/claude/sonnet",
    },
  ],
  "gemini-4-argon": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      effectiveUntil: "2026-11-30",
      note: "Introductory rate through November 30, 2026. Implicit cache only.",
    },
    {
      inputUsdPerMillion: 4,
      outputUsdPerMillion: 20,
      effectiveFrom: "2026-12-01",
      note: "Standard rate from December 1, 2026. Implicit cache only.",
    },
  ],
  "gemini-4-carbon": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      effectiveUntil: "2026-11-30",
      note: "Introductory rate through November 30, 2026. Implicit cache only.",
    },
    {
      inputUsdPerMillion: 4,
      outputUsdPerMillion: 20,
      effectiveFrom: "2026-12-01",
      note: "Standard rate from December 1, 2026. Implicit cache only.",
    },
  ],
  "gemini-4-neon": [
    {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      note: "Paid tier, output includes thinking tokens. Context cache $0.15 / 1M, implicit only.",
    },
  ],
  "gemini-4-hydrogen": [
    {
      inputUsdPerMillion: 1.5,
      outputUsdPerMillion: 7.5,
      note: "Paid tier, output includes thinking tokens. Context cache $0.075 / 1M, implicit only.",
    },
  ],
  "gemini-helium": [
    {
      inputUsdPerMillion: 1.5,
      outputUsdPerMillion: 7.5,
      note: "Paid tier, output includes thinking tokens. Unified context window 1,048,576. Thinking levels minimal, low, medium, high (default), xhigh. Context cache $0.075 / 1M, implicit only. https://ai.google.dev/gemini-api/docs/models/gemini-helium",
    },
  ],
  "gpt-6.3-astra": [
    {
      inputUsdPerMillion: 8,
      outputUsdPerMillion: 40,
      note: "Same published short-context rate as gpt-6.2-astra ($8 input / $40 output per 1M), released 2026-12-11.",
    },
  ],
  "gpt-6.2-astra": [
    {
      inputUsdPerMillion: 8,
      outputUsdPerMillion: 40,
      note: "Standard short-context rate. Cached input is $0.40 / 1M. Requests over 272K input tokens cost 2x input and 1.5x output ($16 / $60) for the full request.",
    },
  ],
  "gpt-6.2-sol": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      note: "Standard short-context rate. Cached input is $0.10 / 1M. Requests over 272K input tokens cost $4 / $15 for the full request.",
    },
  ],
  "gpt-6.1-terra": [
    {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 5,
      note: "Standard short-context rate from the OpenAI pricing page (not in the 1 Dec brief). Cached input is $0.05 / 1M. Requests over 272K input tokens cost $2 / $7.50.",
    },
  ],
  "gpt-6.1-sol": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      note: "Standard text rate. Cached input is $0.10 / 1M. Requests over 272K input tokens are priced higher for the full request.",
    },
  ],
  "claude-sonnet-5-5": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
    },
  ],
  "claude-haiku-5-5": [
    {
      inputUsdPerMillion: 0.1,
      outputUsdPerMillion: 0.5,
      note: "Prompts up to 100,000 tokens. Above that, input is $0.50 and output is $2.50 per 1M tokens.",
    },
  ],
  "kimi-k3.1-pro": [
    {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 10,
      note: "International list price on platform.moonshot.ai. Cache hit is $0.20 / 1M and cache write is $2 / 1M. Pin-only; no key is wired in this repo.",
    },
  ],
};

function utcDay(on: Date): string {
  return on.toISOString().slice(0, 10);
}

/** Rate in effect on `on`. Null when this repo has no published price for the id. */
export function tokenPriceForModel(
  model: string,
  on: Date = new Date(),
): TokenPrice | null {
  const rates = MODEL_TOKEN_PRICES[model];
  if (!rates?.length) return null;
  const day = utcDay(on);
  return (
    rates.find((rate) => {
      if (rate.effectiveFrom && day < rate.effectiveFrom) return false;
      if (rate.effectiveUntil && day > rate.effectiveUntil) return false;
      return true;
    }) ?? null
  );
}
