import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyRuntimePatchPlans } from "./openclaw-runtime-patches.mjs";

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2)
    throw new Error("Memory corpus anchor is missing or ambiguous; nothing changed");
  return source.replace(anchor, replacement);
}

export function patchMemoryCorpusFiles(source) {
  const marker = "// LivingBot: index and read the existing dreaming session corpus.";
  if (source.includes(marker)) return source;
  // Reuse the native short-term session-corpus path contract, including old .txt files.
  const helper = [
    marker,
    "function livingbotIsMemoryTextPath(file) {",
    '\treturn file.endsWith(".md") || /(?:^|\\/)memory\\/\\.dreams\\/session-corpus\\/\\d{4}-\\d{2}-\\d{2}\\.txt$/.test(file.replaceAll("\\\\", "/"));',
    "}",
    "export { livingbotIsMemoryTextPath };",
    "",
  ].join("\n");
  let result = replaceOnce(source, 'function isAllowedMemoryFilePath(e, t) {\n\tif (e.endsWith(".md")) return true;',
    'function isAllowedMemoryFilePath(e, t) {\n\tif (livingbotIsMemoryTextPath(e)) return true;');
  result = replaceOnce(result, '\t\tif (!n.endsWith(".md")) throw memoryPathNotAllowed();',
    '\t\tif (!livingbotIsMemoryTextPath(n)) throw memoryPathNotAllowed();');
  return `${helper}${result}`;
}

export function patchMemoryCorpusWatch(source, filesModule) {
  const marker = "// LivingBot: observe the same text paths that memory indexing accepts.";
  if (source.includes(marker)) return source;
  const result = replaceOnce(source,
    'return r !== "" && r !== ".md" && classifyMemoryMultimodalPath(t, this.settings.multimodal) === null;',
    'return r !== "" && !livingbotIsMemoryTextPath(t) && classifyMemoryMultimodalPath(t, this.settings.multimodal) === null;');
  return `${marker}\nimport { livingbotIsMemoryTextPath } from "./${filesModule}";\n${result}`;
}

export function patchMemoryCorpusRecalls(source) {
  const marker = "// LivingBot: reinforce the admitted corpus claims, preserving their origins.";
  if (source.includes(marker)) return source;
  // The native writer frames and truncates each admitted claim on one corpus
  // line. A search chunk may contain several claims and carries system origin
  // for the enclosing .dreams directory, not the origins of those claims.
  const helper = [
    marker,
    "function livingbotCorpusRecallClaims(hits, entries) {",
    "\tconst seen = new Set();",
    "\treturn hits.flatMap((hit) => {",
    "\t\tif (!isShortTermSessionCorpusPath(hit.path)) return [hit];",
    '\t\tconst lines = hit.snippet.split("\\n");',
    "\t\treturn Object.values(entries).flatMap((entry) => {",
    "\t\t\tif (seen.has(entry.key) || !(entry.dailyCount > 0) || normalizeMemoryPath(entry.path) !== normalizeMemoryPath(hit.path)",
    "\t\t\t\t|| entry.startLine < hit.startLine || entry.endLine > hit.endLine) return [];",
    '\t\t\tconst text = normalizeSnippet((lines[entry.startLine - hit.startLine] ?? "").replace(/^\\[[^\\]\\r\\n]+#L\\d+\\]\\s*/, ""));',
    "\t\t\tif (!text || !normalizeSnippet(entry.snippet).startsWith(text)) return [];",
    "\t\t\tseen.add(entry.key);",
    "\t\t\treturn [{ ...hit, path: entry.path, startLine: entry.startLine, endLine: entry.endLine,",
    "\t\t\t\tsnippet: entry.snippet, provenance: entry.provenance }];",
    "\t\t});",
    "\t});",
    "}",
    "",
  ].join("\n");
  return `${helper}${replaceOnce(source,
    '\t\tconst f = a.filter(({ sessionOrigin: e }) => !e || !d.get(e.agentId)?.has(e.sessionId));',
    [
      '\t\tconst live = a.filter(({ sessionOrigin: e }) => !e || !d.get(e.agentId)?.has(e.sessionId));',
      '\t\tconst f = r === "recall" ? livingbotCorpusRecallClaims(live, i.entries) : live;',
    ].join("\n"))}`;
}

export async function planMemoryCorpusPatches(runtime) {
  const dist = join(runtime, "dist");
  const names = await readdir(dist);
  const modules = await Promise.all([
    [/^read-file-.*\.mjs$/, "async function listMemoryFiles("],
    [/^file-watcher-.*\.mjs$/, "var MemoryWatchPolicy = class"],
    [/^short-term-promotion-record-.*\.mjs$/, "async function recordShortTermRecalls("],
  ].map(async ([pattern, signature]) => {
    const matches = [];
    for (const name of names.filter((name) => pattern.test(name))) {
      const file = join(dist, name);
      const before = await readFile(file, "utf8");
      if (before.includes(signature)) matches.push({ file, before });
    }
    if (matches.length !== 1) throw new Error(`Expected one ${signature} module; found ${matches.length}`);
    return matches[0];
  }));
  const [files, watch, recalls] = modules;
  return [
    { ...files, after: patchMemoryCorpusFiles(files.before) },
    { ...watch, after: patchMemoryCorpusWatch(watch.before, basename(files.file)) },
    { ...recalls, after: patchMemoryCorpusRecalls(recalls.before) },
  ];
}

export async function applyMemoryCorpusPatches(runtime, backupRoot = join(homedir(), ".openclaw/backups")) {
  return applyRuntimePatchPlans(await planMemoryCorpusPatches(runtime), backupRoot, "memory-corpus");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--runtime"))
    throw new Error("Usage: script [--runtime /absolute/path/to/openclaw]");
  const require = createRequire(new URL("../packages/kernel-runtime/package.json", import.meta.url));
  const runtime = args.length ? resolve(args[1])
    : resolve(dirname(require.resolve("openclaw/plugin-sdk/gateway-runtime")), "../..");
  console.log(JSON.stringify(await applyMemoryCorpusPatches(runtime), null, 2));
}
