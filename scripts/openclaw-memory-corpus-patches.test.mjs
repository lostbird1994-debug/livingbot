import assert from "node:assert/strict";
import { test } from "node:test";
import { patchMemoryCorpusFiles, patchMemoryCorpusWatch, patchMemoryCorpusRecalls } from "./openclaw-memory-corpus-patches.mjs";

const files = [
  'function isAllowedMemoryFilePath(e, t) {\n\tif (e.endsWith(".md")) return true;\n\treturn false;\n}',
  'function read(n) {\n\t\tif (!n.endsWith(".md")) throw memoryPathNotAllowed();\n\treturn n;\n}',
].join("\n");
const watch = [
  "function ignored(e, t, n) {",
  '\tif (n === "directory") return false;',
  '\tif (n === "symlink") return true;',
  "\tconst r = path.extname(t).toLowerCase();",
  '\treturn r !== "" && r !== ".md" && classifyMemoryMultimodalPath(t, this.settings.multimodal) === null;',
  "}",
].join("\n");
const recalls = [
  "function record() {",
  '\t\tconst f = a.filter(({ sessionOrigin: e }) => !e || !d.get(e.agentId)?.has(e.sessionId));',
  "}",
].join("\n");

test("only dated dreaming corpus text joins existing Markdown memory paths", () => {
  const code = patchMemoryCorpusFiles(files).replace("export { livingbotIsMemoryTextPath };", "");
  const { allowed, read } = new Function("memoryPathNotAllowed", `${code}\nreturn { allowed: isAllowedMemoryFilePath, read };`)(
    () => new Error("not allowed"),
  );
  for (const file of [
    "MEMORY.md", "memory/2026-11-28.md", "memory/feishu/synthetic.md",
    "memory/.dreams/session-corpus/2026-11-28.txt",
    "/workspace/memory/.dreams/session-corpus/2026-11-28.txt",
    "C:\\workspace\\memory\\.dreams\\session-corpus\\2026-11-28.txt",
  ]) {
    assert.equal(allowed(file), true, file);
    assert.equal(read(file), file);
  }
  for (const file of [
    "memory/ordinary.txt", "memory/.dreams/session-corpus/debug.txt",
    "memory/.dreams/session-corpus/2026-11-28.txt.bak",
    "other/session-corpus/2026-11-28.txt", "memory/.dreams/events.jsonl",
  ]) {
    assert.equal(allowed(file), false, file);
    assert.throws(() => read(file), /not allowed/, file);
  }
});

test("corpus updates pass the file observer while unrelated text and symlinks stay excluded", async () => {
  const { default: path } = await import("node:path");
  const helper = patchMemoryCorpusFiles(files).replace("export { livingbotIsMemoryTextPath };", "");
  const observer = patchMemoryCorpusWatch(watch, "files.mjs").replace(/^import .*;\n/gm, "");
  const ignored = new Function("path", "classifyMemoryMultimodalPath",
    `${helper}\n${observer}\nreturn ignored;`,
  )(path, () => null).bind({ settings: { multimodal: {} } });
  const corpus = "/workspace/memory/.dreams/session-corpus/2026-11-28.txt";
  assert.equal(ignored("", corpus, "file"), false);
  assert.equal(ignored("", "/workspace/memory/ordinary.txt", "file"), true);
  assert.equal(ignored("", corpus, "symlink"), true);
  assert.equal(ignored("", "/workspace/memory/.dreams/session-corpus", "directory"), false);
});

test("runtime adaptations are idempotent and reject changed or duplicate upstream anchors", () => {
  for (const [source, patch] of [
    [files, patchMemoryCorpusFiles],
    [watch, (source) => patchMemoryCorpusWatch(source, "files.mjs")],
    [recalls, patchMemoryCorpusRecalls],
  ]) {
    assert.equal(patch(patch(source)), patch(source));
    assert.throws(() => patch("unrelated source"), /missing or ambiguous/);
    assert.throws(() => patch(`${source}\n${source}`), /missing or ambiguous/);
  }
});

test("chunk recalls reinforce each matching admitted claim once without laundering its origin", () => {
  const expand = new Function("isShortTermSessionCorpusPath", "normalizeMemoryPath", "normalizeSnippet",
    `${patchMemoryCorpusRecalls(recalls)}\nreturn livingbotCorpusRecallClaims;`,
  )((file) => file.includes("/.dreams/session-corpus/"), (file) => file, (text) => text.trim().replace(/\s+/g, " "));
  const path = "memory/.dreams/session-corpus/2026-11-28.txt";
  const entries = Object.fromEntries([
    { key: "owner", startLine: 1, snippet: "Owner claim with a long suffix", provenance: { originClass: "owner", sessionKind: "interactive" } },
    { key: "untrusted", startLine: 2, snippet: "Untrusted claim", provenance: { originClass: "untrusted", sessionKind: "interactive" } },
    { key: "mismatch", startLine: 3, snippet: "Different original content", provenance: { originClass: "owner" } },
  ].map((entry) => [entry.key, { ...entry, path, endLine: entry.startLine, dailyCount: 1 }]));
  const hit = {
    path, startLine: 1, endLine: 3, source: "memory", score: 0.8,
    snippet: "[atlas/session#L7] Owner claim\n[atlas/session#L8] Untrusted claim\n[atlas/session#L9] Changed content",
    provenance: { originClass: "system" },
  };
  const actual = expand([hit, hit], entries);
  assert.equal(actual.length, 2);
  assert.deepEqual(actual.map((item) => item.provenance.originClass), ["owner", "untrusted"]);
  assert.deepEqual(actual.map((item) => item.startLine), [1, 2]);
  assert.equal(actual[0].snippet, entries.owner.snippet);
  assert.equal(expand([{ ...hit, startLine: 4, endLine: 5 }], entries).length, 0);
  assert.equal(expand([hit], {}).length, 0);
  const daily = { ...hit, path: "memory/2026-11-28.md" };
  assert.equal(expand([daily], entries)[0], daily);
});
