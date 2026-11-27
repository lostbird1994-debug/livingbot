import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Message } from "./contracts.ts";
import { eventRetention, WorkbenchStore } from "./store.ts";

test("repeated streamed snapshots persist small references and replay the newest complete message once", () => {
  const base = resolve("local/test-fixtures");
  mkdirSync(base, { recursive: true });
  const path = join(mkdtempSync(join(base, "event-journal-")), "workbench.sqlite");
  const store = new WorkbenchStore(path);
  try {
    const message: Message = {
      id: "reply", conversationId: "chat", role: "assistant", blocks: [], final: false, createdAt: 1, updatedAt: 1,
    };
    const observed: Message[] = [];
    store.on("event", (event) => { if (event.type === "messages.changed") observed.push(event.data as Message); });
    for (let index = 0; index < 5; index++) store.put("messages", {
      ...message, blocks: [{ id: "text", kind: "text", text: "x".repeat(100_000 + index) }], updatedAt: index + 1,
    });
    assert.equal(observed.length, 5, "Live delivery retains every real change");
    const unchanged = store.get<Message>("messages", message.id)!;
    const cursor = store.cursor();
    store.put("messages", unchanged);
    assert.equal(store.cursor(), cursor, "A no-op does not append another event");
    const replay = store.eventsAfter(0).filter((event) => event.type === "messages.changed");
    assert.equal(replay.length, 1);
    assert.deepEqual(replay[0].data, unchanged);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      assert(Number(db.prepare("SELECT sum(length(data)) AS bytes FROM events").get()!.bytes) < 1000);
    } finally { db.close(); }
  } finally { store.close(); }
});

test("age, row and byte budgets trim only the replay journal and preserve its monotonic head", () => {
  for (const budget of [
    { maxEntries: 2 },
    { maxAgeMs: 0, now: Date.now() + 60_000 },
    { maxBytes: 1 },
  ]) {
    const store = new WorkbenchStore(":memory:");
    try {
      const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
      const chat = store.privateConversation(bot.id);
      store.put("messages", {
        id: "reply", conversationId: chat.id, role: "assistant", blocks: [{ id: "text", kind: "text", text: "Keep this" }],
        final: true, createdAt: 1, updatedAt: 1,
      });
      for (let index = 0; index < 5; index++) store.recordEvent("synthetic", `event-${index}`, { index });
      const head = store.cursor();
      const result = store.pruneEvents(budget);
      assert(result.removed > 0);
      assert(result.floor > 0);
      assert.equal(store.cursor(), head);
      assert(store.get("bots", bot.id));
      assert.equal(store.messages(chat.id).length, 1);
      assert(store.eventsAfter(0).length <= 2);
      assert(store.recordEvent("new", "new", {}).cursor > head);
    } finally { store.close(); }
  }
});

test("the floor survives reopen even after the entire replay journal was trimmed", () => {
  const base = resolve("local/test-fixtures");
  mkdirSync(base, { recursive: true });
  const path = join(mkdtempSync(join(base, "event-floor-")), "workbench.sqlite");
  const store = new WorkbenchStore(path);
  const head = store.recordEvent("synthetic", "one", {}).cursor;
  store.pruneEvents({ maxEntries: 0 });
  store.close();
  const reopened = new WorkbenchStore(path);
  try {
    assert.equal(reopened.eventFloor(), head);
    assert.equal(reopened.cursor(), head);
    assert.equal(reopened.recordEvent("synthetic", "two", {}).cursor, head + 1);
  } finally { reopened.close(); }
});

test("explicit legacy compaction preserves records and hydrates changed and delivered events", () => {
  const base = resolve("local/test-fixtures");
  mkdirSync(base, { recursive: true });
  const path = join(mkdtempSync(join(base, "event-legacy-")), "workbench.sqlite");
  const store = new WorkbenchStore(path);
  try {
    const message: Message = {
      id: "reply", conversationId: "chat", role: "assistant",
      blocks: [{ id: "text", kind: "text", text: "Current complete reply" }],
      final: true, createdAt: 1, updatedAt: 2,
    };
    store.put("messages", message);
    store.put("settings", { id: "migration", complete: true });
    store.put("voiceCredentials", { id: "voice", secret: "synthetic-secret" });
    const db = new DatabaseSync(path);
    try {
      db.exec("UPDATE events SET record_kind=NULL,data='{\"old\":true}' WHERE entity_id IN ('reply','migration')");
    } finally { db.close(); }
    store.recordEvent("messages.delivered", "reply", { old: true });
    store.recordEvent("migration.changed", "migration", { complete: false });
    store.recordEvent("messages.changed", "missing", { id: "missing", text: "Historical only" });
    store.recordEvent("synthetic", "custom", { keep: true });
    assert.equal(store.compactEventSnapshots(), 4);
    assert.equal(store.compactEventSnapshots(), 0);
    const replay = store.eventsAfter(0);
    assert.deepEqual(replay.find((event) => event.type === "messages.delivered")?.data, message);
    assert.deepEqual(replay.find((event) => event.type === "migration.changed")?.data,
      { id: "migration", complete: true });
    assert.deepEqual(replay.find((event) => event.entityId === "missing")?.data,
      { id: "missing", text: "Historical only" });
    assert.deepEqual(replay.find((event) => event.entityId === "custom")?.data, { keep: true });
    assert.deepEqual(replay.find((event) => event.entityId === "voice")?.data, { id: "voice" });
    assert.deepEqual(store.get("messages", "reply"), message);
  } finally { store.close(); }
});

test("growth triggers bounded retention without a timer or deleting product records", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    for (let index = 0; index < eventRetention.maxEntries + 1024; index++)
      store.recordEvent("synthetic", `event-${index}`, { index });
    assert(store.eventFloor() > 0);
    assert(store.cursor() - store.eventFloor() <= eventRetention.maxEntries + 511);
    assert(store.get("bots", bot.id));
  } finally { store.close(); }
});

test("large distinct replies replay in bounded pages without losing a later event", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    for (let index = 0; index < 4; index++) store.put("messages", {
      id: `reply-${index}`, conversationId: "chat", role: "assistant",
      blocks: [{ id: "text", kind: "text", text: "x".repeat(300_000) }], final: true, createdAt: 1, updatedAt: 1,
    });
    const first = store.eventsAfter(0);
    assert.equal(first.filter((event) => event.type === "messages.changed").length, 1);
    const all = [...first];
    for (;;) {
      const next = store.eventsAfter(all.at(-1)!.cursor);
      if (!next.length) break;
      all.push(...next);
    }
    assert.deepEqual(all.filter((event) => event.type === "messages.changed").map((event) => event.entityId),
      ["reply-0", "reply-1", "reply-2", "reply-3"]);
  } finally { store.close(); }
});
