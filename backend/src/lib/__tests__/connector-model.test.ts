import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { shouldAutoConveneCouncil } from "../councilCompletion";
import { ConnectorJobManager, readMikeSseResult } from "../connectorJobs";
import {
  COUNCIL_TOOLS,
  buildSystemPrompt,
  systemPromptForPinnedModel,
} from "../chatTools";
import {
  connectorModelAllowedValues,
  parseConnectorModelChoice,
} from "../connectorModelChoice";
import {
  chatModelsForRequest,
  resetRoutingHealthForTests,
  resolveModelChain,
  runChatModelAttempts,
} from "../llm";

const saved = {
  LLM_MODEL: process.env.LLM_MODEL,
  LLM_FALLBACK_MODEL: process.env.LLM_FALLBACK_MODEL,
  SPONSOR_CI_MODE: process.env.SPONSOR_CI_MODE,
};

afterEach(() => {
  resetRoutingHealthForTests();
  for (const key of ["LLM_MODEL", "LLM_FALLBACK_MODEL", "SPONSOR_CI_MODE"] as const) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("connector model aliases resolve to the current ids", () => {
  // Exact rollback ids stay pinnable after the alias moves to GPT-6.3 Astra.
  assert.deepEqual(parseConnectorModelChoice("gpt-6-astra"), {
    ok: true,
    model: "gpt-6-astra",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice(undefined), {
    ok: true,
    model: undefined,
    provider: undefined,
  });
  assert.deepEqual(parseConnectorModelChoice("gemini"), {
    ok: true,
    model: "gemini-4-carbon",
    provider: "google",
  });
  assert.deepEqual(parseConnectorModelChoice(" Claude "), {
    ok: true,
    model: "claude-fable-5-2",
    provider: "anthropic",
  });
  assert.deepEqual(parseConnectorModelChoice("gpt-6.2-astra"), {
    ok: true,
    model: "gpt-6.2-astra",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice("gpt-6.3-astra"), {
    ok: true,
    model: "gpt-6.3-astra",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice("openai"), {
    ok: true,
    model: "gpt-6.3-astra",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice("gpt"), {
    ok: true,
    model: "gpt-6.3-astra",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice("grok"), {
    ok: true,
    model: "grok-4.7",
    provider: "xai",
  });
  assert.deepEqual(parseConnectorModelChoice("gpt-6.1-sol"), {
    ok: true,
    model: "gpt-6.1-sol",
    provider: "openai",
  });
  assert.deepEqual(parseConnectorModelChoice("kimi-k3.1-pro"), {
    ok: true,
    model: "kimi-k3.1-pro",
    provider: "moonshot",
  });
  assert.equal(parseConnectorModelChoice("claude-opus-5-5").ok, true);
  assert.deepEqual(parseConnectorModelChoice("claude-opus-5-6"), {
    ok: true,
    model: "claude-opus-5-6",
    provider: "anthropic",
  });
  assert.deepEqual(parseConnectorModelChoice("claude-sonnet-5-6"), {
    ok: true,
    model: "claude-sonnet-5-6",
    provider: "anthropic",
  });
  assert.deepEqual(parseConnectorModelChoice("gemini-helium"), {
    ok: true,
    model: "gemini-helium",
    provider: "google",
  });
  assert.equal(parseConnectorModelChoice("fugu-ultra-20260615").ok, false);
  assert.equal(parseConnectorModelChoice("fugu-20260615").ok, false);
});

test("an unknown connector model is rejected with the allowed values", () => {
  const parsed = parseConnectorModelChoice("claude-haiku");
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.match(parsed.detail, /Unknown model "claude-haiku"/);
  assert.deepEqual(parsed.allowed, connectorModelAllowedValues());
  for (const allowed of [
    "gemini-4-carbon",
    "gemini",
    "claude-fable-5-2",
    "claude-opus-5-5",
    "gpt-6-astra",
    "grok-4.7",
  ]) {
    assert.match(parsed.detail, new RegExp(allowed));
  }
});

test("the worker schema lists the same model ids and aliases", () => {
  const worker = fs.readFileSync(
    path.resolve(__dirname, "../../../../connectors/mike-assistant/worker.js"),
    "utf8",
  );
  for (const allowed of connectorModelAllowedValues()) {
    assert.match(worker, new RegExp(`"${allowed}"`));
  }
});

test("omitting model keeps the default chain, including under Sponsor-CI", () => {
  resetRoutingHealthForTests();
  delete process.env.LLM_MODEL;
  delete process.env.LLM_FALLBACK_MODEL;
  process.env.SPONSOR_CI_MODE = "1";
  const chain = chatModelsForRequest({
    strictModel: false,
    model: "gemini-4-carbon",
  });
  assert.equal(chain.strict, false);
  assert.deepEqual(chain.models, resolveModelChain());
  assert.deepEqual(chain.models, [
    "gemini-4-carbon",
    "grok-4.7",
    "nvidia/nemotron-3-ultra-550b-a55b",
  ]);
  assert.equal(
    chain.models.some((id) => id.startsWith("claude") || id.startsWith("gpt-")),
    false,
  );
});

test("a strict pin of gpt-6.3-astra falls back only when the API rejects the model", async () => {
  const seen: string[] = [];
  const result = await runChatModelAttempts({
    models: ["gpt-6.3-astra"],
    strict: true,
    invoke: async (model) => {
      seen.push(model);
      if (model === "gpt-6.3-astra") {
        throw new Error(
          'OpenAI request failed (404): {"error":{"code":"model_not_found","message":"The model gpt-6.3-astra does not exist"}}',
        );
      }
      return { fullText: "reviewed" };
    },
  });
  assert.deepEqual(seen, ["gpt-6.3-astra", "gpt-6.2-astra"]);
  assert.equal(result.providerMetadata?.model_name, "gpt-6.2-astra");
  assert.equal(result.providerMetadata?.fallback_depth, 1);

  const timed: string[] = [];
  await assert.rejects(
    () =>
      runChatModelAttempts({
        models: ["gpt-6.3-astra"],
        strict: true,
        invoke: async (model) => {
          timed.push(model);
          throw new Error("OpenAI request failed (504): timed out");
        },
      }),
    /Model gpt-6\.3-astra failed with no fallback/,
  );
  assert.deepEqual(timed, ["gpt-6.3-astra"]);
});

test("an explicit model is the only attempt and a failure does not fall back", async () => {
  const seen: string[] = [];
  await assert.rejects(
    () =>
      runChatModelAttempts({
        models: ["gemini-4-carbon", "claude-fable-5-2", "gpt-6-astra"],
        strict: true,
        invoke: async (model) => {
          seen.push(model);
          throw new Error("Gemini error: timed out");
        },
      }),
    /Model gemini-4-carbon failed with no fallback: Gemini error: timed out/,
  );
  assert.deepEqual(seen, ["gemini-4-carbon"]);
});

test("the default chain still falls back and reports the model that answered", async () => {
  resetRoutingHealthForTests();
  const seen: string[] = [];
  const result = await runChatModelAttempts({
    models: ["claude-fable-5-2", "claude-opus-5-5", "gpt-6-astra"],
    strict: false,
    invoke: async (model) => {
      seen.push(model);
      if (model !== "gpt-6-astra") throw new Error(`timeout from ${model}`);
      return { fullText: "the indemnity is mutual" };
    },
  });
  assert.deepEqual(seen, [
    "claude-fable-5-2",
    "claude-opus-5-5",
    "gpt-6-astra",
  ]);
  assert.equal(result.providerMetadata?.provider_name, "openai");
  assert.equal(result.providerMetadata?.model_name, "gpt-6-astra");
  assert.equal(result.providerMetadata?.fallback_depth, 2);
  assert.deepEqual(result.providerMetadata?.attempted_models, seen);
});

test("SSE answers carry the provider and model that produced them", async () => {
  const response = new Response(
    [
      'data: {"type":"content_delta","text":"Reviewed."}',
      'data: {"type":"provider_metadata","provider_name":"openai","model_name":"gpt-6-astra","fallback":true,"fallback_depth":2}',
      "data: [DONE]",
      "",
    ].join("\n\n"),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
  const result = await readMikeSseResult(response);
  assert.equal(result.text, "Reviewed.");
  assert.equal(result.provider, "openai");
  assert.equal(result.model, "gpt-6-astra");
  assert.equal(result.fallback, true);
  assert.equal(result.fallback_depth, 2);
});

test("connector jobs persist the answering model for a later poll", async () => {
  const manager = new ConnectorJobManager(async () => ({
    text: "Reviewed.",
    provider: "google",
    model: "gemini-4-carbon",
    fallback: false,
    fallback_depth: 0,
  }));
  manager.startOrGet("job-model", "Review", { model: "gemini-4-carbon" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const done = manager.startOrGet("job-model", "Review");
  assert.equal(done.status, "done");
  if (done.status !== "done") return;
  assert.equal(done.text, "Reviewed.");
  assert.equal(done.provider, "google");
  assert.equal(done.model, "gemini-4-carbon");
  assert.equal(done.fallback, false);
  assert.equal(done.fallback_depth, 0);
});

test("a pinned model plus council keywords makes exactly one model call", async () => {
  const pinned = "gemini-4-carbon";
  const prompt =
    "Do not convene the council. Convene the five-seat council. min_quorum 3. Run the legal council.";
  const calls: string[] = [];
  assert.equal(
    shouldAutoConveneCouncil({
      pinned: true,
      prompt,
      councilRan: false,
      answer: "",
    }),
    false,
  );
  const pinnedTools = COUNCIL_TOOLS.filter(
    (tool) => tool.function.name !== "convene_council",
  );
  assert.equal(pinnedTools.length, 0);
  const promptText = systemPromptForPinnedModel(buildSystemPrompt(false));
  assert.equal(promptText.includes("convene_council is not available"), true);
  assert.equal(/LEGAL COUNCIL:/.test(promptText), false);

  const selection = chatModelsForRequest({ strictModel: true, model: pinned });
  const result = await runChatModelAttempts({
    models: selection.models,
    strict: selection.strict,
    invoke: async (model) => {
      calls.push(model);
      return { fullText: "Indemnity is mutual." };
    },
  });
  assert.deepEqual(calls, [pinned]);
  assert.deepEqual(result.providerMetadata?.attempted_models, [pinned]);
  assert.equal(result.providerMetadata?.fallback_depth, 0);

  const manager = new ConnectorJobManager(async () => ({
    text: "Indemnity is mutual.",
    provider: "google",
    model: pinned,
    fallback: false,
    fallback_depth: 0,
  }));
  manager.startOrGet("job-pinned-council", prompt, { model: pinned });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const done = manager.startOrGet("job-pinned-council", prompt);
  assert.equal(done.status, "done");
  if (done.status !== "done") return;
  assert.equal(done.text, "Indemnity is mutual.");
  assert.equal(done.model, pinned);
  assert.equal(done.fallback, false);
});
