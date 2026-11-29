import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyRuntimePatchPlans } from "./openclaw-runtime-patches.mjs";

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2)
    throw new Error("Model budget anchor is missing or ambiguous; nothing changed");
  return source.replace(anchor, replacement);
}

export function patchReviewModelBudget(source, { contextImport, limitsImport }) {
  const marker = "// LivingBot: review uses the same model and transcript budgets as chat.";
  if (source.includes(marker)) return source;
  let result = replaceOnce(source,
    "\t\t\tcontextTokenBudget: 16384,\n\t\t\tstreamParams: { maxTokens: 2048 },\n", "");
  result = replaceOnce(result,
    '\t\t\t\tlimits: {\n\t\t\t\t\tmaxBytes: 32768,\n\t\t\t\t\tmaxEvents: 64,\n\t\t\t\t\ttoolResultOverflow: "omit"\n\t\t\t\t},',
    [
      "\t\t\t\tlimits: {",
      "\t\t\t\t\t...livingbotSessionContextLimits({",
      "\t\t\t\t\t\tcontextTokenBudget: livingbotContextTokens({",
      "\t\t\t\t\t\t\tcfg: e.config,",
      "\t\t\t\t\t\t\tprovider: e.ctx.modelProviderId,",
      "\t\t\t\t\t\t\tmodel: e.ctx.modelId",
      "\t\t\t\t\t\t})",
      "\t\t\t\t\t}),",
      '\t\t\t\t\ttoolResultOverflow: "omit"',
      "\t\t\t\t},",
    ].join("\n"));
  return `${marker}\n${contextImport}\n${limitsImport}\n${result}`;
}

export function patchIsolatedModelBudget(source) {
  const marker = "// LivingBot: core completions inherit the selected model's output limit.";
  if (source.includes(marker)) return source;
  return replaceOnce(source,
    "function resolveIsolatedStreamParams({ answerTokenBudget: e, streamParams: t, thinkLevel: n }, r) {\n",
    [
      "function resolveIsolatedStreamParams({ answerTokenBudget: e, streamParams: t, thinkLevel: n, purpose }, r) {",
      `\t${marker}`,
      '\tif (purpose !== "plugin-completion" && r?.maxTokens > 0) return { ...t, maxTokens: r.maxTokens };',
      "",
    ].join("\n"));
}

export function patchSummaryModelBudget(source) {
  const marker = "// LivingBot: summary output inherits the summarizer model's configured limit.";
  if (source.includes(marker)) return source;
  return replaceOnce(source,
    "\tconst f = Math.min(Math.floor((d?.kind === \"turn-prefix\" ? .5 : .8) * n), t.maxTokens > 0 ? t.maxTokens : Number.POSITIVE_INFINITY);",
    `\t${marker}\n\tconst f = t.maxTokens > 0 ? t.maxTokens : Math.floor((d?.kind === "turn-prefix" ? .5 : .8) * n);`);
}

export function patchMediaToolModelBudget(source) {
  const marker = "// LivingBot: media tools inherit their selected model's output limit.";
  if (source.includes(marker)) return source;
  const result = replaceOnce(source,
    "\t\t\t\tprompt: e.prompt,\n\t\t\t\tmaxTokens: 4096,\n\t\t\t\ttimeoutMs: d,",
    "\t\t\t\tprompt: e.prompt,\n\t\t\t\ttimeoutMs: d,");
  return replaceOnce(result,
    "function resolvePdfToolMaxTokens(e) {\n\treturn Math.min(4096, asPositiveFiniteNumber(e) ?? 4096);\n}",
    `${marker}\nfunction resolvePdfToolMaxTokens(e) {\n\treturn asPositiveFiniteNumber(e) ?? 4096;\n}`);
}

export function patchImageModelBudget(source) {
  const marker = "// LivingBot: image analysis defaults to the resolved model's output limit.";
  if (source.includes(marker)) return source;
  return replaceOnce(source,
    "\t\tconst C = Math.min(e.maxTokens ?? 4096, asPositiveFiniteNumber(p.maxTokens) ?? Number.POSITIVE_INFINITY);",
    `\t\t${marker}\n\t\tconst C = Math.min(e.maxTokens ?? asPositiveFiniteNumber(p.maxTokens) ?? 4096, asPositiveFiniteNumber(p.maxTokens) ?? Number.POSITIVE_INFINITY);`);
}

async function runtimeModule(dist, names, pattern, signature) {
  const matches = [];
  for (const name of names.filter((name) => pattern.test(name))) {
    const file = join(dist, name);
    const before = await readFile(file, "utf8");
    if (before.includes(signature)) matches.push({ file, before });
  }
  if (matches.length !== 1)
    throw new Error(`Expected one ${signature} module; found ${matches.length}`);
  return matches[0];
}

function runtimeImport(module, name, alias) {
  const exported = module.before.match(new RegExp(`\\b${name} as (\\w+)\\b`))?.[1];
  if (!exported) throw new Error(`Runtime export ${name} is missing; nothing changed`);
  return `import { ${exported} as ${alias} } from "./${basename(module.file)}";`;
}

export async function planModelBudgetPatches(runtime) {
  const dist = join(runtime, "dist");
  const names = await readdir(dist);
  const [context, limits, review, isolated, summary, mediaTools, image] = await Promise.all([
    runtimeModule(dist, names, /^context-resolution-.*\.mjs$/, "function resolveContextTokensForModelFromCache("),
    runtimeModule(dist, names, /^session-context-limits-.*\.mjs$/, "function resolveEmbeddedSessionContextLimits("),
    runtimeModule(dist, names, /^experience-review-.*\.mjs$/, "async function runSkillWorkshopReview("),
    runtimeModule(dist, names, /^isolated-completion-.*\.mjs$/, "function resolveIsolatedStreamParams("),
    runtimeModule(dist, names, /^compaction-.*\.mjs$/, "async function generateSummary("),
    runtimeModule(dist, names, /^openclaw-tools-.*\.mjs$/, "function resolvePdfToolMaxTokens("),
    runtimeModule(dist, names, /^image-.*\.mjs$/, "async function describeImagesWithModelPayloadTransformCore("),
  ]);
  return [
    { ...review, after: patchReviewModelBudget(review.before, {
      contextImport: runtimeImport(context, "resolveContextTokensForModelFromCache", "livingbotContextTokens"),
      limitsImport: runtimeImport(limits, "resolveEmbeddedSessionContextLimits", "livingbotSessionContextLimits"),
    }) },
    { ...isolated, after: patchIsolatedModelBudget(isolated.before) },
    { ...summary, after: patchSummaryModelBudget(summary.before) },
    { ...mediaTools, after: patchMediaToolModelBudget(mediaTools.before) },
    { ...image, after: patchImageModelBudget(image.before) },
  ];
}

export async function applyModelBudgetPatches(runtime, backupRoot = join(homedir(), ".openclaw/backups")) {
  return applyRuntimePatchPlans(await planModelBudgetPatches(runtime), backupRoot, "model-budgets");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--runtime"))
    throw new Error("Usage: script [--runtime /absolute/path/to/openclaw]");
  const require = createRequire(new URL("../packages/kernel-runtime/package.json", import.meta.url));
  const runtime = args.length ? resolve(args[1])
    : resolve(dirname(require.resolve("openclaw/plugin-sdk/gateway-runtime")), "../..");
  console.log(JSON.stringify(await applyModelBudgetPatches(runtime), null, 2));
}
