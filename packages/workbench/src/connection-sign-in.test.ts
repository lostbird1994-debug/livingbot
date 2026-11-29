import assert from "node:assert/strict";
import test from "node:test";
import type { ServiceConnections } from "../../kernel-runtime/src/connections.ts";
import { ConnectionSignIn } from "./connection-sign-in.ts";
import type { Interaction, Run, Task } from "./contracts.ts";
import { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";

function fixture(agentId = SUPER_ADMIN_AGENT_ID, auth: "none" | "oauth" = "oauth") {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example", agentId });
  const conversation = store.privateConversation(bot.id);
  const { task, submission } = store.beginSubmission({
    submissionId: "sign-in-test",
    botId: bot.id,
    conversationId: conversation.id,
    message: "Configure",
  });
  store.acceptSubmission(submission.id, "sign-in-run", 1);
  store.put("runs", { ...store.get<Run>("runs", "sign-in-run")!, state: "running" });
  store.put("tasks", { ...store.get<Task>("tasks", task.id)!, status: "running" });
  const authority = { agentId, runId: "sign-in-run", sessionKey: submission.sessionKey };
  const connections: ServiceConnections = {
    list: async () => [{ name: "QQ 邮箱", transport: "streamable-http", enabled: true, auth }],
    add: async () => {},
    remove: async () => {},
    setEnabled: async () => {},
    update: async () => {},
  };
  return {
    store,
    task,
    authority,
    connections,
    signIn: new ConnectionSignIn(store, connections, () => 1),
    request: { connection: "QQ 邮箱", toolCallId: "tool-one" },
  };
}

test("a sign-in card appears without holding the turn, so the user can press it later", async () => {
  const f = fixture();
  try {
    const shown = await f.signIn.request(f.authority, f.request);
    assert.equal(shown.status, "pending");
    const prompt = f.store.get<Interaction>("interactions", shown.id)!;
    assert.deepEqual(prompt.signIn, { name: "QQ 邮箱" });
    // The card outlives the turn: the task keeps running and can finish.
    assert.equal(f.store.get<Task>("tasks", f.task.id)?.status, "running");
    assert.equal(f.store.get<Run>("runs", "sign-in-run")?.state, "running");
    assert.deepEqual(await f.signIn.request(f.authority, f.request), shown);
    assert.equal(f.store.list("interactions").length, 1);
  } finally {
    f.store.close();
  }
});

test("only the user's super administrator may place a card, and only for an account sign-in", async () => {
  const ordinary = fixture("ordinary");
  await assert.rejects(ordinary.signIn.request(ordinary.authority, ordinary.request), /超级管理员/);
  ordinary.store.close();
  const credentials = fixture(SUPER_ADMIN_AGENT_ID, "none");
  try {
    await assert.rejects(
      credentials.signIn.request(credentials.authority, credentials.request),
      /账号登录/,
    );
    assert.equal(credentials.store.list("interactions").length, 0);
  } finally {
    credentials.store.close();
  }
  const f = fixture();
  try {
    await assert.rejects(
      f.signIn.request({ ...f.authority, runId: "wrong" }, f.request),
      /authority/,
    );
    await assert.rejects(
      f.signIn.request(f.authority, { ...f.request, connection: "missing" }),
      /找不到/,
    );
    await assert.rejects(f.signIn.request(f.authority, { ...f.request, toolCallId: "" }), /格式/);
    f.store.put("tasks", { ...f.store.get<Task>("tasks", f.task.id)!, routine: { id: "audit" } });
    await assert.rejects(f.signIn.request(f.authority, f.request), /超级管理员/);
    assert.equal(f.store.list("interactions").length, 0);
  } finally {
    f.store.close();
  }
});
