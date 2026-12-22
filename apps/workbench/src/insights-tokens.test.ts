import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { loadInsightTokens, localDayKey, sumTokenRows } from "./insights-tokens.ts";

test("loads token usage from plain and compressed kernel events and maps agents to bots", () => {
  const root = mkdtempSync(join(tmpdir(), "insights-tokens-"));
  try {
    const agentDir = join(root, "agents", "agent-a", "agent");
    mkdirSync(agentDir, { recursive: true });
    const db = new DatabaseSync(join(agentDir, "openclaw-agent.sqlite"));
    db.exec(
      "CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, event_zstd BLOB, created_at INTEGER)",
    );
    const noon = new Date(2026, 11, 10, 12, 0, 0).getTime();
    const insert = db.prepare(
      "INSERT INTO transcript_events (session_id, event_json, event_zstd, created_at) VALUES (?, ?, ?, ?)",
    );
    // Plain JSON event with usage.
    insert.run(
      "s1",
      JSON.stringify({
        message: {
          role: "assistant",
          timestamp: new Date(noon).toISOString(),
          usage: {
            input: 100,
            output: 20,
            cacheRead: 5,
            cacheWrite: 0,
            totalTokens: 125,
            cost: { total: 0 },
          },
        },
      }),
      null,
      noon,
    );
    // Zstd-compressed event with usage; must decode too.
    const compressed = zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          message: {
            role: "assistant",
            timestamp: noon + 1000,
            usage: {
              input: 40,
              output: 10,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 50,
              cost: { total: 0.5 },
            },
          },
        }),
      ),
    );
    insert.run("s1", null, compressed, noon + 1000);
    // A message without usage contributes nothing.
    insert.run("s1", JSON.stringify({ message: { role: "user" } }), null, noon + 2000);
    db.close();

    const rows = loadInsightTokens({
      kernelStateRoot: root,
      bots: [{ id: "b1", agentId: "agent-a" }],
      from: noon - 60_000,
      to: noon + 60_000,
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.botId, "b1");
    assert.equal(rows[0]!.day, localDayKey(noon));
    assert.equal(rows[0]!.input, 140);
    assert.equal(rows[0]!.output, 30);
    assert.equal(rows[0]!.cacheRead, 5);
    assert.equal(rows[0]!.total, 175);
    assert.equal(rows[0]!.calls, 2);
    assert.equal(rows[0]!.cost, 0.5);
    const sum = sumTokenRows(rows);
    assert.equal(sum.total, 175);
    assert.equal(sum.priced, true);
    assert.equal(sum.cost, 0.5);

    // An agent folder with no matching Bot still reports usage, with botId null.
    const unmatched = loadInsightTokens({
      kernelStateRoot: root,
      bots: [{ id: "other", agentId: "agent-b" }],
      from: noon - 60_000,
      to: noon + 60_000,
    });
    assert.equal(unmatched.length, 1);
    assert.equal(unmatched[0]!.botId, null);

    // Events appended later are folded in incrementally on the next read.
    const reopened = new DatabaseSync(join(agentDir, "openclaw-agent.sqlite"));
    reopened
      .prepare(
        "INSERT INTO transcript_events (session_id, event_json, event_zstd, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        "s1",
        JSON.stringify({
          message: {
            role: "assistant",
            timestamp: new Date(noon + 3000).toISOString(),
            usage: { input: 10, output: 5, totalTokens: 15 },
          },
        }),
        null,
        noon + 3000,
      );
    reopened.close();
    const appended = loadInsightTokens({
      kernelStateRoot: root,
      bots: [{ id: "b1", agentId: "agent-a" }],
      from: noon - 60_000,
      to: noon + 60_000,
    });
    assert.equal(appended.length, 1);
    assert.equal(appended[0]!.total, 190);
    assert.equal(appended[0]!.calls, 3);

    // Days outside the window are excluded.
    const none = loadInsightTokens({
      kernelStateRoot: root,
      bots: [{ id: "b1", agentId: "agent-a" }],
      from: noon + 48 * 60 * 60_000,
      to: noon + 72 * 60 * 60_000,
    });
    assert.deepEqual(none, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing kernel state directory yields no rows instead of throwing", () => {
  assert.deepEqual(
    loadInsightTokens({
      kernelStateRoot: "/definitely/not/a/real/kernel-state",
      bots: [],
      from: 0,
      to: Date.now(),
    }),
    [],
  );
  assert.deepEqual(loadInsightTokens({ bots: [], from: 0, to: Date.now() }), []);
});
