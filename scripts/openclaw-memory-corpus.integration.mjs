import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { applyMemoryCorpusPatches } from "./openclaw-memory-corpus-patches.mjs";

// Explicit offline acceptance run; the real native index and SQLite stores use
// isolated synthetic material. Nothing points at an installed user's data.
await mkdir("local/test-fixtures", { recursive: true });
const root = await mkdtemp(resolve("local/test-fixtures/memory-corpus-"));
process.env.OPENCLAW_STATE_DIR = join(root, "state");
process.env.OPENCLAW_CONFIG_PATH = join(root, "config.json");
const runtime = resolve("packages/kernel-runtime/node_modules/openclaw");
const evidence = { root, steps: [] };
let manager;
let closeManagers;
const load = (file) => import(pathToFileURL(join(runtime, "dist", file)).href);
try {
  evidence.patch = await applyMemoryCorpusPatches(runtime, join(root, "backups"));
  const fs = await load("plugin-sdk/memory-core-host-engine-fs.js");
  const api = await load("extensions/memory-core/runtime-api.js");
  const { createPluginStateKeyedStore } = await load("plugin-state-store-Dx_bumLO.mjs");
  const { r: appendSessionCorpusLines } = await load("session-ingestion-BAG85tKU.mjs");
  const { r: recordShortTermRecalls, n: readShortTermRecallEntries } = await load("short-term-promotion-record-CIXx4xRr.mjs");
  const { t: searchMemoryForCli } = await load("memory-search-operation-D1v5NMSw.mjs");
  const { t: rankShortTermPromotionCandidates, d: recordDreamingPhaseSignals } = await load("short-term-promotion-BNVWyfHs.mjs");
  const { createMemorySearchTool, createMemoryGetTool } = await load("tools-BfRzQikH.mjs");
  ({ t: closeManagers } = await load("memory-CDu8gA-V.mjs"));
  api.configureMemoryCoreDreamingState((options) => createPluginStateKeyedStore("memory-core", options));
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  const cfg = {
    agents: { entries: { atlas: { workspace: workspaceDir } } },
    memory: { search: { provider: "none", store: { vector: { enabled: false } } } },
    plugins: { entries: { "memory-core": { enabled: true, config: { dreaming: { enabled: true } } } } },
  };
  await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
  const day = new Date().toISOString().slice(0, 10);
  const snippet = "Atlas synthetic ledger reconciliation: verify invoice currency, exchange rate, source rows, subtotal and final total before publishing.";
  const results = await appendSessionCorpusLines({
    workspaceDir, day,
    lines: [{
      rendered: `[atlas/synthetic-session.jsonl#L7] ${snippet}`, snippet,
      provenance: { originClass: "owner", sessionKind: "interactive" },
    }],
  });
  assert.equal(results.length, 1);
  const corpus = results[0].path;
  await recordShortTermRecalls({
    workspaceDir, query: `__dreaming_sessions__:${day}`, results, signalType: "daily",
  });
  await writeFile(join(workspaceDir, "memory/ordinary.txt"), "Unrelated synthetic text must stay out.");
  const listed = await fs.listMemoryFiles(workspaceDir);
  assert.ok(listed.includes(join(workspaceDir, corpus)), "Existing .txt corpus must enter source inventory");
  assert.ok(!listed.includes(join(workspaceDir, "memory/ordinary.txt")));
  const opened = await fs.readMemoryFile({ workspaceDir, relPath: corpus, from: 1, lines: 1 });
  assert.equal(opened.text.trim(), `[atlas/synthetic-session.jsonl#L7] ${snippet}`);
  await assert.rejects(fs.readMemoryFile({ workspaceDir, relPath: "memory/ordinary.txt" }),
    (error) => error.code === "MEMORY_PATH_NOT_ALLOWED");
  evidence.steps.push("native corpus writer, inventory and memory read");
  const runInBackgroundContext = (work) => work();
  const acquired = await api.getMemorySearchManager({ cfg, agentId: "atlas", purpose: "default", runInBackgroundContext });
  assert.ok(acquired.manager, acquired.error);
  manager = acquired.manager;
  await manager.sync({ reason: "acceptance" });
  const db = new DatabaseSync(join(process.env.OPENCLAW_STATE_DIR, "agents/atlas/agent/openclaw-agent.sqlite"), { readOnly: true });
  evidence.indexed = db.prepare("select path,source,start_line,end_line from memory_index_chunks").all();
  db.close();
  assert.ok(evidence.indexed.some((row) => row.path === corpus && row.source === "memory"));
  evidence.steps.push("real native SQLite index");
  const initial = await readShortTermRecallEntries({ workspaceDir });
  evidence.initial = initial;
  assert.ok(initial.every((entry) => (entry.userQueryHashes?.length ?? 0) === 0));
  assert.equal((await rankShortTermPromotionCandidates({ workspaceDir, minScore: 0 })).length, 0);
  const queries = [
    "Atlas synthetic ledger reconciliation",
    "verify invoice currency",
    "exchange rate source rows",
  ];
  const options = { config: cfg, agentId: "atlas", agentSessionKey: "agent:atlas:main", runInBackgroundContext };
  const tool = createMemorySearchTool(options);
  assert.ok(tool);
  const get = await createMemoryGetTool(options).execute("synthetic-read", { path: corpus, from: 1, lines: 1 });
  assert.ok(JSON.stringify(get).includes(snippet));
  evidence.searches = [];
  for (const [index, query] of queries.entries()) {
    const found = await tool.execute(`synthetic-search-${index}`, { query });
    assert.ok(found.details.results.some((hit) => hit.path === corpus && hit.source === "memory"), JSON.stringify(found));
    evidence.searches.push({ query, paths: found.details.results.map((hit) => hit.path) });
    const deadline = Date.now() + 5000;
    let entries;
    do {
      entries = await readShortTermRecallEntries({ workspaceDir });
      if (entries.some((entry) => entry.path === corpus && entry.userQueryHashes?.length === index + 1)) break;
      assert.ok(Date.now() < deadline, "Native tool's asynchronous recall write must finish");
      await delay(50);
    } while (true);
    const entry = entries.find((entry) => entry.path === corpus);
    assert.ok(entry);
    assert.equal(entry.userQueryHashes.length, index + 1);
    assert.equal(entry.recallCount, index + 1);
    assert.equal(entry.dailyCount, 1);
    assert.equal(entry.provenance.originClass, "owner");
    assert.equal(entry.provenance.sessionKind, "interactive");
    if (index < 2) assert.equal((await rankShortTermPromotionCandidates({ workspaceDir, minScore: 0 })).length, 0);
  }
  const candidates = await rankShortTermPromotionCandidates({ workspaceDir, minScore: 0 });
  assert.ok(candidates.some((entry) => entry.path === corpus));
  evidence.steps.push("native searches persist three distinct queries on the daily candidate");
  evidence.steps.push("native promotion query-count gate: blocked before three, admitted after three");
  for (const query of [
    "Atlas ledger verify", "synthetic invoice currency", "reconciliation exchange rate",
    "source rows subtotal", "verify final total", "invoice currency exchange", "ledger before publishing",
  ]) {
    const found = await searchMemoryForCli({ manager, cfg, agentId: "atlas", query });
    assert.ok(found.results.some((hit) => hit.path === corpus));
    assert.ok(!found.warning?.includes("recording failed"), found.warning);
  }
  await recordDreamingPhaseSignals({ workspaceDir, keys: candidates.map((entry) => entry.key), phase: "light" });
  evidence.defaultCandidates = await rankShortTermPromotionCandidates({ workspaceDir });
  assert.ok(evidence.defaultCandidates.some((entry) => entry.path === corpus && entry.score >= 0.75));
  evidence.steps.push("native CLI searches and phase signal satisfy unmodified default promotion thresholds");
  evidence.final = await readShortTermRecallEntries({ workspaceDir });
  evidence.candidates = candidates;
  evidence.note = "Offline lexical search uses provider=none with default search thresholds. minScore=0 is used only to isolate the three-query gate, followed by a separate unmodified-default ranking check. No semantic consolidation model is exercised.";
  evidence.passed = true;
  console.log("PASS: native corpus write → index → memory_get → memory_search → SQLite reinforcement → default promotion eligibility.");
} catch (error) {
  evidence.error = String(error);
  throw error;
} finally {
  await manager?.close();
  await closeManagers?.();
  await writeFile(join(root, "evidence.json"), JSON.stringify(evidence, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ root, passed: evidence.passed ?? false }));
}
