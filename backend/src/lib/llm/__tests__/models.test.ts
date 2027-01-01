import assert from "node:assert/strict";
import test from "node:test";
import {
  CLAUDE_LOW_MODELS,
  CLAUDE_MAIN_MODELS,
  CLAUDE_MID_MODELS,
  DEFAULT_MAIN_MODEL,
  DEFAULT_TITLE_MODEL,
  GEMINI_LOW_MODELS,
  GEMINI_MAIN_MODELS,
  GEMINI_MID_MODELS,
  OPENAI_MAIN_MODELS,
  OPENAI_MID_MODELS,
  FUGU_MAIN_MODELS,
  MODEL_CONTEXT_TOKENS,
  resolveModel,
} from "../models";
import { COUNCIL_JUDGE, COUNCIL_MEMBERS } from "../council";
import { tokenPriceForModel } from "../pricing";

test("CLAUDE_MAIN_MODELS lists Fable 5.2 first and keeps Fable 5.1 and Fable 5 selectable", () => {
  assert.equal(CLAUDE_MAIN_MODELS[0], "claude-fable-5-2");
  assert.equal(CLAUDE_MAIN_MODELS.includes("claude-fable-5-1"), true);
  assert.equal(CLAUDE_MAIN_MODELS.includes("claude-fable-5"), true);
  assert.equal(
    resolveModel("claude-fable-5-2", DEFAULT_MAIN_MODEL),
    "claude-fable-5-2",
  );
  assert.equal(
    resolveModel("claude-fable-5-1", DEFAULT_MAIN_MODEL),
    "claude-fable-5-1",
  );
  assert.equal(DEFAULT_MAIN_MODEL, "gemini-4-carbon");
  assert.equal(
    tokenPriceForModel("claude-fable-5-2")?.inputUsdPerMillion,
    8,
  );
  assert.equal(
    tokenPriceForModel("claude-fable-5-2")?.outputUsdPerMillion,
    40,
  );
});

test("CLAUDE_MAIN_MODELS lists Opus 5.5 above Opus 5 and Opus 4.8", () => {
  const opus55 = CLAUDE_MAIN_MODELS.indexOf("claude-opus-5-5");
  const opus5 = CLAUDE_MAIN_MODELS.indexOf("claude-opus-5");
  const opus48 = CLAUDE_MAIN_MODELS.indexOf("claude-opus-4-8");
  assert.ok(opus55 >= 0);
  assert.ok(opus5 > opus55);
  assert.ok(opus48 > opus5);
  assert.equal(
    resolveModel("claude-opus-5-5", DEFAULT_MAIN_MODEL),
    "claude-opus-5-5",
  );
  assert.equal(resolveModel("claude-opus-5", DEFAULT_MAIN_MODEL), "claude-opus-5");
  assert.equal(DEFAULT_MAIN_MODEL, "gemini-4-carbon");
});

test("title/low tier uses stable gemini-3.1-flash-lite; retired preview id falls back", () => {
  assert.equal(DEFAULT_TITLE_MODEL, "gemini-3.1-flash-lite");
  assert.deepEqual([...GEMINI_LOW_MODELS], ["gemini-3.1-flash-lite"]);
  assert.equal(
    resolveModel("gemini-3.1-flash-lite", DEFAULT_TITLE_MODEL),
    "gemini-3.1-flash-lite",
  );
  // Saved preferences that still hold the shut-down preview id resolve to the default.
  assert.equal(
    resolveModel("gemini-3.1-flash-lite-preview", DEFAULT_TITLE_MODEL),
    "gemini-3.1-flash-lite",
  );
});

test("frontier refresh adds verified selectable ids and moves Claude tiers", () => {
  assert.equal(GEMINI_MAIN_MODELS[0], "gemini-helium");
  assert.equal(GEMINI_MAIN_MODELS[1], "gemini-4-neon");
  assert.equal(GEMINI_MAIN_MODELS.includes("gemini-4-argon"), true);
  assert.equal(GEMINI_MAIN_MODELS.includes("gemini-4-carbon"), true);
  assert.equal(
    resolveModel("gemini-4-argon", DEFAULT_MAIN_MODEL),
    "gemini-4-argon",
  );

  assert.equal(OPENAI_MAIN_MODELS[0], "gpt-6.3-astra");
  assert.equal(OPENAI_MAIN_MODELS.includes("gpt-6.2-astra"), true);
  assert.equal(OPENAI_MAIN_MODELS.includes("gpt-6-astra"), true);
  assert.equal(OPENAI_MAIN_MODELS.includes("gpt-6.1-sol"), true);
  assert.equal(OPENAI_MAIN_MODELS.includes("gpt-6-sol"), true);
  assert.ok(
    OPENAI_MAIN_MODELS.indexOf("gpt-6.1-sol") <
      OPENAI_MAIN_MODELS.indexOf("gpt-6-sol"),
  );
  assert.equal(resolveModel("gpt-6.1-sol", DEFAULT_MAIN_MODEL), "gpt-6.1-sol");
  assert.equal(resolveModel("gpt-6-sol", DEFAULT_MAIN_MODEL), "gpt-6-sol");

  assert.equal(CLAUDE_MAIN_MODELS.includes("claude-sonnet-5-5"), true);
  assert.ok(
    CLAUDE_MAIN_MODELS.indexOf("claude-sonnet-5-5") <
      CLAUDE_MAIN_MODELS.indexOf("claude-sonnet-4-6"),
  );
  assert.deepEqual([...CLAUDE_MID_MODELS], ["claude-sonnet-5-6", "claude-sonnet-5-5"]);
  assert.deepEqual([...CLAUDE_LOW_MODELS], ["claude-haiku-5-5"]);
  assert.equal(
    resolveModel("claude-haiku-5-5", DEFAULT_TITLE_MODEL),
    "claude-haiku-5-5",
  );
  assert.equal(
    resolveModel("claude-haiku-4-5", DEFAULT_TITLE_MODEL),
    "claude-haiku-4-5",
  );

  assert.equal(CLAUDE_MAIN_MODELS[0], "claude-fable-5-2");
  assert.equal(DEFAULT_MAIN_MODEL, "gemini-4-carbon");
  assert.deepEqual(COUNCIL_MEMBERS, [
    "claude-fable-5-2",
    "gpt-6.3-astra",
    "gemini-4-carbon",
    "grok-4.7",
  ]);
  assert.equal(COUNCIL_JUDGE, "claude-opus-5-5");
});

test("gemini-4-argon price is $2/$10 through Nov 30 and $4/$20 from Dec 1", () => {
  const intro = tokenPriceForModel(
    "gemini-4-argon",
    new Date("2026-11-01T00:00:00.000Z"),
  );
  const standard = tokenPriceForModel(
    "gemini-4-argon",
    new Date("2026-12-01T00:00:00.000Z"),
  );
  assert.equal(intro?.inputUsdPerMillion, 2);
  assert.equal(intro?.outputUsdPerMillion, 10);
  assert.equal(standard?.inputUsdPerMillion, 4);
  assert.equal(standard?.outputUsdPerMillion, 20);
  assert.equal(
    tokenPriceForModel("gpt-6.1-sol")?.inputUsdPerMillion,
    2,
  );
  assert.equal(
    tokenPriceForModel("claude-sonnet-5-5")?.outputUsdPerMillion,
    10,
  );
  assert.equal(
    tokenPriceForModel("claude-haiku-5-5")?.inputUsdPerMillion,
    0.1,
  );
});

test("December 2026 refresh: new ids resolve, tiers lead with the new mid models", () => {
  for (const id of [
    "gpt-6.3-astra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gemini-4-neon",
    "gemini-4-hydrogen",
  ]) {
    assert.equal(resolveModel(id, DEFAULT_MAIN_MODEL), id, id);
  }
  assert.deepEqual([...OPENAI_MID_MODELS], ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-5.4"]);
  assert.equal(GEMINI_MID_MODELS[0], "gemini-4-hydrogen");
  assert.equal(GEMINI_MID_MODELS.includes("gemini-3-flash-preview"), true);
  // Saved legacy mid-tier preferences still load.
  assert.equal(resolveModel("gpt-5.4", "gpt-6.2-sol"), "gpt-5.4");
  assert.equal(resolveModel("gemini-3.5-flash", "gemini-4-hydrogen"), "gemini-3.5-flash");
  // Unpinned chain and title default are unchanged by this refresh.
  assert.equal(DEFAULT_MAIN_MODEL, "gemini-4-carbon");
});

test("retired Sakana Fugu ids are not selectable", () => {
  const catalogs = [
    ...CLAUDE_MAIN_MODELS,
    ...CLAUDE_MID_MODELS,
    ...CLAUDE_LOW_MODELS,
    ...GEMINI_MAIN_MODELS,
    ...GEMINI_MID_MODELS,
    ...OPENAI_MAIN_MODELS,
    ...OPENAI_MID_MODELS,
  ];
  for (const id of FUGU_MAIN_MODELS) {
    assert.equal(resolveModel(id, DEFAULT_MAIN_MODEL), DEFAULT_MAIN_MODEL, id);
    assert.equal(resolveModel(id, DEFAULT_TITLE_MODEL), DEFAULT_TITLE_MODEL, id);
    assert.equal(catalogs.includes(id as never), false, id);
  }
});

test("January 2027 frontier ids resolve, price, and lead the Claude mid tier", () => {
  assert.ok(
    CLAUDE_MAIN_MODELS.indexOf("claude-opus-5-6") <
      CLAUDE_MAIN_MODELS.indexOf("claude-opus-5-5"),
  );
  assert.ok(
    CLAUDE_MAIN_MODELS.indexOf("claude-sonnet-5-6") <
      CLAUDE_MAIN_MODELS.indexOf("claude-sonnet-5-5"),
  );
  assert.equal(GEMINI_MAIN_MODELS[0], "gemini-helium");
  assert.deepEqual([...CLAUDE_MID_MODELS], ["claude-sonnet-5-6", "claude-sonnet-5-5"]);
  for (const id of ["claude-opus-5-6", "claude-sonnet-5-6", "gemini-helium"] as const) {
    assert.equal(resolveModel(id, DEFAULT_MAIN_MODEL), id, id);
  }
  // Saved Sonnet 5.5 mid-tier preferences still load.
  assert.equal(resolveModel("claude-sonnet-5-5", "claude-sonnet-5-6"), "claude-sonnet-5-5");
  assert.deepEqual(
    [
      tokenPriceForModel("claude-opus-5-6")?.inputUsdPerMillion,
      tokenPriceForModel("claude-opus-5-6")?.outputUsdPerMillion,
    ],
    [4, 20],
  );
  assert.deepEqual(
    [
      tokenPriceForModel("claude-sonnet-5-6")?.inputUsdPerMillion,
      tokenPriceForModel("claude-sonnet-5-6")?.outputUsdPerMillion,
    ],
    [2, 10],
  );
  assert.deepEqual(
    [
      tokenPriceForModel("gemini-helium")?.inputUsdPerMillion,
      tokenPriceForModel("gemini-helium")?.outputUsdPerMillion,
    ],
    [1.5, 7.5],
  );
  assert.equal(MODEL_CONTEXT_TOKENS["claude-opus-5-6"], 1_000_000);
  assert.equal(MODEL_CONTEXT_TOKENS["claude-sonnet-5-6"], 1_000_000);
  assert.equal(MODEL_CONTEXT_TOKENS["gemini-helium"], 1_048_576);
  assert.match(tokenPriceForModel("gemini-helium")?.note ?? "", /minimal/);
  assert.match(tokenPriceForModel("gemini-helium")?.note ?? "", /xhigh/);
  // Council judge and the unpinned primary stay on the previous ids.
  assert.equal(COUNCIL_JUDGE, "claude-opus-5-5");
  assert.equal(DEFAULT_MAIN_MODEL, "gemini-4-carbon");
});

test("December 2026 prices match the provider pricing pages", () => {
  const dec = new Date("2026-12-01T12:00:00.000Z");
  const nov = new Date("2026-11-15T12:00:00.000Z");
  const rate = (id: string, on = dec) => {
    const p = tokenPriceForModel(id, on);
    return p ? [p.inputUsdPerMillion, p.outputUsdPerMillion] : null;
  };
  assert.deepEqual(rate("gpt-6.3-astra"), [8, 40]);
  assert.deepEqual(rate("gpt-6.2-astra"), [8, 40]);
  assert.deepEqual(rate("gpt-6.2-sol"), [2, 10]);
  assert.deepEqual(rate("gpt-6.1-terra"), [1, 5]);
  assert.deepEqual(rate("gemini-4-neon"), [3, 15]);
  assert.deepEqual(rate("gemini-4-hydrogen"), [1.5, 7.5]);
  assert.deepEqual(rate("gemini-4-carbon"), [4, 20]);
  assert.deepEqual(rate("gemini-4-carbon", nov), [2, 10]);
  assert.match(tokenPriceForModel("gpt-6.2-astra", dec)?.note ?? "", /272K/);
});
