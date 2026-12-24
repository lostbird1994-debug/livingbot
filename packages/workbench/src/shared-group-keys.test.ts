import assert from "node:assert/strict";
import test from "node:test";
import { isLegacyGuestAgentId, parseSharedSessionKey, sharedSessionKey } from "./shared-group-keys.ts";
import { WorkbenchStore } from "./store.ts";

test("shared-group session keys use the Bot's real agent id and parse back", () => {
  const key = sharedSessionKey("atlas-agent", "group-1", "bot-9", 2);
  assert.equal(key, "agent:atlas-agent:livingbot:shared:group-1:bot-9:e2");
  assert.deepEqual(parseSharedSessionKey(key), {
    agentId: "atlas-agent", groupId: "group-1", botId: "bot-9", epoch: 2,
  });
  // Legacy guest ids still parse for cleanup, and are recognised as legacy.
  const legacy = sharedSessionKey("sg0123456789abcdef", "group-1", "bot-9", 0);
  assert.equal(parseSharedSessionKey(legacy)?.agentId, "sg0123456789abcdef");
  assert.equal(isLegacyGuestAgentId("sg0123456789abcdef"), true);
  assert.equal(isLegacyGuestAgentId("atlas-agent"), false);
  assert.equal(parseSharedSessionKey("agent:atlas-agent:explicit:livingbot-conv-1"), undefined);
});

test("engineSessionKey and engineAgentId keep the Bot's identity in every conversation kind", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "小助手", agentId: "real-agent" });
    const privateChat = store.privateConversation(bot.id);
    assert.equal(store.engineAgentId(privateChat.id, bot.id), "real-agent");
    assert.equal(store.engineSessionKey(privateChat.id, bot.id), `agent:real-agent:explicit:livingbot-${privateChat.id}`);

    const normalGroup = store.createConversation("group", [bot.id], "普通群");
    assert.equal(store.engineSessionKey(normalGroup.id, bot.id), `agent:real-agent:livingbot:group:${normalGroup.id}`);

    const now = Date.now();
    const sharedConversation = store.createConversation("group", [bot.id], "共享群");
    store.put("conversations", { ...sharedConversation, sharedGroupId: "shared-group-1" });
    store.put("sharedGroups", {
      id: "shared-group-1", conversationId: sharedConversation.id, title: "共享群",
      ownerMemberId: "owner", botIds: [bot.id], readFolders: [], contextEpoch: 3,
      createdAt: now,
    });
    assert.equal(store.engineAgentId(sharedConversation.id, bot.id), "real-agent");
    assert.equal(
      store.engineSessionKey(sharedConversation.id, bot.id),
      sharedSessionKey("real-agent", "shared-group-1", bot.id, 3),
    );
  } finally {
    store.close();
  }
});
