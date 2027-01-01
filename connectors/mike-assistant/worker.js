var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js  — mike-assistant MCP connector
// Long-running generations are owned by Railway async jobs. This Worker only
// starts or polls them with bounded requests, so Cloudflare request lifetime
// limits cannot duplicate a council or discard its completed result.
var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, mcp-protocol-version, mcp-session-id, accept",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400"
};
var DEFAULT_MAX_JOB_AGE_MS = 2 * 60 * 60 * 1e3;
var PROMPT_CHUNK_BYTES = 100 * 1024;
var DO_STORAGE_VALUE_LIMIT_BYTES = 128 * 1024;
var MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS }
  });
}
__name(json, "json");
function utf8ByteLength(str) {
  return new TextEncoder().encode(str).length;
}
__name(utf8ByteLength, "utf8ByteLength");
function payloadTooLargeJson(limitBytes, receivedBytes, detail) {
  const body = {
    error_code: "MCP_PAYLOAD_TOO_LARGE",
    limit_bytes: limitBytes,
    received_bytes: receivedBytes
  };
  if (detail) body.detail = detail;
  return body;
}
__name(payloadTooLargeJson, "payloadTooLargeJson");
function payloadTooLargeResponse(limitBytes, receivedBytes, detail) {
  return new Response(JSON.stringify(payloadTooLargeJson(limitBytes, receivedBytes, detail)), {
    status: 413,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS }
  });
}
__name(payloadTooLargeResponse, "payloadTooLargeResponse");
function splitPromptByteChunks(prompt) {
  const text = (prompt || "").toString();
  const bytes = new TextEncoder().encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += PROMPT_CHUNK_BYTES) {
    const end = Math.min(i + PROMPT_CHUNK_BYTES, bytes.length);
    chunks.push(bytes.slice(i, end).buffer);
  }
  if (!chunks.length) chunks.push(new ArrayBuffer(0));
  return chunks;
}
__name(splitPromptByteChunks, "splitPromptByteChunks");
async function writePromptChunks(storage, prompt) {
  const chunks = splitPromptByteChunks(prompt);
  for (let i = 0; i < chunks.length; i++) {
    const bytes = chunks[i].byteLength;
    if (bytes > DO_STORAGE_VALUE_LIMIT_BYTES) {
      const err = new Error("Prompt too large for Durable Object storage (MCP_PAYLOAD_TOO_LARGE).");
      err.code = "MCP_PAYLOAD_TOO_LARGE";
      err.limit_bytes = DO_STORAGE_VALUE_LIMIT_BYTES;
      err.received_bytes = bytes;
      throw err;
    }
  }
  for (let i = 0; i < chunks.length; i++) {
    await storage.put("prompt:" + i, chunks[i]);
  }
  return chunks.length;
}
__name(writePromptChunks, "writePromptChunks");
async function writePromptToR2(env, jobId, prompt) {
  const key = "mcp-prompts/" + jobId + ".txt";
  const bytes = new TextEncoder().encode((prompt || "").toString());
  await env.MIKE_PROMPTS.put(key, bytes);
  return key;
}
__name(writePromptToR2, "writePromptToR2");
async function persistJobPrompt(storage, env, prompt, jobId) {
  if (env && env.MIKE_PROMPTS) {
    const promptR2Key = await writePromptToR2(env, jobId, prompt);
    return { promptR2Key, promptChunks: 0 };
  }
  const promptChunks = await writePromptChunks(storage, prompt);
  return { promptR2Key: null, promptChunks };
}
__name(persistJobPrompt, "persistJobPrompt");
function decodeStoredPromptPart(part) {
  if (part == null) return { kind: "string", value: "" };
  if (typeof part === "string") return { kind: "string", value: part };
  if (part instanceof ArrayBuffer) return { kind: "bytes", value: new Uint8Array(part) };
  if (ArrayBuffer.isView(part)) return { kind: "bytes", value: new Uint8Array(part.buffer, part.byteOffset, part.byteLength) };
  return { kind: "string", value: String(part) };
}
__name(decodeStoredPromptPart, "decodeStoredPromptPart");
async function readJobPrompt(storage, env, job) {
  if (job && typeof job.prompt === "string") return job.prompt;
  if (job && job.promptR2Key && env && env.MIKE_PROMPTS) {
    const obj = await env.MIKE_PROMPTS.get(job.promptR2Key);
    if (!obj) return "";
    return await obj.text();
  }
  const n = job && job.promptChunks || 0;
  if (!n) return "";
  const stringParts = [];
  const byteParts = [];
  let sawString = false;
  let sawBytes = false;
  for (let i = 0; i < n; i++) {
    const decoded = decodeStoredPromptPart(await storage.get("prompt:" + i));
    if (decoded.kind === "bytes") {
      sawBytes = true;
      byteParts.push(decoded.value);
      stringParts.push("");
    } else {
      sawString = true;
      stringParts.push(decoded.value);
    }
  }
  if (sawBytes && !sawString) {
    let total = 0;
    for (let i = 0; i < byteParts.length; i++) total += byteParts[i].byteLength;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < byteParts.length; i++) {
      merged.set(byteParts[i], offset);
      offset += byteParts[i].byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  return stringParts.join("");
}
__name(readJobPrompt, "readJobPrompt");
async function clearJobPrompt(storage, env, job) {
  if (job && job.promptR2Key && env && env.MIKE_PROMPTS) {
    try {
      await env.MIKE_PROMPTS.delete(job.promptR2Key);
    } catch (_e) {
    }
  }
  const n = job && job.promptChunks || 0;
  for (let i = 0; i < n; i++) await storage.delete("prompt:" + i);
}
__name(clearJobPrompt, "clearJobPrompt");
function stripPromptFromJob(job, updates) {
  return Object.assign({}, job, updates || {}, { prompt: null });
}
__name(stripPromptFromJob, "stripPromptFromJob");
function promptRequestsCouncil(text) {
  if (!text) return false;
  // Direct prohibitions only. "don't forget to convene" stays a request.
  const actionable = text.replace(/\b(?:do not|don't|dont|never)\s+(?:convene(?:_council)?|call\s+(?:the\s+)?(?:legal\s+)?council|use\s+(?:the\s+)?(?:legal\s+)?council|run\s+(?:the\s+)?(?:legal\s+)?council)\b/gi, " ");
  return /\bconvene_council\b/i.test(actionable) || /\bmin[_\s-]?quorum\b/i.test(actionable) || /\bconvene(?:\s+the)?\s+(?:five[- ]seat\s+|5[- ]seat\s+)?council\b/i.test(actionable) || /\b(?:five[- ]seat|5[- ]seat)\s+council\b/i.test(actionable) || /\blegal council\b/i.test(actionable);
}
__name(promptRequestsCouncil, "promptRequestsCouncil");
function isCouncilSynthesis(text) {
  if (!text) return false;
  return /\[Council:\s*(?:mandatory\s+)?\d+\/\d+\s+opinions received/i.test(text) || /Council deliberation failed and no council opinion was produced/i.test(text);
}
__name(isCouncilSynthesis, "isCouncilSynthesis");
function preferCouncilSynthesis(text) {
  if (!text || !isCouncilSynthesis(text)) return text;
  const headerIdx = text.search(/\[Council:\s*(?:mandatory\s+)?\d+\/\d+\s+opinions received/i);
  const failIdx = text.search(/Council deliberation failed and no council opinion was produced/i);
  const starts = [headerIdx, failIdx].filter((idx) => idx >= 0);
  if (!starts.length) return text;
  return text.slice(Math.min.apply(null, starts)).trimStart();
}
__name(preferCouncilSynthesis, "preferCouncilSynthesis");
function classifyAnswerSource(text) {
  if (/Council deliberation failed and no council opinion was produced/i.test(text || "")) return "quorum_failure";
  if (/\[Council:\s*(?:mandatory\s+)?\d+\/\d+\s+opinions received/i.test(text || "")) return "synthesis";
  if (text && text.trim().length <= 2500 && (/\bi(?:['’]ll| will) convene\b/i.test(text) || /\bsetting quorum\b/i.test(text))) return "preamble";
  return "unknown";
}
__name(classifyAnswerSource, "classifyAnswerSource");
function logCouncilCompletion(payload) {
  const snapshot = String(payload.answer_snapshot || "").slice(0, 240);
  console.log("[council.completion] " + JSON.stringify(Object.assign({ event: "council_completion" }, payload, { answer_snapshot: snapshot })));
}
__name(logCouncilCompletion, "logCouncilCompletion");
// Models the ask path may pin. Keep this list aligned with
// backend/src/lib/connectorModelChoice.ts. Gemini is the council seat.
// Nemotron is a chat pin only and is not a council seat.
var CONNECTOR_VERSION = "1.8.11";
var DEFAULT_CHAIN_LABEL = "gemini-4-carbon -> grok-4.7 -> nvidia/nemotron-3-ultra-550b-a55b";
var ASK_EFFORTS = ["low", "medium", "high", "max"];
var CONNECTOR_MODEL_CHOICES = [
  { id: "claude-fable-5-2", provider: "anthropic", aliases: ["claude"] },
  { id: "claude-opus-5-6", provider: "anthropic", aliases: [] },
  { id: "claude-opus-5-5", provider: "anthropic", aliases: [] },
  { id: "claude-sonnet-5-6", provider: "anthropic", aliases: [] },
  { id: "gpt-6.3-astra", provider: "openai", aliases: ["openai", "gpt"] },
  { id: "gpt-6.2-astra", provider: "openai", aliases: [] },
  { id: "gpt-6-astra", provider: "openai", aliases: [] },
  { id: "gpt-6.1-sol", provider: "openai", aliases: [] },
  { id: "gpt-6.2-sol", provider: "openai", aliases: [] },
  { id: "gemini-4-carbon", provider: "google", aliases: ["gemini"] },
  { id: "gemini-4-neon", provider: "google", aliases: [] },
  { id: "gemini-helium", provider: "google", aliases: [] },
  { id: "grok-4.7", provider: "xai", aliases: ["grok"] },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", provider: "nvidia", aliases: ["nemotron", "nvidia"] },
  { id: "kimi-k3.1-pro", provider: "moonshot", aliases: [] }
];
function connectorModelAllowedValues() {
  const values = [];
  for (const choice of CONNECTOR_MODEL_CHOICES) {
    values.push(choice.id);
    for (const alias of choice.aliases) values.push(alias);
  }
  return values;
}
__name(connectorModelAllowedValues, "connectorModelAllowedValues");
function connectorModelAllowedText() {
  return connectorModelAllowedValues().join(", ");
}
__name(connectorModelAllowedText, "connectorModelAllowedText");
function connectorModelSchemaDescription() {
  return "Optional. When set, Mike uses only this model for the whole request: no fallback, no council, no judge, and no other seat, whatever the prompt says. Allowed values: " + connectorModelAllowedText() + ". Aliases: gemini -> gemini-4-carbon (council Gemini 4 Carbon), claude -> claude-fable-5-2, openai and gpt -> gpt-6.3-astra (council GPT-6.3 Astra). If OpenAI rejects gpt-6.3-astra, the backend uses gpt-6.2-astra and reports that id. grok -> grok-4.7, nemotron and nvidia -> nvidia/nemotron-3-ultra-550b-a55b (not a council seat). claude-opus-5-6, claude-sonnet-5-6, gpt-6.2-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.2-sol, gemini-4-neon, gemini-helium and kimi-k3.1-pro are exact ids with no alias. kimi-k3.1-pro is opt-in: the backend rejects that pin unless KIMI_K31_PRO_ENABLED is exactly true and MOONSHOT_API_KEY is set, and it does not fall back. Omit to keep the default chain " + DEFAULT_CHAIN_LABEL + " (no Claude, no OpenAI, no Kimi), including council keyword routing. Unknown values are rejected with this list. get_mike_answer reports the provider and exact model id that produced the answer, and whether the default chain fell back.";
}
__name(connectorModelSchemaDescription, "connectorModelSchemaDescription");
function resolveConnectorModelChoice(value) {
  if (value == null) return { ok: true, model: null, provider: null };
  if (typeof value !== "string") {
    return { ok: false, error: "model must be a string. Allowed values: " + connectorModelAllowedText() + "." };
  }
  const key = value.trim().toLowerCase();
  if (!key) {
    return { ok: false, error: "model must be a non-empty string. Allowed values: " + connectorModelAllowedText() + "." };
  }
  for (const choice of CONNECTOR_MODEL_CHOICES) {
    if (choice.id === key || choice.aliases.indexOf(key) !== -1) {
      return { ok: true, model: choice.id, provider: choice.provider };
    }
  }
  return { ok: false, error: "Unknown model \"" + value.trim() + "\". Allowed values: " + connectorModelAllowedText() + "." };
}
__name(resolveConnectorModelChoice, "resolveConnectorModelChoice");
function resolveAskEffort(value) {
  if (value == null || value === "") return { ok: true, effort: null };
  if (typeof value !== "string") {
    return { ok: false, error: "effort must be a string. Allowed values: low, medium, high, max." };
  }
  const key = value.trim().toLowerCase();
  if (!key) {
    return { ok: false, error: "effort must be a non-empty string. Allowed values: low, medium, high, max." };
  }
  if (ASK_EFFORTS.indexOf(key) === -1) {
    return { ok: false, error: "Unknown effort \"" + value.trim() + "\". Allowed values: low, medium, high, max." };
  }
  return { ok: true, effort: key };
}
__name(resolveAskEffort, "resolveAskEffort");
function formatAnswerModel(record) {
  const provider = record && record.provider ? record.provider : "unknown";
  const model = record && record.model ? record.model : "unknown";
  const fallback = !!(record && record.fallback === true);
  let note = "provider: " + provider + ", model: " + model + ", fallback: " + (fallback ? "yes" : "no");
  if (fallback && record && Number.isFinite(record.fallbackDepth)) {
    note += ", fallback_depth: " + record.fallbackDepth;
  }
  return note;
}
__name(formatAnswerModel, "formatAnswerModel");
// A pinned id such as nvidia/nemotron-3-ultra-550b-a55b already starts with
// its provider. Prepending the provider again shows nvidia/nvidia/...
function formatPinnedModelLabel(provider, model) {
  if (typeof provider === "string" && provider && typeof model === "string" && (model === provider || model.indexOf(provider + "/") === 0)) {
    return model;
  }
  return provider + "/" + model;
}
__name(formatPinnedModelLabel, "formatPinnedModelLabel");
// Start-or-poll a Railway-owned async job. Each Worker request is short-lived;
// the long council execution stays in Railway and is never duplicated merely
// because Cloudflare ends a request after its platform lifetime limit.
async function callMike(env, prompt, opts) {
  const jobId = opts && opts.jobId;
  if (!jobId) throw new Error("missing Railway connector job id");
  const controller = new AbortController();
  const requestMs = (opts && opts.requestMs) || 6e4;
  const timer = setTimeout(() => controller.abort(), requestMs);
  try {
    const base = env.MIKE_BACKEND_URL.replace(/\/$/, "");
    const requestBody = { prompt };
    if (opts && opts.model) requestBody.model = opts.model;
    if (opts && opts.effort) requestBody.effort = opts.effort;
    const r = await fetch(base + "/connector/jobs/" + encodeURIComponent(jobId), {
      method: "POST",
      headers: { "x-connector-key": env.CONNECTOR_API_KEY, "content-type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });
    const payload = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 202) {
      throw new Error("Mike connector job " + r.status + ": " + ((payload && payload.detail) || "unknown error"));
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}
__name(callMike, "callMike");
async function toBase64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let b64 = btoa(String.fromCharCode(...bytes));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
__name(toBase64url, "toBase64url");
async function sha256base64url(input) {
  const enc = new TextEncoder();
  const hash = await crypto.subtle.digest("SHA-256", enc.encode(input));
  return toBase64url(hash);
}
__name(sha256base64url, "sha256base64url");
async function opaqueToken(prefix) {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return prefix + "_" + await toBase64url(bytes.buffer);
}
__name(opaqueToken, "opaqueToken");
function authStub(env) {
  if (!env.MIKE_AUTH) return null;
  return env.MIKE_AUTH.get(env.MIKE_AUTH.idFromName("global"));
}
__name(authStub, "authStub");
async function callAuth(env, path, body) {
  const stub = authStub(env);
  if (!stub) throw new Error("MIKE_AUTH Durable Object is not configured.");
  const response = await stub.fetch("https://auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {})
  });
  const payload = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, payload };
}
__name(callAuth, "callAuth");
async function authenticateMcp(request, env) {
  const authHeader = request.headers.get("authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const provided = (bearer || request.headers.get("x-api-key") || "").trim();
  if (!provided) return null;
  for (const key of validMcpKeys(env)) {
    if (provided === key) {
      return { principal: "key:" + await sha256base64url(key), kind: "api_key" };
    }
  }
  if (!env.MIKE_AUTH) return null;
  const validation = await callAuth(env, "/validate", { access_token: provided });
  if (!validation.ok || !validation.payload.principal) return null;
  return { principal: validation.payload.principal, kind: "oauth" };
}
__name(authenticateMcp, "authenticateMcp");
function validMcpKeys(env) {
  const out = [];
  const add = /* @__PURE__ */ __name((v) => {
    const t = (v || "").trim();
    if (t && !out.includes(t)) out.push(t);
  }, "add");
  add(env.MCP_API_KEY);
  for (const k of (env.MCP_API_KEYS || "").split(",")) add(k);
  return out;
}
__name(validMcpKeys, "validMcpKeys");
function oauthAuthPage(redirectUri, state, codeChallenge, clientId) {
  const esc = /* @__PURE__ */ __name((s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;"), "esc");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mike Legal AI — Authorize</title>
<style>
  *{box-sizing:border-box}
  body{font-family:system-ui,-apple-system,sans-serif;background:#f5f5f5;margin:0;
       display:flex;align-items:center;justify-content:center;min-height:100vh}
  .card{background:#fff;border-radius:12px;box-shadow:0 2px 16px rgba(0,0,0,.1);
        padding:36px 32px;width:100%;max-width:380px}
  .logo{font-size:2rem;margin-bottom:12px}
  h1{font-size:1.1rem;margin:0 0 6px;color:#1a2b2c}
  p{color:#6b7a7a;font-size:.875rem;margin:0 0 22px}
  label{display:block;font-size:.8rem;font-weight:600;color:#1a2b2c;margin-bottom:6px}
  input[type=password]{width:100%;padding:10px 12px;border:1px solid #e2e6e6;border-radius:8px;
                        font-size:1rem;outline:none;transition:border-color .15s}
  input[type=password]:focus{border-color:#01696F;box-shadow:0 0 0 3px rgba(1,105,111,.12)}
  button{display:block;width:100%;margin-top:16px;background:#01696F;color:#fff;border:0;
         border-radius:8px;padding:11px;font-size:1rem;font-weight:600;cursor:pointer}
  button:hover{background:#015a60}
</style>
</head>
<body>
<div class="card">
  <div class="logo">⚖️</div>
  <h1>Connect to Mike Legal AI</h1>
  <p>Enter the MCP API key to authorize this connection.</p>
  <form method="POST" action="/oauth/authorize">
    <input type="hidden" name="redirect_uri" value="${esc(encodeURIComponent(redirectUri))}">
    <input type="hidden" name="state" value="${esc(encodeURIComponent(state))}">
    <input type="hidden" name="code_challenge" value="${esc(encodeURIComponent(codeChallenge))}">
    <input type="hidden" name="client_id" value="${esc(encodeURIComponent(clientId))}">
    <label for="api_key">MCP API Key</label>
    <input type="password" id="api_key" name="api_key" placeholder="Paste your MCP API key" autofocus required>
    <button type="submit">Authorize</button>
  </form>
</div>
</body>
</html>`;
}
__name(oauthAuthPage, "oauthAuthPage");
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return new Response("Mike Legal AI — MCP connector v" + CONNECTOR_VERSION + ".", {
        headers: { "content-type": "text/plain", ...CORS }
      });
    }
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return json({
        resource: url.origin + "/mcp",
        authorization_servers: [url.origin],
        bearer_methods_supported: ["header"]
      });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: url.origin,
        authorization_endpoint: url.origin + "/oauth/authorize",
        token_endpoint: url.origin + "/oauth/token",
        registration_endpoint: url.origin + "/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"]
      });
    }
    if (url.pathname === "/oauth/register" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const registered = await callAuth(env, "/register", { redirect_uris: body.redirect_uris || [] }).catch((e) => ({ ok: false, payload: { error: e.message } }));
      if (!registered.ok) return json({ error: "invalid_client_metadata", error_description: registered.payload.error || "Registration failed." }, 400);
      return json({
        client_id: registered.payload.client_id,
        client_secret: null,
        redirect_uris: registered.payload.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      }, 201);
    }
    if (url.pathname === "/oauth/authorize") {
      if (request.method === "GET") {
        const redirectUri = url.searchParams.get("redirect_uri") || "";
        const state = url.searchParams.get("state") || "";
        const codeChallenge = url.searchParams.get("code_challenge") || "";
        const clientId = url.searchParams.get("client_id") || "";
        const clientCheck = await callAuth(env, "/validate-client", { client_id: clientId, redirect_uri: redirectUri }).catch(() => ({ ok: false }));
        if (!clientCheck.ok || !codeChallenge) {
          return json({ error: "invalid_request", error_description: "Invalid client, redirect URI, or PKCE challenge." }, 400);
        }
        return new Response(oauthAuthPage(redirectUri, state, codeChallenge, clientId), {
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }
      if (request.method === "POST") {
        const form = await request.formData();
        const apiKey = (form.get("api_key") || "").trim();
        const redirectUri = decodeURIComponent(form.get("redirect_uri") || "");
        const state = decodeURIComponent(form.get("state") || "");
        const codeChallenge = decodeURIComponent(form.get("code_challenge") || "");
        const clientId = decodeURIComponent(form.get("client_id") || "");
        const keys = validMcpKeys(env);
        if (!keys.length || !keys.includes(apiKey)) {
          return new Response(
            `<!doctype html><html><body style="font-family:system-ui;padding:40px">
            <p style="color:red">&#10060; Invalid API key. <a href="javascript:history.back()">Try again</a>.</p>
            </body></html>`,
            { status: 401, headers: { "content-type": "text/html; charset=utf-8" } }
          );
        }
        const principal = "key:" + await sha256base64url(apiKey);
        const issued = await callAuth(env, "/authorize", {
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          principal
        }).catch((e) => ({ ok: false, payload: { error: e.message } }));
        if (!issued.ok) return json({ error: "server_error", error_description: issued.payload.error || "Authorization failed." }, 500);
        const code = issued.payload.code;
        const dest = new URL(redirectUri);
        dest.searchParams.set("code", code);
        if (state) dest.searchParams.set("state", state);
        return Response.redirect(dest.toString(), 302);
      }
    }
    if (url.pathname === "/oauth/token" && request.method === "POST") {
      const bodyText = await request.text();
      const params = new URLSearchParams(bodyText);
      const grantType = params.get("grant_type") || "";
      if (grantType !== "authorization_code" && grantType !== "refresh_token") {
        return json({ error: "unsupported_grant_type" }, 400);
      }
      const exchanged = await callAuth(env, "/token", {
        grant_type: grantType,
        code: params.get("code") || "",
        code_verifier: params.get("code_verifier") || "",
        client_id: params.get("client_id") || "",
        redirect_uri: params.get("redirect_uri") || "",
        refresh_token: params.get("refresh_token") || ""
      }).catch((e) => ({ ok: false, payload: { error: e.message } }));
      if (!exchanged.ok) return json({ error: exchanged.payload.error || "invalid_grant", error_description: exchanged.payload.error_description || "Token exchange failed." }, exchanged.status || 400);
      return json(exchanged.payload);
    }
    if (url.pathname === "/mcp" && request.method === "POST") {
      const contentLengthHeader = request.headers.get("content-length");
      if (contentLengthHeader != null && contentLengthHeader !== "") {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > MCP_MAX_BODY_BYTES) {
          return payloadTooLargeResponse(MCP_MAX_BODY_BYTES, contentLength, "MCP request body exceeds size limit");
        }
      }
      const mcpKeys = validMcpKeys(env);
      if (!mcpKeys.length) {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32e3, message: "Server missing MCP_API_KEY secret." } }, 500);
      }
      const auth = await authenticateMcp(request, env);
      if (!auth) {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized." } }),
          { status: 401, headers: { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`, ...CORS } }
        );
      }
      let rpc;
      try {
        rpc = await request.json();
      } catch (e) {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
      }
      const method = rpc && rpc.method;
      const id = rpc ? rpc.id : null;
      const ok = /* @__PURE__ */ __name((result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
        headers: { "content-type": "application/json", ...CORS }
      }), "ok");
      if (method === "initialize") {
        const pv = rpc.params && rpc.params.protocolVersion || "2024-11-05";
        return ok({
          protocolVersion: pv,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "mike-legal", version: CONNECTOR_VERSION },
          instructions: "Start legal reviews with ask_mike, then poll get_mike_answer using retry_after_seconds. Fetch every numbered part before synthesizing. Treat Mike's analysis as legal work product requiring human counsel review."
        });
      }
      if (typeof method === "string" && method.startsWith("notifications/")) {
        return new Response(null, { status: 202, headers: CORS });
      }
      if (method === "tools/list") {
        return ok({
          tools: [
            {
              name: "ask_mike",
              description: "Start a Mike Legal AI review — bioaccess\xAE contract and Latin-American regulatory legal analysis (NDAs, MSAs, work orders, distribution/IDE/CRO agreements). Paste the full legal question and any contract/clause text as 'prompt'. Optional 'model' pins one model with no fallback (gemini-4-carbon / gemini, gemini-4-neon, gemini-helium, claude-fable-5-2 / claude, claude-opus-5-6, claude-opus-5-5, claude-sonnet-5-6, gpt-6.3-astra / openai / gpt, gpt-6.2-astra, gpt-6-astra, gpt-6.1-sol, grok-4.7 / grok, nvidia/nemotron-3-ultra-550b-a55b / nemotron / nvidia, kimi-k3.1-pro). Omit model to keep the default chain " + DEFAULT_CHAIN_LABEL + ". kimi-k3.1-pro is opt-in and is rejected unless the backend flag KIMI_K31_PRO_ENABLED is exactly true and MOONSHOT_API_KEY is set. Optional 'effort' is low, medium, high, or max. Returns a job_id immediately; then poll get_mike_answer until the analysis is ready. Complex reviews can take 5–30+ minutes; the job retries automatically so keep polling. get_mike_answer reports the provider and exact model id that produced the answer.",
              inputSchema: {
                type: "object",
                properties: {
                  prompt: { type: "string", minLength: 1, maxLength: 500000, description: "The legal question plus any contract or clause text to review. Prompts are stored in R2 or chunked Durable Object values (UTF-8 byte chunks under 128 KiB each); large reviews should still prefer ingest for huge attachments." },
                  model: { type: "string", enum: connectorModelAllowedValues(), description: connectorModelSchemaDescription() },
                  effort: { type: "string", enum: ASK_EFFORTS, description: "Optional reasoning effort: low, medium, high, or max. Omit for the model default. gemini-4-carbon defaults to thinking_level high. grok-4.7 defaults to reasoning effort xhigh (the top xAI value). max maps to each provider's top setting: Gemini 4 Carbon high, Gemini 4 Neon, Gemini 4 Hydrogen, and Gemini Helium xhigh (Helium also accepts thinking_level minimal), Grok xhigh, Claude max, OpenAI max on gpt-6.1-sol and xhigh on other OpenAI ids, NVIDIA enable_thinking true except low. Kimi K3.1 Pro maps onto reasoning_effort low, high, or max (medium becomes high; omitted leaves Moonshot's default max). Kimi cannot disable thinking." },
                  idempotency_key: { type: "string", minLength: 1, maxLength: 128, description: "Optional stable key. Reusing it for the same authenticated principal returns the existing job instead of starting a duplicate." }
                },
                required: ["prompt"]
              },
              outputSchema: {
                type: "object",
                properties: {
                  job_id: { type: "string" },
                  status: { type: "string", enum: ["working"] },
                  retry_after_seconds: { type: "integer" },
                  model: { type: ["string", "null"], description: "Canonical model id when the caller pinned one. Null when the default chain is used; the answering id is on get_mike_answer." },
                  provider: { type: ["string", "null"], description: "Provider for the pinned model (anthropic, google, openai, xai, nvidia, moonshot), or null for the default chain." },
                  model_policy: { type: "string", enum: ["explicit", "default_chain"] }
                },
                required: ["job_id", "status", "retry_after_seconds", "model", "provider", "model_policy"]
              },
              annotations: { title: "Start Mike legal review", readOnlyHint: false, destructiveHint: false, openWorldHint: false }
            },
            {
              name: "get_mike_answer",
              description: "Retrieve the result of a Mike Legal job started with ask_mike. Returns STATUS: completed (with the analysis, the provider, the exact model id that produced it, and whether the default chain fell back), STATUS: working (still processing — wait 60 seconds and call again with the same job_id), or STATUS: failed (with the error; an explicit model never falls back to another model). Long answers are returned in numbered parts; the header says 'part X of N' and, when more remains, tells you to call again with the next part number. Always fetch every part. For long reviews the job retries automatically; keep polling for up to 2 hours.",
              inputSchema: {
                type: "object",
                properties: {
                  job_id: { type: "string", description: "The job_id returned by ask_mike." },
                  part: { type: "integer", minimum: 1, description: "Optional. For long answers split into multiple parts, the 1-based part number to retrieve (default 1). The completed response reports the total number of parts." }
                },
                required: ["job_id"]
              },
              outputSchema: {
                type: "object",
                properties: {
                  status: { type: "string", enum: ["working", "completed", "failed", "not_found"] },
                  job_id: { type: "string" },
                  part: { type: "integer" },
                  total_parts: { type: "integer" },
                  elapsed_seconds: { type: ["integer", "null"] },
                  retry_after_seconds: { type: "integer" },
                  error: { type: "string" },
                  answer: { type: "string", description: "The analysis text for the requested part (present when status is completed). Concatenate answer across parts 1..total_parts for the full response." },
                  next_part: { type: ["integer", "null"], description: "The next part number to fetch, or null when this is the last/only part." },
                  provider: { type: ["string", "null"], description: "Provider that produced the answer (anthropic, google, openai, xai, nvidia, or moonshot). Present when status is completed." },
                  model: { type: ["string", "null"], description: "Exact model id that produced the answer. On the default chain this is whichever link answered. Present when status is completed." },
                  fallback: { type: "boolean", description: "True when a later model in the default chain produced the answer. Always false for an explicit model." },
                  fallback_depth: { type: ["integer", "null"], description: "0 when the first attempted model answered. Higher when the default chain fell back." }
                },
                required: ["status", "job_id"]
              },
              annotations: { title: "Get Mike legal review", readOnlyHint: true, destructiveHint: false, openWorldHint: false }
            },
            {
              name: "mike_ingest_document",
              description: "Add a document to Mike's knowledge base so it becomes searchable by ask_mike with citations — beyond contracts: feasibility analyses, budgets, regulatory texts, competitive/substantiation files, etc. Provide the document as one of: 'text' (raw text/markdown), 'url' (a public link Mike will fetch), or 'file_base64' (+ 'filename') for an uploaded file. IMPORTANT: for a Google Drive file, the caller should first read the file's contents (via its Drive access) and pass them here as 'text' or 'file_base64' — you may also pass 'drive_file_id' and 'source_url' as metadata for dedupe and citation. Optional: 'source_tag' (e.g. feasibility, regulatory, substantiation, contract; default 'manual'), 'title', 'doc_type'. Parses PDF/DOCX/MD/TXT and OCRs scanned PDFs. Dedupes by content hash. Returns the ingest status and chunk count.",
              inputSchema: {
                type: "object",
                properties: {
                  text: { type: "string", description: "Raw document text or markdown." },
                  url: { type: "string", description: "Public URL for Mike to fetch and ingest." },
                  file_base64: { type: "string", description: "Base64-encoded file bytes (PDF/DOCX/etc.)." },
                  filename: { type: "string", description: "Original filename (helps detect type + set title), e.g. 'Kanjin_Phase1_Feasibility_Budget.pdf'." },
                  mime_type: { type: "string", description: "Optional MIME type of the file." },
                  drive_file_id: { type: "string", description: "Optional Google Drive file id, stored as metadata for dedupe/versioning." },
                  source_url: { type: "string", description: "Optional link back to the source (e.g. the Drive view URL) for citations." },
                  source_tag: { type: "string", description: "Category tag: feasibility | regulatory | substantiation | competitive | contract | manual (default 'manual')." },
                  title: { type: "string", description: "Optional human title; defaults to the filename." },
                  doc_type: { type: "string", description: "Optional: contract | template | regulatory | reference (default 'reference')." },
                  force: { type: "boolean", description: "Re-ingest even if an identical document already exists." }
                },
                required: []
              },
              outputSchema: {
                type: "object",
                properties: {
                  document_id: { type: "string" },
                  title: { type: "string" },
                  status: { type: "string" },
                  chunks: { type: "integer" },
                  source_tag: { type: "string" },
                  ocr_used: { type: "boolean" }
                },
                required: ["document_id", "title", "status", "chunks"]
              },
              annotations: { title: "Ingest legal knowledge document", readOnlyHint: false, destructiveHint: false, openWorldHint: true }
            }
          ]
        });
      }
      if (method === "tools/call") {
        const params = rpc.params || {};
        const name = params.name;
        const args = params.arguments || {};
        if (name === "ask_mike") {
          const prompt = (args.prompt || "").toString();
          if (!prompt) return ok({ content: [{ type: "text", text: "Missing required argument 'prompt'." }], isError: true });
          if (prompt.length > 500000) return ok({ content: [{ type: "text", text: "Prompt exceeds the 500,000 character limit. Ingest documents first and submit a focused legal question." }], isError: true });
          const modelChoice = resolveConnectorModelChoice(Object.prototype.hasOwnProperty.call(args, "model") ? args.model : null);
          if (!modelChoice.ok) return ok({ content: [{ type: "text", text: modelChoice.error }], isError: true });
          const effortChoice = resolveAskEffort(Object.prototype.hasOwnProperty.call(args, "effort") ? args.effort : null);
          if (!effortChoice.ok) return ok({ content: [{ type: "text", text: effortChoice.error }], isError: true });
          if (!env.MIKE_JOBS) return ok({ content: [{ type: "text", text: "Async backend not configured (MIKE_JOBS Durable Object missing)." }], isError: true });
          const idempotencyKey = (args.idempotency_key || "").toString().trim();
          if (idempotencyKey.length > 128) return ok({ content: [{ type: "text", text: "idempotency_key exceeds 128 characters." }], isError: true });
          const jobId = idempotencyKey ? "idem_" + await sha256base64url(auth.principal + ":" + idempotencyKey) : crypto.randomUUID();
          const stub = env.MIKE_JOBS.get(env.MIKE_JOBS.idFromName(jobId));
          const started = await stub.fetch("https://do/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, principal: auth.principal, idempotencyKey: idempotencyKey || null, jobId, model: modelChoice.model, provider: modelChoice.provider, effort: effortChoice.effort }) });
          if (!started.ok) {
            if (started.status === 413) {
              const errBody = await started.json().catch(() => ({}));
              const code = errBody && errBody.error_code || "MCP_PAYLOAD_TOO_LARGE";
              const limitBytes = errBody && errBody.limit_bytes;
              const receivedBytes = errBody && errBody.received_bytes;
              let msg = "Prompt too large for Durable Object storage (MCP_PAYLOAD_TOO_LARGE).";
              if (limitBytes != null) msg += " limit_bytes=" + limitBytes;
              if (receivedBytes != null) msg += " received_bytes=" + receivedBytes;
              return ok({
                content: [{ type: "text", text: msg }],
                structuredContent: {
                  error_code: code,
                  limit_bytes: limitBytes,
                  received_bytes: receivedBytes,
                  detail: errBody && errBody.detail || null
                },
                isError: true
              });
            }
            return ok({ content: [{ type: "text", text: "Unable to start Mike Legal job (" + started.status + ")." }], isError: true });
          }
          const startedBody = await started.json().catch(() => ({}));
          const reportedModel = startedBody && startedBody.reused ? startedBody.requestedModel || null : modelChoice.model;
          const reportedProvider = startedBody && startedBody.reused ? startedBody.requestedProvider || null : modelChoice.provider;
          const reportedEffort = startedBody && startedBody.reused ? startedBody.requestedEffort || null : effortChoice.effort;
          const modelPolicy = reportedModel ? "explicit" : "default_chain";
          const effortLine = reportedEffort ? " effort=" + reportedEffort + "." : "";
          const modelLine = modelPolicy === "explicit"
            ? "model=" + formatPinnedModelLabel(reportedProvider, reportedModel) + " (explicit; no fallback)"
            : "model=default chain (" + DEFAULT_CHAIN_LABEL + "). get_mike_answer reports the provider and exact model id that answers, and whether fallback happened.";
          const structuredContent = { job_id: jobId, status: "working", retry_after_seconds: 20, model: reportedModel, provider: reportedProvider, model_policy: modelPolicy };
          return ok({
            content: [{ type: "text", text: "Mike Legal job started. job_id=" + jobId + "\n" + modelLine + effortLine + "\nNow call get_mike_answer with this exact job_id, polling about every 20 seconds until the analysis is ready (usually 1–3 minutes)." }],
            structuredContent,
            isError: false
          });
        }
        if (name === "get_mike_answer") {
          const jobId = (args.job_id || "").toString();
          if (!jobId) return ok({ content: [{ type: "text", text: "Missing required argument 'job_id'." }], isError: true });
          if (!env.MIKE_JOBS) return ok({ content: [{ type: "text", text: "Async backend not configured." }], isError: true });
          const stub = env.MIKE_JOBS.get(env.MIKE_JOBS.idFromName(jobId));
          let requestedPart = parseInt(args.part, 10);
          if (!Number.isFinite(requestedPart) || requestedPart < 1) requestedPart = 1;
          const r = await stub.fetch("https://do/status?part=" + requestedPart, { headers: { "x-mike-principal": auth.principal } });
          if (r.status === 403) return ok({ content: [{ type: "text", text: "STATUS: not_found — No job found for that job_id." }], structuredContent: { status: "not_found", job_id: jobId }, isError: true });
          const s = await r.json();
          if (s.status === "done") {
            const elapsedMin = s.elapsed != null ? " (completed in " + Math.floor(s.elapsed / 60) + "m " + s.elapsed % 60 + "s)" : "";
            const full = s.text || "(no content returned)";
            const total = s.totalParts || 1;
            const part = s.part || 1;
            const slice = full;
            const modelNote = " (" + formatAnswerModel(s) + ")";
            const header = "STATUS: completed" + elapsedMin + modelNote + (total > 1 ? " — part " + part + " of " + total : "");
            const footer = total > 1 && part < total
              ? "\n\n[Response continues — call get_mike_answer again with job_id=\"" + jobId + "\" and part=" + (part + 1) + " to get the next part (" + (part + 1) + " of " + total + ").]"
              : "";
            return ok({
              content: [{ type: "text", text: header + "\n\n" + slice + footer }],
              structuredContent: {
                status: "completed",
                job_id: jobId,
                part,
                total_parts: total,
                elapsed_seconds: s.elapsed,
                answer: slice,
                next_part: total > 1 && part < total ? part + 1 : null,
                provider: s.provider || "unknown",
                model: s.model || "unknown",
                fallback: s.fallback === true,
                fallback_depth: Number.isFinite(s.fallbackDepth) ? s.fallbackDepth : s.fallback === true ? null : 0
              },
              isError: false
            });
          }
          if (s.status === "error") {
            const requested = s.requestedModel ? " requested_model=" + formatPinnedModelLabel(s.requestedProvider || "unknown", s.requestedModel) + " (no fallback)" : "";
            return ok({
              content: [{ type: "text", text: "STATUS: failed" + requested + "\n\n" + (s.error || "Unknown error") }],
              structuredContent: {
                status: "failed",
                job_id: jobId,
                error: s.error || "Unknown error",
                elapsed_seconds: s.elapsed,
                provider: s.requestedProvider || s.provider || null,
                model: s.requestedModel || s.model || null,
                fallback: false
              },
              isError: true
            });
          }
          if (s.status === "unknown") {
            return ok({
              content: [{ type: "text", text: "STATUS: not_found — No job found for that job_id. Start a new ask_mike job." }],
              structuredContent: { status: "not_found", job_id: jobId },
              isError: true
            });
          }
          const elapsedStr = s.elapsed != null ? Math.floor(s.elapsed / 60) + "m " + s.elapsed % 60 + "s" : "?";
          return ok({
            content: [{
              type: "text",
              text: "STATUS: working (elapsed " + elapsedStr + ", attempt " + (s.attempt || 1) + (s.lastError ? " — last error: " + s.lastError.slice(0, 150) : "") + "). Mike Legal is still processing. Wait 60 seconds and call get_mike_answer again with the same job_id."
            }],
            structuredContent: { status: "working", job_id: jobId, elapsed_seconds: s.elapsed, retry_after_seconds: 60 },
            isError: false
          });
        }
        if (name === "mike_ingest_document") {
          const body = {};
          for (const k of ["text", "url", "drive_file_id", "file_base64", "filename", "mime_type", "source_tag", "title", "source_url", "doc_type"]) {
            if (args[k] != null && args[k] !== "") body[k] = args[k];
          }
          if (args.force === true) body.force = true;
          if (!body.text && !body.url && !body.file_base64) {
            return ok({ content: [{ type: "text", text: "Provide one of: text, url, or file_base64. For a Google Drive file, read its contents first (via your Drive access) and pass them as text or file_base64." }], isError: true });
          }
          if (!env.MIKE_BACKEND_URL || !env.CONNECTOR_API_KEY) {
            return ok({ content: [{ type: "text", text: "Ingestion backend not configured (MIKE_BACKEND_URL / CONNECTOR_API_KEY)." }], isError: true });
          }
          try {
            const r = await fetch(env.MIKE_BACKEND_URL.replace(/\/$/, "") + "/kb/ingest", {
              method: "POST",
              headers: { "content-type": "application/json", "x-connector-key": env.CONNECTOR_API_KEY },
              body: JSON.stringify(body)
            });
            const t = await r.text();
            let out;
            try { out = JSON.parse(t); } catch (e) { out = null; }
            if (!r.ok || !out || out.error) {
              return ok({ content: [{ type: "text", text: "Ingest failed (" + r.status + "): " + ((out && out.error) || t.slice(0, 300)) }], isError: true });
            }
            const msg = "Ingested “" + (out.title || "document") + "” into Mike's knowledge base.\nstatus=" + out.status + ", chunks=" + out.chunks + ", source_tag=" + out.source_tag + (out.ocr_used ? ", OCR=yes" : "") + ".\nIt is now retrievable by ask_mike, with citations back to this document.";
            return ok({ content: [{ type: "text", text: msg }], structuredContent: { document_id: out.document_id, title: out.title || "document", status: out.status, chunks: out.chunks, source_tag: out.source_tag, ocr_used: !!out.ocr_used }, isError: false });
          } catch (e) {
            return ok({ content: [{ type: "text", text: "Ingest request error: " + (e && e.message || String(e)) }], isError: true });
          }
        }
        return ok({ content: [{ type: "text", text: "Unknown tool: " + name }], isError: true });
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } }),
        { headers: { "content-type": "application/json" } }
      );
    }
    return new Response("Not found", { status: 404 });
  }
};
var MikeJob = class {
  static {
    __name(this, "MikeJob");
  }
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/start") {
      const body = await request.json();
      const now = Date.now();
      const existing = await this.state.storage.get("job");
      if (existing && body.idempotencyKey && existing.idempotencyKey === body.idempotencyKey && existing.principal === body.principal) {
        return new Response(JSON.stringify({
          ok: true,
          reused: true,
          status: existing.status,
          requestedModel: existing.requestedModel || null,
          requestedProvider: existing.requestedProvider || null,
          requestedEffort: existing.requestedEffort || null
        }), { headers: { "content-type": "application/json" } });
      }
      const promptText = (body.prompt || "").toString();
      const receivedBytes = utf8ByteLength(promptText);
      const jobId = (body.jobId || "").toString() || crypto.randomUUID();
      try {
        if (existing) await clearJobPrompt(this.state.storage, this.env, existing);
        const persisted = await persistJobPrompt(this.state.storage, this.env, promptText, jobId);
        await this.state.storage.put("job", {
          status: "working",
          prompt: null,
          promptChunks: persisted.promptChunks,
          promptR2Key: persisted.promptR2Key,
          principal: (body.principal || "").toString(),
          idempotencyKey: body.idempotencyKey || null,
          requestedModel: body.model || null,
          requestedProvider: body.provider || null,
          requestedEffort: body.effort || null,
          backendJobId: jobId,
          created: now,
          startedAt: now
        });
      } catch (e) {
        const limitBytes = e && e.limit_bytes || DO_STORAGE_VALUE_LIMIT_BYTES;
        const gotBytes = e && e.received_bytes != null ? e.received_bytes : receivedBytes;
        const detail = e && e.message || "Failed to persist prompt";
        return payloadTooLargeResponse(limitBytes, gotBytes, detail);
      }
      await this.state.storage.setAlarm(now + 100);
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/status") {
      let job = await this.state.storage.get("job") || { status: "unknown" };
      const principal = request.headers.get("x-mike-principal") || "";
      if (job.status !== "unknown" && (!principal || principal !== job.principal)) {
        return new Response(JSON.stringify({ status: "unknown" }), { status: 403, headers: { "content-type": "application/json" } });
      }
      const maxJobAgeMs = Number(this.env.MAX_JOB_AGE_MS) || DEFAULT_MAX_JOB_AGE_MS;
      const jobAge = Date.now() - (job.startedAt || job.created || Date.now());
      if (job.status === "working" && jobAge >= maxJobAgeMs) {
        await clearJobPrompt(this.state.storage, this.env, job);
        job = stripPromptFromJob(job, {
          status: "error",
          error: "Mike Legal exceeded its maximum job age and was stopped. Please start a new request.",
          promptChunks: 0,
          promptR2Key: null,
          completedAt: (/* @__PURE__ */ new Date()).toISOString(),
          expiresAt: Date.now() + 24 * 60 * 60 * 1e3
        });
        await this.state.storage.put("job", job);
        await this.state.storage.setAlarm(job.expiresAt);
      }
      const elapsed = job.created ? Math.round((Date.now() - job.created) / 1e3) : null;
      let part = Number.parseInt(url.searchParams.get("part") || "1", 10);
      if (!Number.isFinite(part) || part < 1) part = 1;
      let totalParts = job.totalParts || 1;
      if (part > totalParts) part = totalParts;
      let resultText;
      if (job.status === "done") {
        if (job.totalParts) {
          resultText = await this.state.storage.get("result:" + part) || "";
        } else {
          const legacyText = job.text || "";
          totalParts = Math.max(1, Math.ceil(legacyText.length / 15000));
          if (part > totalParts) part = totalParts;
          resultText = legacyText.slice((part - 1) * 15000, part * 15000);
        }
      }
      return new Response(JSON.stringify({
        status: job.status,
        text: resultText,
        part,
        totalParts,
        error: job.error,
        elapsed,
        attempt: job.attempt,
        completedAt: job.completedAt || null,
        lastError: job.lastError || null,
        lastRetry: job.lastRetry || null,
        requestedModel: job.requestedModel || null,
        requestedProvider: job.requestedProvider || null,
        provider: job.provider || null,
        model: job.answerModel || null,
        fallback: job.fallback === true,
        fallbackDepth: Number.isFinite(job.fallbackDepth) ? job.fallbackDepth : null
      }), { headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  }
  async alarm() {
    const job = await this.state.storage.get("job");
    if (!job) return;
    if (job.status !== "working") {
      if (job.expiresAt && Date.now() >= job.expiresAt) await this.state.storage.deleteAll();
      return;
    }
    const attempt = job.attempt || 1;
    const RETRY_DELAY_MS = Number(this.env.RETRY_DELAY_MS) || 2e4;
    const MAX_JOB_AGE_MS = Number(this.env.MAX_JOB_AGE_MS) || DEFAULT_MAX_JOB_AGE_MS;
    const jobAge = Date.now() - (job.startedAt || job.created || Date.now());
    const backendJobId = job.backendJobId || crypto.randomUUID();
    const promptText = await readJobPrompt(this.state.storage, this.env, job);
    const activeJob = stripPromptFromJob(job, {
      attempt,
      backendJobId,
      attemptStartedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    await this.state.storage.put("job", activeJob);
    try {
      const result = await callMike(this.env, promptText, { jobId: backendJobId, model: activeJob.requestedModel || null, effort: activeJob.requestedEffort || null });
      if (result && result.status === "working") {
        await this.state.storage.put("job", stripPromptFromJob(activeJob, {
          status: "working",
          lastProgress: (/* @__PURE__ */ new Date()).toISOString()
        }));
        await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS);
        return;
      }
      if (result && result.status === "error") {
        const message = result.error || "Mike backend job failed";
        if (activeJob.requestedModel) {
          await clearJobPrompt(this.state.storage, this.env, activeJob);
          await this.state.storage.put("job", stripPromptFromJob(activeJob, {
            status: "error",
            error: message,
            attempt,
            promptChunks: 0,
            promptR2Key: null,
            expiresAt: Date.now() + 24 * 60 * 60 * 1e3
          }));
          await this.state.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1e3);
          return;
        }
        throw new Error(message);
      }
      const rawText = result && result.status === "done" ? result.text : "";
      if (!rawText || rawText.trim() === "") {
        throw new Error("empty response from Mike backend (possible upstream timeout)");
      }
      const text = preferCouncilSynthesis(rawText);
      const source = classifyAnswerSource(text);
      logCouncilCompletion({
        site: "MikeJob.alarm.completionMarker",
        source,
        answer_bytes: utf8ByteLength(text),
        answer_snapshot: text,
        job_id: backendJobId,
        attempt
      });
      if (!activeJob.requestedModel && promptRequestsCouncil(promptText) && !isCouncilSynthesis(text)) {
        throw new Error("council synthesis missing; refusing to complete with intake preamble");
      }
      const chunks = [];
      for (let i = 0; i < text.length; i += 15000) chunks.push(text.slice(i, i + 15000));
      if (!chunks.length) chunks.push("");
      for (let i = 0; i < chunks.length; i++) await this.state.storage.put("result:" + (i + 1), chunks[i]);
      const currentJob = await this.state.storage.get("job");
      if (!currentJob || currentJob.status !== "working") return;
      const expiresAt = Date.now() + 72 * 60 * 60 * 1e3;
      await clearJobPrompt(this.state.storage, this.env, activeJob);
      await this.state.storage.put("job", stripPromptFromJob(activeJob, {
        status: "done",
        promptChunks: 0,
        promptR2Key: null,
        totalParts: chunks.length,
        resultChars: text.length,
        answerSource: source,
        provider: result && result.provider || null,
        answerModel: result && result.model || null,
        fallback: !!(result && result.fallback === true),
        fallbackDepth: result && Number.isFinite(result.fallback_depth) ? result.fallback_depth : result && result.fallback === true ? null : 0,
        attempt,
        completedAt: (/* @__PURE__ */ new Date()).toISOString(),
        expiresAt
      }));
      await this.state.storage.setAlarm(expiresAt);
    } catch (e) {
      const msg = e && e.message || "unknown";
      const isTransient = msg.includes("AbortError") || msg.includes("abort") || msg.includes("empty response") || msg.includes("502") || msg.includes("503") || msg.includes("504") || msg.includes("524") || msg.includes("522") || msg.includes("520") || msg.includes("429") || msg.includes("fetch failed") || msg.toLowerCase().includes("network") || msg.toLowerCase().includes("timeout");
      if (isTransient) {
        if (jobAge < MAX_JOB_AGE_MS) {
          await this.state.storage.put("job", stripPromptFromJob(activeJob, {
            status: "working",
            attempt,
            lastRetry: (/* @__PURE__ */ new Date()).toISOString(),
            lastError: msg
          }));
          await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS);
        } else {
          const ageMin = Math.round(jobAge / 6e4);
          await clearJobPrompt(this.state.storage, this.env, activeJob);
          await this.state.storage.put("job", stripPromptFromJob(activeJob, {
            status: "error",
            error: "Mike Legal did not complete after " + ageMin + " minutes (" + attempt + " attempts). The service may be unavailable — please try again later.",
            attempt,
            promptChunks: 0,
            promptR2Key: null,
            expiresAt: Date.now() + 24 * 60 * 60 * 1e3
          }));
          await this.state.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1e3);
        }
      } else {
        await clearJobPrompt(this.state.storage, this.env, activeJob);
        await this.state.storage.put("job", stripPromptFromJob(activeJob, {
          status: "error",
          error: msg + (attempt > 1 ? " (after " + attempt + " attempts)" : ""),
          attempt,
          promptChunks: 0,
          promptR2Key: null,
          expiresAt: Date.now() + 24 * 60 * 60 * 1e3
        }));
        await this.state.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1e3);
      }
    }
  }
};
var MikeAuth = class {
  static {
    __name(this, "MikeAuth");
  }
  constructor(state) {
    this.state = state;
  }
  async putExpiring(key, value, expiresAt) {
    await this.state.storage.put(key, Object.assign({}, value, { expiresAt }));
    const current = await this.state.storage.get("nextExpiry");
    if (!current || expiresAt < current) {
      await this.state.storage.put("nextExpiry", expiresAt);
      await this.state.storage.setAlarm(expiresAt);
    }
  }
  validRedirect(uri) {
    try {
      const parsed = new URL(uri);
      return parsed.protocol === "https:" || parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    } catch (e) {
      return false;
    }
  }
  async issueTokens(principal, clientId) {
    const accessToken = await opaqueToken("mike_at");
    const refreshToken = await opaqueToken("mike_rt");
    const now = Date.now();
    await this.putExpiring("access:" + await sha256base64url(accessToken), { principal, clientId }, now + 24 * 60 * 60 * 1e3);
    await this.putExpiring("refresh:" + await sha256base64url(refreshToken), { principal, clientId }, now + 30 * 24 * 60 * 60 * 1e3);
    return { access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", expires_in: 86400 };
  }
  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
    if (url.pathname === "/register") {
      const redirects = Array.isArray(body.redirect_uris) ? [...new Set(body.redirect_uris.filter((x) => typeof x === "string" && this.validRedirect(x)))] : [];
      if (!redirects.length) return json({ error: "At least one valid HTTPS redirect URI is required." }, 400);
      const clientId = "mike-client-" + crypto.randomUUID();
      await this.state.storage.put("client:" + clientId, { redirectUris: redirects, createdAt: Date.now() });
      return json({ client_id: clientId, redirect_uris: redirects }, 201);
    }
    if (url.pathname === "/validate-client") {
      const client = await this.state.storage.get("client:" + (body.client_id || ""));
      const ok = !!client && client.redirectUris.includes(body.redirect_uri);
      return json({ ok }, ok ? 200 : 400);
    }
    if (url.pathname === "/authorize") {
      const client = await this.state.storage.get("client:" + (body.client_id || ""));
      if (!client || !client.redirectUris.includes(body.redirect_uri) || !body.code_challenge || !body.principal) return json({ error: "Invalid OAuth authorization request." }, 400);
      const code = await opaqueToken("mike_code");
      await this.putExpiring("code:" + await sha256base64url(code), {
        clientId: body.client_id,
        redirectUri: body.redirect_uri,
        codeChallenge: body.code_challenge,
        principal: body.principal
      }, Date.now() + 5 * 60 * 1e3);
      return json({ code });
    }
    if (url.pathname === "/token") {
      if (body.grant_type === "authorization_code") {
        if (!body.code || !body.code_verifier || !body.client_id || !body.redirect_uri) return json({ error: "invalid_request", error_description: "code, code_verifier, client_id, and redirect_uri are required." }, 400);
        const key = "code:" + await sha256base64url(body.code);
        const code = await this.state.storage.get(key);
        await this.state.storage.delete(key);
        const challenge = await sha256base64url(body.code_verifier);
        if (!code || code.expiresAt <= Date.now() || code.clientId !== body.client_id || code.redirectUri !== body.redirect_uri || code.codeChallenge !== challenge) return json({ error: "invalid_grant", error_description: "Invalid or expired authorization code." }, 400);
        return json(await this.issueTokens(code.principal, code.clientId));
      }
      if (body.grant_type === "refresh_token") {
        if (!body.refresh_token) return json({ error: "invalid_request", error_description: "refresh_token is required." }, 400);
        const key = "refresh:" + await sha256base64url(body.refresh_token);
        const refresh = await this.state.storage.get(key);
        await this.state.storage.delete(key);
        if (!refresh || refresh.expiresAt <= Date.now() || body.client_id && refresh.clientId !== body.client_id) return json({ error: "invalid_grant", error_description: "Invalid or expired refresh token." }, 400);
        return json(await this.issueTokens(refresh.principal, refresh.clientId));
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    if (url.pathname === "/validate") {
      if (!body.access_token) return json({ error: "invalid_token" }, 401);
      const access = await this.state.storage.get("access:" + await sha256base64url(body.access_token));
      if (!access || access.expiresAt <= Date.now()) return json({ error: "invalid_token" }, 401);
      return json({ principal: access.principal, client_id: access.clientId });
    }
    return new Response("not found", { status: 404 });
  }
  async alarm() {
    const now = Date.now();
    const rows = await this.state.storage.list();
    let next = null;
    for (const [key, value] of rows) {
      if (key === "nextExpiry" || !value || !value.expiresAt) continue;
      if (value.expiresAt <= now) await this.state.storage.delete(key);
      else if (next == null || value.expiresAt < next) next = value.expiresAt;
    }
    if (next != null) {
      await this.state.storage.put("nextExpiry", next);
      await this.state.storage.setAlarm(next);
    } else {
      await this.state.storage.delete("nextExpiry");
    }
  }
};
export {
  MikeAuth,
  MikeJob,
  worker_default as default
};
