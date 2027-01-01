# Mike — Backend

Node.js / Express / TypeScript backend for the Mike legal AI platform.

## Local development

```bash
cd backend
cp .env.example .env   # fill in provider keys — SAKANA_API_KEY is not required
npm install
npm run dev
```

The server starts on `http://localhost:3001` by default.

---

## LLM routing

Streaming chat with no pin defaults to `gemini-4-carbon` → `grok-4.7` → `nvidia/nemotron-3-ultra-550b-a55b`. That chain has no Claude and no OpenAI hop. An explicit `LLM_MODEL`, `LLM_FALLBACK_MODEL`, or ask_mike `model` pin can still name Claude or OpenAI. The legal council is four seats: Fable 5.2, GPT-6 Astra, `gemini-4-neon`, and Grok 4.7 (`grok-5-beta` only when `GROK_5_BETA_ENABLED=true` and xAI lists that id). Opus 5.6 is the judge and is not a voting seat. Minimum quorum defaults to 4.

`SAKANA_API_KEY` is optional. The process does not exit when it is missing, and council/chat do not call Sakana. DeepSeek is not offered in the model picker.

`SPONSOR_CI_MODE=1` fences Sakana, DeepSeek, and Kimi from the council, the judge, and the default chain even when an API key is set. The one exception is an explicit chat or connector pin of `kimi-k3.1-pro` when `KIMI_K31_PRO_ENABLED` is exactly `true` and `MOONSHOT_API_KEY` is set. That pin is not a council seat, the judge, or a chain hop. The mode keeps the council seats on the frontier ids above and applies the export attribution gate to plain-text and other downloads as well as Word and PDF. There is no per-organisation settings column. In production (`NODE_ENV=production`) an unset flag stays on; turning it off requires an explicit `0`/`false`/`off`/`no` plus `SPONSOR_CI_CHANGE_CONTROL_NOTE`. `GET /healthz` echoes `sponsorCiMode`. See `docs/OPERATIONS.md` §14.

Assistant messages store `provider_metadata` for the model that actually answered. Abort/error rows that never reached a provider use `unknown`.
