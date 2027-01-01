# Mike — Operations Runbook

Operational reference for the bioaccess® **Mike Legal AI** platform. Covers topology, deploy flow, rollback, auth/security, observability, and the gotchas learned in production.

_Last updated: 2026-09-23._

---

## 1. Topology

| Component | What / where |
|-----------|--------------|
| **Backend API** | Node/Express (TypeScript). Railway project **`loyal-acceptance`**. Repo `jmclark-lab/mike` (`/backend`). Prod URL `https://loyal-acceptance-production-26b4.up.railway.app`. |
| **Frontend** | In `/frontend`. Uses Supabase **only for auth** (no direct DB table reads — all data via the backend API). |
| **Database + auth** | Supabase. Prod project **`mike-legal`** (ref `xpyuygerppzdzgvqpwdj`). Staging project **`mike-legal-staging`** (ref `jogvoukazkjvvghhkgql`). |
| **MCP connectors** | Cloudflare Workers (account `4a6ee759ca55f608f82c2cbd2c12d4e2`): **`mike-assistant`** (`ask_mike`/`get_mike_answer`) and **`fugu-assistant`** (`ask_fugu`/`ask_fugu_ultra`/`get_fugu_answer`). Source version-controlled in `/connectors`. |
| **LLM providers** | Anthropic (Fable 5.1 primary, Opus 5.6 judge, plus older Opus/Sonnet/Haiku picks), OpenAI (GPT-6 Astra default; Sol selectable), Gemini, xAI Grok 4.7. DeepSeek adapter remains but is hidden from the CI-facing picker. Sakana is not on council or the chat chain. |

## 2. Environments & branches

- **Production** — Railway env `production` in `loyal-acceptance`, deploys from **`main`**. Uses the `mike-legal` Supabase project.
- **Staging** — Railway env `staging`, deploys from **`staging`** branch. Uses the **isolated** `mike-legal-staging` Supabase project. Staging URL `https://loyal-acceptance-staging.up.railway.app`. Test user `staging@bioaccessla.com`.
- **Guardrail:** staging must never point at the prod Supabase project. When forking a Railway env, variables are copied — you MUST override `SUPABASE_URL` **and** `SUPABASE_SECRET_KEY` together (see Gotchas).

## 3. Deploy flow

1. Branch off `main`, open a pull request, and require **CI** before merge. CI typechecks, runs backend and connector tests, and blocks high-severity production dependency advisories.
2. Push the accepted commit to **`staging`**. With Railway's **Wait for CI** setting enabled, staging deploys only after GitHub checks pass; the staging smoke test then polls `/healthz` until it reports `status:ok` on that commit.
3. Open a PR **`staging → main`**; CI typechecks it.
4. Merge to **`main`** → Railway auto-deploys production.

**Backend (Railway)** uses `/backend/railway.toml` and a checked-in Dockerfile. The config selects the Docker builder, `/healthz`, bounded restart behavior, and graceful overlap/draining. The service's Railway config-file path must be `/backend/railway.toml`.

**Connectors (Cloudflare)** deploy separately: from `/connectors/<worker>/`, run `wrangler deploy --keep-vars` (preserves dashboard vars; secrets always retained). Migrations/KV/cron are declared in each `wrangler.toml`.

**How changes get pushed (no GitHub write via MCP):** the Cowork GitHub connector is read-only. Deploy backend via the `gh`-authenticated CLI on the Mac (`git push`); deploy connectors via `wrangler`.

## 4. LLM routing

- **Default chain (streaming chat, no pin):** `gemini-4-carbon` → `grok-4.7` → `nvidia/nemotron-3-ultra-550b-a55b`. No Claude and no OpenAI hop. The ids are the code default, so unset `LLM_MODEL` / `LLM_FALLBACK_MODEL` needs no Railway change. If either variable is already set to the old Claude/OpenAI chain, that override still wins until it is cleared. Fugu / any Sakana model is **not** in the chain. `fugu-` ids named in `LLM_MODEL` or `LLM_FALLBACK_MODEL` are dropped. An explicit pin or env override may still name Claude or OpenAI.
- **Overrides:** `LLM_MODEL` replaces the primary. `LLM_FALLBACK_MODEL` replaces the tail (comma-separated model ids, tried in order). These are the only env vars that compose the chat chain. Stream chat uses `resolveModelChain()` / `LLM_MODEL`, not ModelToggle. `SAKANA_MODEL` does not compose the chain.
- **`LLM_PROVIDER` is not a routing lever.** It does not select the primary or add hops.
- **Empty responses count as failures** and advance the chain (root cause of the original outage: a model returned empty without throwing).
- **Health-aware routing:** a model that returns empty/errors goes on an exponential-backoff cooldown (60s → cap 15min, +jitter, reset on success) and is deprioritised — never removed. In-memory/per-process (resets on deploy).
- **Completions** (chat titles, tabular): `completeText` uses the caller's requested (cheap) model as primary with the chain as fallback. `invokeComplete` routes Claude/Gemini/OpenAI/xAI/DeepSeek/Moonshot. Sakana ids throw before any network call. DeepSeek and Kimi are not added to `resolveModelChain()` and are not council seats.
- **DeepSeek:** adapter remains (`DEEPSEEK_API_KEY`, optional `DEEPSEEK_BASE_URL`, default `https://api.deepseek.com`). It is fenced out of the CI-facing model picker and account model dropdowns. Not a council seat. With `SPONSOR_CI_MODE=1` it also cannot be selected by id or used as a chat, council, or judge model.
- **Kimi K3.1 Pro:** selectable pin `kimi-k3.1-pro`. The verified Moonshot id is the same string. Mike calls the international OpenAI-compatible API at `https://api.moonshot.ai/v1` (`platform.moonshot.ai` / `platform.kimi.ai`). The China console (`platform.kimi.com`) uses `https://api.moonshot.cn/v1` and a different key; Mike does not call it. The pin is off unless `KIMI_K31_PRO_ENABLED` is exactly `true` (not `1`, `yes`, `on`, or `TRUE`) and `MOONSHOT_API_KEY` is set. A pin that fails either check is rejected and does not fall back. It is not on the unpinned chain and not a council seat, even when the flag is on. `LLM_MODEL` / `LLM_FALLBACK_MODEL` cannot add it. Under Sponsor-CI, an explicit chat or connector pin of this id is allowed only when that flag is exactly `true` and `MOONSHOT_API_KEY` is set. Every other `kimi-` id stays refused, and this id stays off the council, the judge, and the default and fallback chain. Context window is 1,048,576 tokens. `max_completion_tokens` defaults to 131,072 and can be set up to 1,048,576. International list price is $2 / 1M input tokens and $10 / 1M output tokens (cache hit $0.20 / 1M, cache write $2 / 1M). Thinking is always on. `reasoning_effort` is `low`, `high`, or `max` (API default `max`); Mike maps `medium` to `high`. Stream `reasoning_content` is a reasoning delta and is not part of the connector answer.
- **Sponsor-CI mode:** see §14. In production (`NODE_ENV=production`, which `backend/Dockerfile` sets) a missing flag stays on. Outside production it is off unless `SPONSOR_CI_MODE=1`. It fences Sakana, DeepSeek, and Kimi. The only Kimi exception is an explicit chat or connector pin of `kimi-k3.1-pro` when `KIMI_K31_PRO_ENABLED` is exactly `true` and `MOONSHOT_API_KEY` is set; that pin is not a council seat, the judge, or a chain hop. The unpinned chat chain stays `gemini-4-carbon` → `grok-4.7` → Nemotron. Sponsor-CI does not put Claude or OpenAI back on that chain. An explicit `LLM_MODEL`, `LLM_FALLBACK_MODEL`, or ask_mike pin may still name a frontier Claude or OpenAI id. Council and judge stay on their locked seats.
- **Legal council:** four provider-diverse seats always fan out — Fable 5.1 (`claude-fable-5-1`), GPT-6.3 Astra (`gpt-6.3-astra` with `xhigh` reasoning), Gemini 4 Neon (`gemini-4-neon`), and Grok 4.7 (`grok-4.7`). Sakana is not a seat. Each original model is retried up to `COUNCIL_MEMBER_MAX_ATTEMPTS` (default 3) without substitution, except when OpenAI rejects `gpt-6.3-astra`: that seat continues on `gpt-6.2-astra` and the result names that model, and when `grok-5-beta` is missing: that seat continues on `grok-4.7`. Other failures stay on the original id. Quorum is `respondedCount >= COUNCIL_MIN_QUORUM` (default **4**, clamp 1–4; per-call `min_quorum` overrides). The Opus 5.6 judge (`COUNCIL_JUDGE=claude-opus-5-6`, default `COUNCIL_JUDGE_MAX_TOKENS=16000`) is never a voting seat and is never invoked below min quorum. If some seats fail but min quorum is met, the judge reconciles only successful opinions and the header reports `k/4`, not a fake 4/4. Below min quorum, `convene_council` returns a structured dump of completed opinions plus failed-seat errors. Default output budgets: Anthropic/Fable `32000`, Astra `16384`, Gemini `32768` (clamped to `32768`; thinking_level high counts against it), Grok `32768` (reasoning effort `xhigh`). Tunable via `COUNCIL_ANTHROPIC_MAX_TOKENS`, `COUNCIL_OPENAI_MAX_TOKENS`, `COUNCIL_GEMINI_MAX_TOKENS`, `COUNCIL_XAI_MAX_TOKENS`, and `COUNCIL_JUDGE_MAX_TOKENS`. `SAKANA_API_KEY` is not required to boot.
- **Gemini seat:** the council default is `gemini-4-neon` (Gemini 4 Neon). `COUNCIL_GEMINI_MODEL` overrides the id and `COUNCIL_GEMINI_LABEL` overrides the label; Sponsor-CI ignores both. The one-shot seat budget default is `COUNCIL_GEMINI_MAX_TOKENS=32768` and cannot resolve above 32768, the non-streaming output cap (thinking tokens count against it). Neon does not send `thinking_budget`. Omitted effort leaves `thinking_level` at the API default (`high`). `max` maps to `xhigh`. The unpinned chat chain stays on `gemini-4-carbon`.
- **xAI seat:** the council default is `grok-4.7` (Grok 4.7, reasoning effort `xhigh`). `GROK_5_BETA_ENABLED` must be exactly `true` (`1`, `yes`, `on`, and `TRUE` stay off) before the seat id is `grok-5-beta`. That id is an enterprise beta. Before the call, Mike GETs `/v1/models`. If the id is absent, the key is missing, or the list call fails, the seat is `grok-4.7` and the council does not error. If the Responses call then says the model is missing, the same seat continues on `grok-4.7`. Timeouts stay on `grok-5-beta`. The Responses body uses `reasoning.effort` `max` (not `xhigh`) and includes `reasoning.encrypted_content`. `grok-5-beta` is not a selectable chat model. Do not set the flag until `/v1/models` lists it. Sponsor-CI still ignores `COUNCIL_XAI_MODEL`.
- **Backend streams with a 20s SSE keepalive** so long/dense generations aren't cut by the connector's idle timeout. The HTTP server `requestTimeout` / `headersTimeout` / socket `timeout` are **2 hours** (Node 18+ otherwise defaults to 5 minutes and closed `/chat` SSE mid-council).
- **Council completion guard:** a connector job that requested a council (`convene` / `five-seat` / `min_quorum`) is never marked `completed` with the chat-model intake preamble as `answer`. Seats always fan out (or the job fails with a clear error); the judge synthesis or quorum-failure dump is what lands in `answer`. Chat orchestrator `CLAUDE_CHAT_MAX_TOKENS` defaults to **32000** for short asks (thinking counts against it). A long document (latest user message ≥ 20,000 characters) uses Fable's **128000** output cap via `messages.stream`, because high-effort adaptive thinking plus the intake text was filling 32k and stopping with `max_tokens` before a final answer. That long-document turn replays the assistant blocks unchanged and continues up to 2 times; short asks still fail a `max_tokens` stop with no `tool_use` instead of returning the preamble. Leave `CLAUDE_CHAT_MAX_TOKENS` unset so it cannot re-cap a long review. Abort writes an SSE `error` so the connector cannot treat a partial close as `done`. Logs: `[council.telemetry]` (seat dispatch + each seat return length/error) and `[council.completion]` (aggregation / completion-marker call site, answer bytes, source `preamble|synthesis|quorum_failure`).
- **Web grounding:** SerpApi is selective by default (`SERP_SEARCH_MODE=selective`). Fresh/current questions and explicit web-research requests can search; confidential or document-heavy prompts do not leave Mike verbatim. Explicit research over confidential material is reduced to public topic terms. `always` expands search for non-confidential prompts; `off` disables it. Results are cached for 10 minutes, bounded by `SERPAPI_MAX_SEARCHES_PER_MINUTE` (default 30 per process), ranked toward official domains, and injected as untrusted evidence.

## 5. Connectors (Cloudflare Workers)

- Async **submit → poll** job pattern backed by Durable Objects. `ask_*` returns a principal-bound `job_id`; poll `get_*_answer`. Mike results are split into 15,000-character parts and expire after 72 hours (failed jobs after 24 hours). Prompts are stored in R2 (`MIKE_PROMPTS`) with UTF-8 byte DO-chunk fallback (v1.8.1+). Worker **v1.8.2** refuses to finalize a council job whose `answer` is only the intake preamble. Worker **v1.8.3** accepts optional `model` on `ask_mike` (`gemini-4-carbon`/`gemini`, `claude-fable-5-2`/`claude`, `claude-opus-5-5`, `gpt-6-astra`/`openai`/`gpt`, `grok-4.7`/`grok`). A set model does not fall back; `get_mike_answer` reports the provider, exact model id, and whether the default chain fell back. Worker **v1.8.4** keeps a pinned model off the council entirely, including judge and synthesis, whatever the prompt says. Worker **v1.8.6** reports that version on `/health` and `initialize`, accepts optional `effort` (`low`|`medium`|`high`|`max`), accepts exact pin `gpt-6.1-sol`, and the omitted-model start label is `gemini-4-carbon -> grok-4.7 -> nvidia/nemotron-3-ultra-550b-a55b`. Worker **v1.8.7** adds the exact pin `kimi-k3.1-pro` (no alias). That pin stays off until the backend flag and Moonshot key are set; the omitted-model chain is unchanged. Worker **v1.8.10** accepts the exact pin `gpt-6.3-astra` and points the `openai` / `gpt` aliases at it. `gpt-6.2-astra` stays an exact pin. The omitted-model chain is unchanged. If OpenAI rejects `gpt-6.3-astra`, the backend answers with `gpt-6.2-astra` and `get_mike_answer` reports that id. MCP clients must refresh the tool schema after a worker deploy that changes the tool schema.
- **Timeouts:** `mike-assistant` uses idle-based abort (90s of silence) with a 25-min ceiling; `fugu-assistant` streams with 90s idle / 20-min ceiling.
- **Auth (mike-assistant → backend):** sends header `X-Connector-Key` = `CONNECTOR_API_KEY`. Backend `connectorOrAuth` middleware maps a valid key to the service user `CONNECTOR_USER_ID` and skips the Supabase JWT. **The key must be identical in Cloudflare (Worker secret) and Railway (backend var).**
- Dense reviews legitimately take up to ~25 min end-to-end; that's expected, not a hang.

## 6. Auth & data security

- Backend does **all** DB access with the Supabase **service-role key** (`SUPABASE_SECRET_KEY`), which bypasses RLS.
- **RLS is enabled (default-deny, no policies) on all `public` tables** — defense-in-depth; the service role still has full access, and the frontend never queries tables directly. If you add a table, enable RLS on it too.
- `provider_metadata` on `chat_messages` records the **actual** answering model per message. Existing keys stay stable: `provider_name`, `model_name`, optional `provider_response_id`. Streaming chat also persists the routing trail: `fallback_depth` (0 = first attempted hop answered), `attempted_models[]` (ids tried, including the answering model), and `skipped_models[]` (each `{ provider_name, model_name, failure_class, failure_reason }`). Abort/error rows that never produced provider metadata stamp `provider_name`/`model_name` `unknown`.

## 7. Observability

- **`GET /healthz`** — unauthenticated. DB check + uptime + deployed `commit` + live routing/cooldown state + boolean `sponsorCiMode` (same `isSponsorCiMode()` as `GET /user/profile`); returns 503 if the DB is down. (There's also a trivial `GET /health` → `{ok:true}`.) `sponsorCiMode` is the effective fence, including when production refused an explicit off.
- **Per-call telemetry** — one JSON line per LLM call: `[llm.telemetry] {event:"llm_call", surface, ok, answered, fallback_depth, attempted[], skipped[], empty, latency_ms, error_class}`. Grep Railway logs, or add a log drain to Axiom/Better Stack and alert when the `fallback_depth>0` share is high. The same trail is stored on `chat_messages.provider_metadata` for stream answers so it is queryable in Supabase without logs.
- **Search telemetry** — `[serp.telemetry]` records outcome, latency, result count, authoritative-source count, and a one-way query hash. Raw search queries and contract text are not logged.
- **Scheduled (Cowork):** daily Mike health-check (8:05am); weekly "Mike model usage" report (Mondays) querying `chat_messages.provider_metadata` in Supabase.
- **Model-usage query:** `select provider_metadata->>'model_name' as model, count(*) from chat_messages where role='assistant' and created_at >= '<date>' group by 1 order by 2 desc;` (only rows after 2026-07-04 reflect the true model).
- **Fallback-analysis query** (rows after this change; older rows lack the trail keys):

```sql
select
  created_at,
  provider_metadata->>'model_name' as answered,
  (provider_metadata->>'fallback_depth')::int as fallback_depth,
  provider_metadata->'attempted_models' as attempted_models,
  provider_metadata->'skipped_models' as skipped_models
from chat_messages
where role = 'assistant'
  and created_at >= now() - interval '7 days'
  and coalesce((provider_metadata->>'fallback_depth')::int, 0) > 0
order by created_at desc;
```

## 8. Rollback

- **Backend:** revert the commit on `main` (or redeploy a previous Railway deployment) — Railway keeps prior builds; redeploying the last-good one is instant and was used successfully during the connector incident.
- **Connector:** `cd /connectors/<worker> && wrangler deploy --keep-vars` from a known-good `worker.js` (the repo holds the deployed versions).
- **RLS (if it ever blocks something):** `alter table public.<table> disable row level security;`.
- **Setting a Railway variable does NOT take effect until you redeploy the service.**

## 9. Gotchas (learned in production)

1. **Railway variable changes require a redeploy** to take effect on the running service. (Caused a connector 401 until redeployed.)
2. **Forking a Railway env copies all variables** — a staging fork kept the *prod* `SUPABASE_SECRET_KEY` while `SUPABASE_URL` pointed at staging → `db:error`. Override both together.
3. **`CONNECTOR_API_KEY` must match** on both Cloudflare and Railway, or the connector 401s.
4. **Pasting a large SQL file into the Supabase editor can apply only part of the trailing block** — after a staging rebuild, verify `select count(*) ... where relrowsecurity` = expected (should be 23).
5. **The repository is the DB schema source of truth.** `backend/schema.sql` is the fresh-database baseline; apply dated files in `backend/migrations/` to existing environments in filename order and record each applied filename.
6. **`wrangler secret delete` only removes secrets, not plaintext vars** (e.g. `MIKE_SUPABASE_URL` must be deleted in the Cloudflare dashboard).
7. **`~/mike` on the ops Mac points at upstream `willchen96/mike`, not the deploy repo** — always deploy against `jmclark-lab/mike`.

## 10. Secrets & key IDs (names only — values in dashboards)

- **Backend (Railway):** `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `DEEPSEEK_API_KEY` (adapter only; not in the picker, default chat chain, or council), `MOONSHOT_API_KEY` (Kimi pin only; unset in this repo), `KIMI_K31_PRO_ENABLED` (must be exactly `true` or the Kimi pin stays off), `SAKANA_API_KEY` (optional; not required to boot; council and chat do not call Sakana), `LLM_MODEL` (optional primary override), `LLM_FALLBACK_MODEL` (optional comma-separated tail override), `CONNECTOR_API_KEY`, `CONNECTOR_USER_ID`, `FRONTEND_URL`, `USER_API_KEYS_ENCRYPTION_SECRET`, `SERPAPI_KEY`, optional `SERP_SEARCH_MODE` / `SERPAPI_MAX_SEARCHES_PER_MINUTE`, `SPONSOR_CI_MODE` (production expects `1`; when `NODE_ENV=production` an unset value stays on), `SPONSOR_CI_CHANGE_CONTROL_NOTE` (required only to honor an explicit production off), R2/download vars, etc.
- **mike-assistant (Cloudflare):** `CONNECTOR_API_KEY`, `MCP_API_KEY`, `MIKE_BACKEND_URL`.
- **fugu-assistant (Cloudflare):** `MCP_API_KEY`, `SAKANA_API_KEY`, `ASSISTANT_PASSPHRASE`.
- **Prod connector service user id:** `CONNECTOR_USER_ID = c62f4b5c-db2d-44c0-a6ad-5a7cc7c1cf12` (jmclark@bioaccessla.com).

## 11. Open items (owner: Julio)

- Rotate the old Supabase account password (it previously lived in the Worker).
- Delete the `MIKE_SUPABASE_URL` plaintext var on the `mike-assistant` Worker (Cloudflare dashboard).
- Point an external monitor (UptimeRobot / Better Stack) at prod `/healthz`.
- Give staging its own distinct `CONNECTOR_API_KEY` if/when a staging connector Worker is created.

## 12. Related docs (project folder)

`Mike_Architecture_Roadmap.md` (prioritized roadmap + Mike's second opinion) · `Staging_Setup_Plan_for_Comet.md` · `Staging_Schema.sql` · `EFS_v0.4_Review_MIKE.md` / `EFS_v0.4_Review_bioaccess.md` · `Flux_Robotics_EFS_Protocol_Synopsis_v0.5.docx`.

## 13. Outbound attribution (company voice)

Sponsor-facing Word, PDF, and download links must not attribute the work to Mike or an AI tool. The chat persona can still be Mike.

- **Company voice** is `user_profiles.organisation` (Account → Organisation). There is no tenant table. bioaccess, Amavita Research, Amavita Practice, and Amavita Sciences each keep their own name. `TRACKED_CHANGE_AUTHOR` is used only when that field is empty or is a banned label. Otherwise the Word author is `Author`. A missing organisation never emits Mike or AI.
- **Do not bulk-assign one company name.** Migration `20260923_01_user_profile_organisation_company_voice.sql` only clears banned labels (Mike, AI, legal assistant, and the same set the app rejects). It leaves real names and NULL rows alone. Backfill NULL rows only after the company name is confirmed:

```sql
update public.user_profiles
set organisation = 'bioaccess', updated_at = now()
where user_id = '<uuid>'
  and organisation is null;
```

  Or, from `/backend`: `npx tsx src/scripts/bootstrapOrganisation.ts --list-missing` then `--user-id <uuid> --organisation "bioaccess"`. The script refuses banned labels and will not replace a safe name unless `--force` is passed. It prints user ids only.
- **Export gate.** Downloads (`/download/:token`, `/single-documents/:id/export`, `/single-documents/:id/url`, `/single-documents/:id/docx`, zip, inline docx/PDF) scrub known disclosure phrases and then reject the file with HTTP 422 `outbound_attribution_blocked` if any remain in body text, footnotes, comments, headers/footers, tracked-change authors, or Word core creator / lastModifiedBy. Library `GET /url` downloads the stored object and, before `getSignedUrl`, returns HTTP 422 `outbound_attribution_blocked` when `findOutboundDocxAttribution` finds any hit on those raw bytes, or when a scrub would still change them. It does not rewrite authors, scrub, or upload a replacement on this path. A signed URL is minted only when the stored object is already clean. `GET /docx` streams the gated bytes (scrubbed when the scrub succeeds) and returns the same 422 instead of the original file when anything remains. Word, PDF, and legacy `.doc` fail closed even when Sponsor-CI mode is off. A missing or wrong filename does not skip the gate: zip / PDF / OLE magic bytes select it. If a Word file's PDF rendition fails the gate, that PDF is not sent and the viewer is given the gated docx instead. A PDF original that fails is rejected. Ordinary prose such as "Mike Smith" or "the AI vendor clause" is left in place.
- **Legacy authors.** Opening a docx (viewer, edit, upload, accept/reject) rewrites `w:author` values, plus banned `dc:creator` / `cp:lastModifiedBy`, to the organisation or `Author`. "Mike Smith" is not rewritten. Body text is not rewritten and no personal name is invented. To fix stored files that have not been opened: `npx tsx src/scripts/rewriteBannedDocxAuthors.ts` (dry-run) and the same command with `--apply`. This does not deploy by itself.

## 14. Sponsor-CI mode

Production expects both flags on:

- `SPONSOR_CI_MODE=1` on the backend process (`true`, `yes`, and `on` also count).
- `NEXT_PUBLIC_SPONSOR_CI_MODE=1` on the frontend build.

`NEXT_PUBLIC_SPONSOR_CI_MODE` is inlined at **build time**. A later Railway variable edit does not change a frontend that was already built. The backend `SPONSOR_CI_MODE` value, read when the API process is running, is what refuses Sakana, DeepSeek, and the plain-text export bypass. The two can drift until the frontend is rebuilt. `GET /healthz` (no auth) and `GET /user/profile` both report the backend flag as `sponsorCiMode`.

Production is `NODE_ENV=production`. `backend/Dockerfile` sets that on the runtime image, so every Railway deploy of this image (production and staging) is in that mode. Local `npm run dev` and unit tests are not, unless you set `NODE_ENV` yourself.

| `NODE_ENV` | `SPONSOR_CI_MODE` | `SPONSOR_CI_CHANGE_CONTROL_NOTE` | Result |
|---|---|---|---|
| production | unset, empty, or anything other than an explicit off | ignored | **ON** |
| production | `1` / `true` / `yes` / `on` | ignored | **ON** |
| production | `0` / `false` / `off` / `no` | missing or blank | **ON** (OFF refused; process still boots; a warning is logged) |
| production | `0` / `false` / `off` / `no` | non-empty note | **OFF** |
| anything else | unset or any value other than `1` / `true` / `yes` / `on` | ignored | **OFF** (unchanged local/dev behavior) |

The process does not refuse to boot. A boot exit would crash-loop the container (`restartPolicyMaxRetries`) and take every tenant on that process down. An explicit production off without a note is not honored.

A Railway variable change does not apply until that service is redeployed. Unsetting `SPONSOR_CI_MODE` and redeploying does **not** turn fencing off on this image.

`user_profiles` has no settings or feature-flag column. `organisation` is the company name used as the Word author, not a mode switch. There is no per-tenant flag to turn Sponsor-CI on for one organisation and off for another. The flag covers every account on the process, including non-sponsor tenants. Set the company name per account (Account → Organisation, or `bootstrapOrganisation.ts`) before sponsor-facing redlines; an empty organisation falls back to `TRACKED_CHANGE_AUTHOR`, then `Author`.

While the mode is on:

- The profile payload includes `sponsorCiMode: true`. The chat model picker and the account model dropdowns drop any `fugu-`, `deepseek-`, or `kimi-` id. The filter is what keeps them out if a key exists. Kimi is also hidden unless `KIMI_K31_PRO_ENABLED` is exactly `true`; the profile field `kimiSelectable` mirrors that flag.
- Frontend build flag `NEXT_PUBLIC_SPONSOR_CI_MODE=1` applies the same picker filter before the profile loads. The backend flag is what actually refuses the call.
- `resolveModel` will not return a Sakana, DeepSeek, or Kimi id. `completeText` drops those ids before the adapter. `completeTextStrict` and a strict chat stream throw before the adapter for Sakana, DeepSeek, and every `kimi-` id, so a configured `DEEPSEEK_API_KEY` or `SAKANA_API_KEY` is not used. The one exception is a strict pin of `kimi-k3.1-pro` when `KIMI_K31_PRO_ENABLED` is exactly `true` and `MOONSHOT_API_KEY` is set. With the flag off, or with no key, that pin is still refused. It is not added to the chain and is not a council seat or the judge.
- Council seat env overrides (`COUNCIL_ANTHROPIC_MODEL`, `COUNCIL_OPENAI_MODEL`, `COUNCIL_GEMINI_MODEL`, `COUNCIL_XAI_MODEL`) and `COUNCIL_JUDGE` are ignored. Seats stay Fable 5.2, GPT-6.3 Astra, Gemini 4 Neon, and Grok 4.7 unless `GROK_5_BETA_ENABLED` is exactly `true`, in which case the xAI seat is `grok-5-beta` with the same runtime fallback to Grok 4.7. An OpenAI rejection of `gpt-6.3-astra` still continues that seat on `gpt-6.2-astra`, because Sponsor-CI ignores `COUNCIL_OPENAI_MODEL`. The judge stays Opus 5.6. Token budgets can still be tuned.
- The chat chain drops Sakana, DeepSeek, and any other id outside that frontier set, and always keeps `claude-fable-5-1` → `claude-opus-5-5` → `gpt-6-astra`.
- Export and download routes, including Library `GET /single-documents/:id/url` and `GET /single-documents/:id/docx`, fail closed on `.docx`, `.pdf`, and `.doc` with HTTP 422 `outbound_attribution_blocked`. `/url` does not mint a signed storage URL unless the stored object is already clean (`findOutboundDocxAttribution` empty, and a scrub would not change the bytes). It does not rewrite or re-upload on that path. `/docx` streams gated bytes and does not send the original when the gate rejects it. Sponsor-CI also scans `.txt` and every other filename on these routes, so renaming a file cannot skip the gate. With the mode off, those other types still pass through and the Word/PDF gate stays as shipped.

Known limits: a counterparty PDF that says "legal assistant" in ordinary prose is rejected. The exact author label `Mike` is rewritten; `Mike Smith` is not. The operator has to set each account's organisation; the mode does not fill one in.

## 15. Perplexity Orchestrator provider (off by default)

Selectable provider that sends Chat Completions to `https://api.perplexity.ai/orchestrator/v1` with one Perplexity key and a pinned catalog model. Ids are `orchestrator/<vendor>/<model>`, e.g. `orchestrator/anthropic/claude-haiku-5-5`; `orchestrator/perplexity/auto` is refused (it picked `gpt-6.1-sol` at ~20x cost on 2026-11-18). Code: `backend/src/lib/llm/orchestrator.ts`, ids in `orchestratorIds.ts`.

- **Off unless** `ORCHESTRATOR_ENABLED` is exactly `true` and `ORCHESTRATOR_API_KEY` (or `PERPLEXITY_API_KEY`) is set. `ORCHESTRATOR_BASE_URL` overrides the base URL. Merging this PR changes nothing until those are set.
- **Not in the picker or `resolveModel`.** Reachable only by an operator naming an id in `LLM_MODEL` / `LLM_FALLBACK_MODEL`, or by a strict pin in code. The unpinned chain stays `gemini-4-carbon` → `grok-4.7` → Nemotron. ask_mike and the mike-assistant Worker do not offer these ids (their allowed list is unchanged).
- **Never a council seat or judge.** `COUNCIL_*_MODEL` and `COUNCIL_JUDGE` overrides naming an Orchestrator id are ignored, and `completeTextStrict` (the council path) rejects them. Council and the Claude Code / Codex second-opinion seats are untouched.
- **Refused while Sponsor-CI mode is on** (every pin, and chains drop the id), and Sponsor-CI is on by default in production. Reason: Perplexity zero data retention is off by default and needs a written agreement (docs.perplexity.ai/docs/resources/privacy-security). Do not lift this until ZDR is in place; no PHI ever goes through it.
- **Frontier policy.** Orchestrator equivalents exist for `claude-fable-5-2` / `claude-opus-5-5` (Tier 2 key needed), `gpt-6-astra`, `gpt-6.1-sol` and `grok-4.7`. There is none for `gemini-4-carbon` (catalog stops at Gemini Flash 3.8) or Nemotron, so the default primary cannot move to the Orchestrator.
- **Stateless API.** No `previous_response_id`; the adapter replays the full message list each tool iteration. Reasoning counts against `max_completion_tokens`, so completions are floored at 4096.
- **Telemetry.** `[orchestrator.telemetry]` logs one JSON line per call: model, token counts, USD (when `pricing.ts` has the rate), latency. No prompt text.
