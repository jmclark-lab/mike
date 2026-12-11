import assert from "node:assert/strict";
import test from "node:test";
import {
  insertOpenAIFlagshipFallback,
  isOpenAIModelRejected,
} from "../openaiModelRejection";

test("model rejection matches an unknown OpenAI id and not a timeout", () => {
  assert.equal(
    isOpenAIModelRejected(
      new Error('OpenAI request failed (404): {"error":{"code":"model_not_found"}}'),
    ),
    true,
  );
  assert.equal(
    isOpenAIModelRejected(new Error("The model gpt-6.3-astra does not exist")),
    true,
  );
  assert.equal(
    isOpenAIModelRejected(new Error("OpenAI request failed (504): timed out")),
    false,
  );
  assert.equal(
    isOpenAIModelRejected(new Error("OpenAI request failed (429): rate limit")),
    false,
  );
  assert.equal(isOpenAIModelRejected(new Error("empty response from gpt-6.3-astra")), false);
});

test("the flagship fallback is inserted only after a rejection of gpt-6.3-astra", () => {
  const chain = ["gpt-6.3-astra", "grok-4.7"];
  assert.equal(
    insertOpenAIFlagshipFallback(chain, 0, new Error("model_not_found")),
    "gpt-6.2-astra",
  );
  assert.deepEqual(chain, ["gpt-6.3-astra", "gpt-6.2-astra", "grok-4.7"]);
  const other = ["gemini-4-carbon"];
  assert.equal(
    insertOpenAIFlagshipFallback(other, 0, new Error("model_not_found")),
    null,
  );
  assert.deepEqual(other, ["gemini-4-carbon"]);
});
