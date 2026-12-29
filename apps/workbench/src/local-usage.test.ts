import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, it } from "node:test";
import { LocalUsage } from "./local-usage.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "livingbot-usage-"));
  roots.push(root);
  const agentId = "bot-agent";
  const sessionId = "session-1";
  const sessionKey = `agent:${agentId}:explicit:livingbot-conversation`;
  const dir = join(root, "agents", agentId, "agent");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "openclaw-agent.sqlite"));
  db.exec(`
    CREATE TABLE session_windows (session_id TEXT PRIMARY KEY, session_key TEXT, updated_at INTEGER);
    CREATE TABLE transcript_events (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_json TEXT,
      event_zstd BLOB,
      created_at INTEGER NOT NULL,
      message_role TEXT,
      PRIMARY KEY (session_id, seq)
    );
    CREATE TABLE transcript_rewrite_watermarks (session_id TEXT PRIMARY KEY, generation TEXT, updated_at INTEGER);
  `);
  db.prepare("INSERT INTO session_windows VALUES (?, ?, ?)").run(sessionId, sessionKey, 1);
  db.prepare("INSERT INTO transcript_rewrite_watermarks VALUES (?, ?, ?)").run(
    sessionId,
    "g1",
    1,
  );
  const insert = db.prepare(
    "INSERT INTO transcript_events (session_id, seq, event_json, created_at, message_role) VALUES (?, ?, ?, ?, ?)",
  );
  const event = (seq: number, role: string, message: Record<string, unknown>) => {
    insert.run(
      sessionId,
      seq,
      JSON.stringify({ type: "message", timestamp: seq * 1000, message: { role, ...message } }),
      seq * 1000,
      role,
    );
  };
  return { root, agentId, sessionId, sessionKey, db, event, cacheFile: join(root, "cache.json") };
}

it("folds assistant usage locally and reads only newly appended events", () => {
  const f = fixture();
  f.event(1, "assistant", {
    model: "m1",
    provider: "p1",
    timestamp: 1_000,
    usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0, totalTokens: 1010 },
  });
  f.event(2, "user", { timestamp: 2_000, content: "hi" });
  f.event(3, "assistant", {
    model: "m1",
    provider: "p1",
    timestamp: 3_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  });
  const first = new LocalUsage(f.root, f.cacheFile);
  const one = first.session(f.sessionKey);
  first.close();
  assert.equal(one?.usage.input, 100);
  assert.equal(one?.usage.output, 10);
  assert.equal(one?.usage.cacheRead, 900);
  assert.equal(one?.usage.totalTokens, 1010);
  assert.equal(one?.usage.latency.count, 1);
  assert.deepEqual(one?.usage.modelUsage[0], {
    provider: "p1",
    model: "m1",
    count: 1,
    totals: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0, totalTokens: 1010 },
  });

  f.event(4, "assistant", {
    model: "m2",
    provider: "p2",
    timestamp: 4_000,
    usage: { input: 50, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 55 },
  });
  const second = new LocalUsage(f.root, f.cacheFile);
  const two = second.session(f.sessionKey);
  second.close();
  assert.equal(two?.usage.input, 150);
  assert.equal(two?.usage.output, 15);
  assert.equal(two?.usage.totalTokens, 1065);
  assert.equal(two?.usage.latency.count, 2);
  assert.equal(two?.usage.modelUsage.length, 2);
});

it("collects the latest run's calls and skips placeholder usage", () => {
  const f = fixture();
  const usage = {
    input: 10,
    output: 2,
    cacheRead: 30,
    cacheWrite: 0,
    totalTokens: 42,
    usageReport: { state: "available" },
  };
  f.event(1, "assistant", {
    model: "m1",
    timestamp: 1_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  });
  f.event(2, "assistant", { model: "m1", timestamp: 2_000, usage });
  f.event(3, "assistant", { model: "m1", timestamp: 3_500, usage });
  const usageReader = new LocalUsage(f.root, f.cacheFile);
  const calls = usageReader.callsForRun({
    sessionKey: f.sessionKey,
    startedAt: 1_500,
    completedAt: 4_000,
  });
  usageReader.close();
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.totalTokens, 42);
  assert.equal(usageReader.session(f.sessionKey)?.usage.totalTokens, 84);
});
