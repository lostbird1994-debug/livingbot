import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import {
  loadInsightKernel,
  localDayKey,
  normalizeKernelToolCall,
  UNNAMED_SKILL_TARGET,
} from "./insights-kernel.ts";

type Store = {
  root: string;
  file: string;
  db: DatabaseSync;
  insert: (sessionId: string, event: unknown, ts: number, compressed?: boolean) => void;
  close: () => void;
};

function createStore(options?: { withWindowTable?: boolean }): Store {
  const root = mkdtempSync(join(tmpdir(), "insights-kernel-"));
  const agentDir = join(root, "agents", "agent-a", "agent");
  mkdirSync(agentDir, { recursive: true });
  const file = join(agentDir, "openclaw-agent.sqlite");
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, event_zstd BLOB, created_at INTEGER)",
  );
  if (options?.withWindowTable) {
    db.exec(
      "CREATE TABLE session_windows (session_id TEXT, session_key TEXT, session_scope TEXT, chat_type TEXT, spawned_by TEXT, display_name TEXT)",
    );
  }
  const insertStatement = db.prepare(
    "INSERT INTO transcript_events (session_id, event_json, event_zstd, created_at) VALUES (?, ?, ?, ?)",
  );
  return {
    root,
    file,
    db,
    insert(sessionId, event, ts, compressed = false) {
      if (compressed) {
        insertStatement.run(
          sessionId,
          null,
          zstdCompressSync(Buffer.from(JSON.stringify(event))),
          ts,
        );
      } else {
        insertStatement.run(sessionId, JSON.stringify(event), null, ts);
      }
    },
    close() {
      db.close();
    },
  };
}

function assistantEvent(
  ts: number,
  options: {
    model?: string;
    usage?: Record<string, unknown>;
    runId?: string;
    toolCalls?: { id: string; name: string; args: Record<string, unknown> }[];
  } = {},
) {
  const iso = new Date(ts).toISOString();
  return {
    type: "message",
    timestamp: iso,
    message: {
      role: "assistant",
      timestamp: iso,
      ...(options.model ? { model: options.model } : {}),
      ...(options.usage ? { usage: options.usage } : {}),
      content: (options.toolCalls ?? []).map((call) => ({
        type: "toolCall",
        id: call.id,
        name: call.name,
        arguments: call.args,
      })),
      ...(options.runId ? { __openclaw: { runId: options.runId } } : {}),
    },
  };
}

function toolResultEvent(
  ts: number,
  toolCallId: string,
  options: { isError?: boolean; runId?: string } = {},
) {
  const iso = new Date(ts).toISOString();
  return {
    type: "message",
    timestamp: iso,
    message: {
      role: "toolResult",
      toolCallId,
      toolName: "dispatch_action",
      isError: options.isError === true,
      timestamp: iso,
      ...(options.runId ? { __openclaw: { runId: options.runId } } : {}),
    },
  };
}

function assistantUsage(input: number, output: number, extra: Record<string, unknown> = {}) {
  return {
    input,
    output,
    cacheRead: extra.cacheRead ?? 0,
    cacheWrite: extra.cacheWrite ?? 0,
    reasoningTokens: extra.reasoningTokens ?? 0,
    totalTokens: input + output,
    cost: { total: extra.cost ?? 0 },
  };
}

test("folds token usage by model, session and run from plain and compressed events", () => {
  const store = createStore();
  try {
    const noon = new Date(2026, 11, 10, 12, 0, 0).getTime();
    const nextDay = new Date(2026, 11, 11, 9, 0, 0).getTime();
    store.insert(
      "s1",
      assistantEvent(noon, {
        model: "model-a",
        runId: "run-1",
        usage: assistantUsage(100, 20, { cacheRead: 5 }),
      }),
      noon,
    );
    store.insert(
      "s1",
      assistantEvent(noon + 1000, {
        model: "model-b",
        runId: "run-1",
        usage: assistantUsage(40, 10, { cost: 0.5 }),
      }),
      noon + 1000,
      true,
    );
    store.insert(
      "s2",
      assistantEvent(nextDay, {
        model: "model-a",
        runId: "run-2",
        usage: assistantUsage(10, 5),
      }),
      nextDay,
    );
    // Zero usage rows carry nothing and must not create aggregates or calls.
    store.insert(
      "s1",
      assistantEvent(noon + 2000, { model: "automation-result", usage: { totalTokens: 0 } }),
      noon + 2000,
    );
    store.close();

    const bots = [{ id: "b1", agentId: "agent-a" }];
    const all = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: noon - 60_000,
      to: nextDay + 60_000,
    });
    assert.equal(all.tokenDays.length, 3);
    const firstDayA = all.tokenDays.find(
      (row) => row.day === localDayKey(noon) && row.model === "model-a",
    );
    assert.ok(firstDayA);
    assert.equal(firstDayA.botId, "b1");
    assert.equal(firstDayA.input, 100);
    assert.equal(firstDayA.output, 20);
    assert.equal(firstDayA.cacheRead, 5);
    assert.equal(firstDayA.calls, 1);
    const firstDayB = all.tokenDays.find(
      (row) => row.day === localDayKey(noon) && row.model === "model-b",
    );
    assert.ok(firstDayB);
    assert.equal(firstDayB.cost, 0.5);
    assert.equal(firstDayB.total, 50);

    assert.equal(all.sessions.length, 2);
    const s1Day = all.sessions.filter((row) => row.sessionId === "s1");
    assert.equal(s1Day.length, 1);
    assert.equal(s1Day[0]?.total, 170);
    assert.equal(s1Day[0]?.calls, 2);
    const s2 = all.sessions.find((row) => row.sessionId === "s2");
    assert.equal(s2?.total, 15);
    assert.equal(s2?.botId, "b1");

    const run1 = all.runs.find((row) => row.runId === "run-1");
    assert.ok(run1);
    assert.equal(run1.calls, 2);
    assert.equal(run1.input, 140);
    assert.equal(run1.output, 30);
    assert.equal(run1.total, 170);
    assert.equal(run1.botId, "b1");
    assert.equal(run1.sessionId, "s1");
    assert.equal(run1.toolCalls, 0);
    const run2 = all.runs.find((row) => row.runId === "run-2");
    assert.equal(run2?.calls, 1);
    assert.equal(run2?.total, 15);

    const run1Models = all.runModels.filter((row) => row.runId === "run-1");
    assert.equal(run1Models.length, 2);
    const run1A = run1Models.find((row) => row.model === "model-a");
    assert.equal(run1A?.total, 120);
    assert.equal(run1A?.calls, 1);
    assert.equal(run1A?.botId, "b1");
    const run1B = run1Models.find((row) => row.model === "model-b");
    assert.equal(run1B?.total, 50);
    assert.equal(run1B?.cost, 0.5);

    const info = all.sessionInfo.find((row) => row.sessionId === "s1");
    assert.equal(info?.firstAt, noon);
    assert.equal(info?.lastAt, noon + 1000);

    // A window that only covers the second day still returns every run, but only day rows in range.
    const secondDay = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: nextDay - 60_000,
      to: nextDay + 60_000,
    });
    assert.equal(secondDay.tokenDays.length, 1);
    assert.equal(secondDay.tokenDays[0]?.model, "model-a");
    assert.equal(secondDay.tokenDays[0]?.total, 15);
    assert.equal(secondDay.sessions.length, 1);
    assert.equal(secondDay.runs.length, 2);

    // An agent folder with no matching Bot still reports null botId.
    const unmatched = loadInsightKernel({
      kernelStateRoot: store.root,
      bots: [{ id: "other", agentId: "agent-b" }],
      from: 0,
      to: Date.now() + 86_400_000,
    });
    assert.equal(unmatched.tokenDays[0]?.botId, null);
  } finally {
    rmSync(store.root, { recursive: true, force: true });
  }
});

test("normalizes dispatch shells, skills, connectors and prefixed tool names", () => {
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", {
      id: "skills_read",
      args: { name: "zh-humanizer" },
    }),
    { tool: "skills_read", target: "zh-humanizer", category: "skill" },
  );
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "skill_read", args: { name: "飞书CLI" } }),
    {
      tool: "skills_read",
      target: "飞书CLI",
      category: "skill",
    },
  );
  assert.deepEqual(normalizeKernelToolCall("dispatch_action", { id: "skills_read", args: {} }), {
    tool: "skills_read",
    target: UNNAMED_SKILL_TARGET,
    category: "skill",
  });
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", {
      id: "mcp:local_office:local_office__office_call",
      args: {},
    }),
    { tool: "local_office__office_call", target: "local_office", category: "connector" },
  );
  assert.deepEqual(normalizeKernelToolCall("mcp:miniskydive:miniskydive__computer_action", {}), {
    tool: "miniskydive__computer_action",
    target: "miniskydive",
    category: "connector",
  });
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "mcp---IMA__ima_list_knowledge", args: {} }),
    { tool: "mcp---IMA__ima_list_knowledge", target: "腾讯IMA", category: "connector" },
  );
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "ima_search_knowledge_base", args: {} }),
    { tool: "ima_search_knowledge_base", target: "腾讯IMA", category: "connector" },
  );
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "openclaw:livingbot:livingbot_health_check" }),
    { tool: "livingbot_health_check", target: "", category: "action" },
  );
  assert.deepEqual(normalizeKernelToolCall("dispatch_action", { id: "openclaw:core:ask_user" }), {
    tool: "ask_user",
    target: "",
    category: "action",
  });
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "mcp:QQ---:QQ---__ListMessages" }),
    {
      tool: "QQ---__ListMessages",
      target: "QQ 邮箱",
      category: "connector",
    },
  );
  assert.deepEqual(
    normalizeKernelToolCall("dispatch_action", { id: "openclaw:memory-core:memory_search" }),
    {
      tool: "memory_search",
      target: "",
      category: "builtin",
    },
  );
  assert.deepEqual(normalizeKernelToolCall("exec", { command: "ls" }), {
    tool: "exec",
    target: "",
    category: "builtin",
  });
  assert.deepEqual(normalizeKernelToolCall("dispatch_action", {}), {
    tool: "dispatch_action",
    target: "",
    category: "action",
  });
});

test("aggregates tool calls, failures across incremental scans and all-history last use", () => {
  const store = createStore({ withWindowTable: true });
  try {
    const day1 = new Date(2026, 11, 10, 10, 0, 0).getTime();
    const day2 = new Date(2026, 11, 11, 10, 0, 0).getTime();
    store.db
      .prepare(
        "INSERT INTO session_windows (session_id, session_key, session_scope, chat_type, spawned_by, display_name) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("s1", "agent:agent-a:explicit:livingbot-1", "conversation", "direct", null, null);
    store.insert(
      "s1",
      assistantEvent(day1, {
        model: "m",
        runId: "run-1",
        toolCalls: [
          {
            id: "c1",
            name: "dispatch_action",
            args: { id: "skills_read", args: { name: "ego-browser" } },
          },
          {
            id: "c2",
            name: "dispatch_action",
            args: { id: "mcp:local_office:local_office__office_call", args: {} },
          },
          { id: "c3", name: "exec", args: { command: "ls" } },
        ],
      }),
      day1,
    );
    // Duplicate toolCall id in the same batch is reported once.
    store.insert(
      "s1",
      assistantEvent(day1 + 10, {
        model: "m",
        runId: "run-1",
        toolCalls: [{ id: "c3", name: "exec", args: { command: "ls" } }],
      }),
      day1 + 10,
    );
    store.insert("s1", toolResultEvent(day1 + 2000, "c1", { isError: false }), day1 + 2000);
    store.insert("s1", assistantEvent(day1 + 3000, { model: "m", runId: "run-1" }), day1 + 3000);
    store.close();

    const bots = [{ id: "b1", agentId: "agent-a" }];
    const first = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: day1 - 60_000,
      to: day1 + 60_000,
    });
    assert.equal(first.tools.length, 3);
    const exec = first.tools.find((row) => row.tool === "exec");
    assert.equal(exec?.category, "builtin");
    assert.equal(exec?.calls, 1);
    const skill = first.tools.find((row) => row.category === "skill");
    assert.equal(skill?.tool, "skills_read");
    assert.equal(skill?.target, "ego-browser");
    assert.equal(skill?.calls, 1);
    const connector = first.tools.find((row) => row.category === "connector");
    assert.equal(connector?.tool, "local_office__office_call");
    assert.equal(connector?.target, "local_office");
    assert.equal(connector?.failed, 0);
    assert.equal(connector?.lastAt, day1);
    // c2 and c3 have no result yet, so pending keeps them for a later scan.
    const run = first.runs.find((row) => row.runId === "run-1");
    assert.equal(run?.toolCalls, 3);
    assert.equal(run?.toolFailed, 0);
    assert.equal(run?.calls, 0);

    const info = first.sessionInfo.find((row) => row.sessionId === "s1");
    assert.equal(info?.sessionKey, "agent:agent-a:explicit:livingbot-1");
    assert.equal(info?.chatType, "direct");
    assert.equal(info?.scope, "conversation");

    // Append the remaining tool results and a later-day call; incremental scan folds only new rows.
    const reopened = new DatabaseSync(store.file);
    const insert = reopened.prepare(
      "INSERT INTO transcript_events (session_id, event_json, event_zstd, created_at) VALUES (?, ?, ?, ?)",
    );
    insert.run(
      "s1",
      JSON.stringify(toolResultEvent(day1 + 4000, "c2", { isError: true })),
      null,
      day1 + 4000,
    );
    insert.run(
      "s1",
      JSON.stringify(toolResultEvent(day1 + 5000, "c3", { isError: false })),
      null,
      day1 + 5000,
    );
    // Orphan result with no matching call is ignored.
    insert.run(
      "s1",
      JSON.stringify(toolResultEvent(day1 + 6000, "ghost", { isError: true })),
      null,
      day1 + 6000,
    );
    insert.run(
      "s1",
      JSON.stringify(
        assistantEvent(day2, {
          model: "m",
          runId: "run-2",
          toolCalls: [
            {
              id: "c4",
              name: "dispatch_action",
              args: { id: "openclaw:livingbot:livingbot_health_check" },
            },
          ],
        }),
      ),
      null,
      day2,
    );
    insert.run(
      "s1",
      JSON.stringify(toolResultEvent(day2 + 1000, "c4", { isError: true })),
      null,
      day2 + 1000,
    );
    reopened.close();

    const second = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: day1 - 60_000,
      to: day2 + 60_000,
    });
    const connector2 = second.tools.find((row) => row.tool === "local_office__office_call");
    assert.equal(connector2?.calls, 1);
    assert.equal(connector2?.failed, 1);
    const exec2 = second.tools.find((row) => row.tool === "exec");
    assert.equal(exec2?.calls, 1);
    assert.equal(exec2?.failed, 0);
    const action2 = second.tools.find((row) => row.tool === "livingbot_health_check");
    assert.equal(action2?.category, "action");
    assert.equal(action2?.day, localDayKey(day2));
    assert.equal(action2?.failed, 1);
    const run1 = second.runs.find((row) => row.runId === "run-1");
    assert.equal(run1?.toolCalls, 3);
    assert.equal(run1?.toolFailed, 1);
    const run2 = second.runs.find((row) => row.runId === "run-2");
    assert.equal(run2?.toolCalls, 1);
    assert.equal(run2?.toolFailed, 1);
    const runConnector = second.runTools.find(
      (row) => row.runId === "run-1" && row.tool === "local_office__office_call",
    );
    assert.equal(runConnector?.calls, 1);
    assert.equal(runConnector?.failed, 1);
    const runSkill = second.runTools.find(
      (row) => row.runId === "run-1" && row.category === "skill",
    );
    assert.equal(runSkill?.tool, "skills_read");
    assert.equal(runSkill?.target, "ego-browser");

    // A narrow window only lists in-range tool buckets but still reports all-history last use.
    const narrow = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: day2 - 60_000,
      to: day2 + 60_000,
    });
    assert.equal(narrow.tools.length, 1);
    assert.equal(narrow.tools[0]?.tool, "livingbot_health_check");
    const lastExec = narrow.toolLastUsed.find((row) => row.tool === "exec");
    assert.equal(lastExec?.lastAt, day1);
    const lastSkill = narrow.toolLastUsed.find((row) => row.category === "skill");
    assert.equal(lastSkill?.lastAt, day1);
  } finally {
    rmSync(store.root, { recursive: true, force: true });
  }
});

test("persists a versioned kernel cache and ignores older cache layouts", () => {
  const store = createStore();
  try {
    const noon = new Date(2026, 11, 10, 12, 0, 0).getTime();
    store.insert(
      "s1",
      assistantEvent(noon, {
        model: "m",
        runId: "run-1",
        usage: assistantUsage(10, 5),
        toolCalls: [{ id: "c1", name: "exec", args: {} }],
      }),
      noon,
    );
    store.close();
    const cacheFile = join(store.root, "insights-kernel-cache.json");
    const bots = [{ id: "b1", agentId: "agent-a" }];
    const first = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: 0,
      to: Date.now() + 86_400_000,
      cacheFile,
    });
    assert.equal(first.tokenDays.length, 1);
    assert.equal(first.tools.length, 1);
    const persisted = JSON.parse(readFileSync(cacheFile, "utf8"));
    assert.equal(persisted.version, 5);
    const entry = Object.values(persisted.agents)[0] as Record<string, unknown>;
    assert.ok(entry);
    assert.ok(entry.tokens);
    assert.ok(entry.tools);
    assert.ok(entry.runs);
    const persistedRuns = entry.runs as Record<string, unknown[]>;
    assert.equal(persistedRuns["run-1"]?.[10], "s1");
    const persistedModels = entry.runModels as Record<string, Record<string, number[]>>;
    assert.equal(persistedModels["run-1"]?.["2026-12-10\u0000m"]?.[6], 1);
    const persistedCalls = entry.runCalls as Record<string, [number, string][]>;
    assert.deepEqual(persistedCalls["run-1"], [[5, "m"]]);
    const second = loadInsightKernel({
      kernelStateRoot: store.root,
      bots,
      from: 0,
      to: Date.now() + 86_400_000,
      cacheFile,
    });
    assert.equal(second.tokenDays.length, 1);
    assert.equal(second.runs[0]?.toolCalls, 1);
    assert.equal(second.runs[0]?.sessionId, "s1");
    assert.equal(second.runModels.length, 1);
    assert.equal(second.runModels[0]?.model, "m");
    assert.equal(second.runModels[0]?.day, "2026-12-10");
    assert.equal(second.runModels[0]?.output, 5);
    assert.deepEqual(second.runCalls, [
      { botId: "b1", agentId: "agent-a", runId: "run-1", outputTokens: 5, model: "m" },
    ]);
  } finally {
    rmSync(store.root, { recursive: true, force: true });
  }
});

test("keeps zero-usage assistant attempts in run call order and skips delivery mirrors", () => {
  const store = createStore();
  try {
    const noon = new Date(2026, 11, 10, 12, 0, 0).getTime();
    store.insert(
      "s1",
      assistantEvent(noon, { model: "m", runId: "run-1", usage: assistantUsage(10, 6) }),
      noon,
    );
    store.insert(
      "s1",
      assistantEvent(noon + 1000, { model: "m", runId: "run-1", usage: assistantUsage(0, 0) }),
      noon + 1000,
    );
    store.insert(
      "s1",
      assistantEvent(noon + 2000, {
        model: "delivery-mirror",
        runId: "run-1",
        usage: assistantUsage(0, 0),
      }),
      noon + 2000,
    );
    store.close();
    const snapshot = loadInsightKernel({
      kernelStateRoot: store.root,
      bots: [{ id: "b1", agentId: "agent-a" }],
      from: 0,
      to: Date.now() + 86_400_000,
    });
    assert.deepEqual(snapshot.runCalls, [
      { botId: "b1", agentId: "agent-a", runId: "run-1", outputTokens: 6, model: "m" },
      { botId: "b1", agentId: "agent-a", runId: "run-1", outputTokens: 0, model: "m" },
    ]);
    // Zero-usage attempts still add nothing to the token aggregates.
    assert.equal(snapshot.tokenDays[0]?.output, 6);
    assert.equal(snapshot.runs[0]?.calls, 1);
  } finally {
    rmSync(store.root, { recursive: true, force: true });
  }
});
