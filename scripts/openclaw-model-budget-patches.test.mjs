import assert from "node:assert/strict";
import { test } from "node:test";
import {
  patchIsolatedModelBudget,
  patchReviewModelBudget,
  patchSummaryModelBudget,
  patchMediaToolModelBudget,
  patchImageModelBudget,
} from "./openclaw-model-budget-patches.mjs";

const imports = {
  contextImport: 'import { context as livingbotContextTokens } from "./context.mjs";',
  limitsImport: 'import { limits as livingbotSessionContextLimits } from "./limits.mjs";',
};
const review = [
  "async function runSkillWorkshopReview(e) {",
  "\treturn runEmbeddedAgent({",
  "\t\t\t...e,",
  "\t\t\tcontextTokenBudget: 16384,",
  "\t\t\tstreamParams: { maxTokens: 2048 },",
  '\t\t\ttoolsAllow: ["skill_workshop"],',
  "\t});",
  "}",
  "function readReview(e, s, r) {",
  "\tasync function prepare(t, r, a, s) {",
  "\treturn openModelContext({",
  "\t\t\t\tlimits: {",
  "\t\t\t\t\tmaxBytes: 32768,",
  "\t\t\t\t\tmaxEvents: 64,",
  '\t\t\t\t\ttoolResultOverflow: "omit"',
  "\t\t\t\t},",
  "\t});",
  "\t}",
  '\treturn prepare(null, () => {}, () => {}, "synthetic-db-identity");',
  "}",
].join("\n");
const isolated = [
  "function resolveIsolatedStreamParams({ answerTokenBudget: e, streamParams: t, thinkLevel: n }, r) {",
  "\tlet i = e ?? t?.maxTokens;",
  "\tif (i === void 0) return t;",
  "\tconst a = r?.maxTokens ?? Number.POSITIVE_INFINITY;",
  '\tif (e !== void 0 && r?.reasoning && n !== "off") i = adjustMaxTokensForThinking(e, a, "medium").maxTokens;',
  "\treturn { ...t, maxTokens: Math.min(i, a, t?.maxTokens ?? i) };",
  "}",
].join("\n");
const summary = [
  "async function generateSummary(e, t, n, r, i, a, o, s, c, l, u, d) {",
  '\tconst f = Math.min(Math.floor((d?.kind === "turn-prefix" ? .5 : .8) * n), t.maxTokens > 0 ? t.maxTokens : Number.POSITIVE_INFINITY);',
  "\treturn runSummarizationCompletion({ model: t, maxTokens: f });",
  "}",
].join("\n");
const mediaTools = [
  "function imageRequest(e, d) {",
  "\treturn {",
  "\t\t\t\tprompt: e.prompt,",
  "\t\t\t\tmaxTokens: 4096,",
  "\t\t\t\ttimeoutMs: d,",
  "\t};",
  "}",
  "function resolvePdfToolMaxTokens(e) {",
  "\treturn Math.min(4096, asPositiveFiniteNumber(e) ?? 4096);",
  "}",
].join("\n");
const image = [
  "function imageBudget(e, p) {",
  "\t\tconst C = Math.min(e.maxTokens ?? 4096, asPositiveFiniteNumber(p.maxTokens) ?? Number.POSITIVE_INFINITY);",
  "\treturn C;",
  "}",
].join("\n");

test("review inherits chat configuration and reads long evidence under the same transcript limits", async () => {
  const patched = patchReviewModelBudget(review, imports).replace(/^import .*;\n/gm, "");
  const { run, read } = new Function(
    "runEmbeddedAgent", "openModelContext", "livingbotContextTokens", "livingbotSessionContextLimits",
    `${patched}\nreturn { run: runSkillWorkshopReview, read: readReview };`,
  )(
    (params) => params,
    (params) => params,
    ({ cfg, provider, model, fallbackContextTokens }) =>
      cfg.models.providers[provider].models.find((row) => row.id === model)?.contextWindow ?? fallbackContextTokens,
    ({ contextTokenBudget }) => ({
      maxBytes: Math.min(67_108_864, Math.max(1024, (contextTokenBudget ?? 128_000) * 8)),
      maxEvents: 10_000,
    }),
  );
  for (const contextWindow of [32_000, 1_000_000]) {
    const config = { models: { providers: { synthetic: { models: [{ id: "example", contextWindow }] } } } };
    const input = { config, provider: "synthetic", model: "example", sessionId: "example-session" };
    const result = await run(input);
    assert.equal(result.config, config);
    assert.equal(result.contextTokenBudget, undefined);
    assert.equal(result.streamParams, undefined);
    assert.deepEqual(result.toolsAllow, ["skill_workshop"]);
    const { limits } = await read({
      config, ctx: { modelProviderId: "synthetic", modelId: "example" },
    }, config, {});
    assert.equal(limits.maxBytes, contextWindow * 8);
    assert.equal(limits.maxEvents, 10_000);
    assert.equal(limits.toolResultOverflow, "omit");
    assert.ok(limits.maxBytes > Buffer.byteLength("完整保留的必要上下文。".repeat(1000)));
  }
});

test("all core helper completions use the selected model output limit and preserve transport options", () => {
  const run = new Function("adjustMaxTokensForThinking",
    `${patchIsolatedModelBudget(isolated)}\nreturn resolveIsolatedStreamParams;`,
  )(() => { throw new Error("Core helpers must not substitute a thinking token budget"); });
  for (const purpose of ["skill-diet", "conversation-label", "progress-narration", "capture-summary", "composer-prediction"]) {
    for (const maxTokens of [768, 65_536]) {
      const result = run({
        purpose, answerTokenBudget: 160, thinkLevel: "high",
        streamParams: { maxTokens: 2048, temperature: 0.3 },
      }, { maxTokens, reasoning: true });
      assert.deepEqual(result, { maxTokens, temperature: 0.3 });
    }
  }
  assert.deepEqual(run({}, { maxTokens: 65_536 }), { maxTokens: 65_536 });
});

test("explicit plugin completion budgets and runtime-owned calls without model metadata retain their contract", () => {
  const run = new Function("adjustMaxTokensForThinking",
    `${patchIsolatedModelBudget(isolated)}\nreturn resolveIsolatedStreamParams;`,
  )((tokens) => ({ maxTokens: tokens * 2 }));
  assert.deepEqual(run({
    purpose: "plugin-completion", answerTokenBudget: 1000, thinkLevel: "off",
    streamParams: { temperature: 0.2 },
  }, { maxTokens: 65_536 }), { temperature: 0.2, maxTokens: 1000 });
  assert.deepEqual(run({ answerTokenBudget: 160, thinkLevel: "off" }), { maxTokens: 160 });
});

test("compaction output follows the summarizer model rather than the compaction trigger reserve", async () => {
  const run = new Function("runSummarizationCompletion",
    `${patchSummaryModelBudget(summary)}\nreturn generateSummary;`,
  )((params) => params);
  for (const maxTokens of [1000, 65_536]) {
    const model = { maxTokens };
    for (const instructions of [undefined, { kind: "turn-prefix" }]) {
      const result = await run([], model, 4096, null, null, null, null, null, null, null, null, instructions);
      assert.equal(result.maxTokens, maxTokens);
      assert.equal(result.model, model);
    }
  }
});

test("image and PDF analysis use model limits while explicit adapter requests stay bounded", () => {
  const positive = (value) => Number.isFinite(value) && value > 0 ? value : undefined;
  const tools = new Function("asPositiveFiniteNumber",
    `${patchMediaToolModelBudget(mediaTools)}\nreturn { imageRequest, pdfBudget: resolvePdfToolMaxTokens };`,
  )(positive);
  const imageBudget = new Function("asPositiveFiniteNumber",
    `${patchImageModelBudget(image)}\nreturn imageBudget;`,
  )(positive);
  assert.deepEqual(tools.imageRequest({ prompt: "Read the figure" }, 1000),
    { prompt: "Read the figure", timeoutMs: 1000 });
  for (const maxTokens of [768, 65_536]) {
    assert.equal(tools.pdfBudget(maxTokens), maxTokens);
    assert.equal(imageBudget({}, { maxTokens }), maxTokens);
    assert.equal(imageBudget({ maxTokens: 150 }, { maxTokens }), 150);
    assert.equal(imageBudget({ maxTokens: 100_000 }, { maxTokens }), maxTokens);
  }
  assert.equal(tools.pdfBudget(undefined), 4096);
  assert.equal(imageBudget({}, {}), 4096);
});

test("patches are idempotent and reject missing or ambiguous upstream anchors", () => {
  for (const [source, patch] of [
    [review, (source) => patchReviewModelBudget(source, imports)],
    [isolated, patchIsolatedModelBudget],
    [summary, patchSummaryModelBudget],
    [mediaTools, patchMediaToolModelBudget],
    [image, patchImageModelBudget],
  ]) {
    const patched = patch(source);
    assert.equal(patch(patched), patched);
    assert.throws(() => patch("function unrelated() {}"), /anchor is missing/);
    assert.throws(() => patch(`${source}\n${source}`), /anchor is missing/);
  }
});
