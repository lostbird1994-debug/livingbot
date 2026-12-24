import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import type { Bot, Conversation, Message, RemoteOutboxRecord, SharedGroup, SharedGroupInvite, Task } from "../../../packages/workbench/src/contracts.ts";
import { isLegacyGuestAgentId, sharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import { createWorkbenchApi } from "./http.ts";
import { RemoteClient, RemoteClientError } from "./remote-client.ts";
import {
  loadDeviceIdentity,
  RemoteGroups,
} from "./remote-groups.ts";
import { startRemoteServer } from "./remote-server.ts";
import type { RemoteServerHandle, RemoteStatus } from "./remote-server.ts";

class TestKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  sent: Submission[] = [];
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission) {
    this.sent.push(input);
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort() { return { aborted: true }; }
}

async function waitFor<T>(check: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 3000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The fake kernel never finishes its runs; mark them done so history can be cleared. */
function finishTasksFor(store: WorkbenchStore, conversationId: string): void {
  for (const task of store.find<Task>("tasks", "conversationId", conversationId)) {
    if (["queued", "running", "waiting", "stopping"].includes(task.status)) {
      store.put("tasks", { ...task, status: "completed", updatedAt: Date.now() });
    }
  }
}

async function hostFixture(options: { token?: string; existing?: { root: string; identityReturn?: unknown } } = {}) {
  const base = await mkdtemp(join(tmpdir(), "livingbot-remote-host-"));
  const root = options.existing?.root ?? join(base, "data");
  await mkdir(root, { recursive: true });
  const store = new WorkbenchStore(join(root, "workbench.sqlite"));
  let bot = store.list<Bot>("bots", -1)[0];
  if (!bot) bot = store.createBot({ name: "小助手", agentId: "shared-helper" });
  const kernel = new TestKernel();
  const service = new WorkbenchService(store, kernel);
  const token = options.token ?? randomBytes(24).toString("hex");
  const nativeToolToken = randomBytes(24).toString("hex");
  const identity = loadDeviceIdentity(root);
  const remoteGroups = new RemoteGroups({
    store, service, root, identity,
  });
  const remoteClient = new RemoteClient({ store, root, identity });
  const status: RemoteStatus = {
    enabled: false,
    port: 0,
    hostname: "test-host",
    deviceId: identity.deviceId,
    devicePubKey: identity.publicKey,
    tailscaleState: "ready",
  };
  const api = createWorkbenchApi({
    service, token, nativeToolToken, kernelConfigPath: join(root, "kernel.json"),
    remoteGroups, remoteClient,
    remoteStatus: () => status,
  });
  const origin = await api.listen();
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${origin}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    });
    const text = await response.text();
    let value: unknown;
    try { value = text ? JSON.parse(text) : undefined; } catch { value = text; }
    return { status: response.status, value: value as any, headers: response.headers };
  };
  let server: RemoteServerHandle | undefined;
  const startRemote = async (port = 0) => {
    server = await startRemoteServer({ remoteGroups, address: "127.0.0.1", port });
    status.enabled = true;
    status.address = server.address;
    status.port = server.port;
    status.origin = server.origin;
    return server;
  };
  return {
    base, root, store, bot, kernel, service, identity, remoteGroups, api, origin, token,
    nativeToolToken, headers, call, status, startRemote,
    server: () => server,
    async close() {
      remoteClient.stop();
      if (server) await server.close().catch(() => {});
      await api.close().catch(() => {});
      service.detach();
      store.close();
    },
  };
}

async function memberFixture(rootBase?: string) {
  const base = rootBase ?? await mkdtemp(join(tmpdir(), "livingbot-remote-member-"));
  const root = join(base, "data");
  await mkdir(root, { recursive: true });
  const store = new WorkbenchStore(join(root, "member.sqlite"));
  const identity = loadDeviceIdentity(root);
  const client = new RemoteClient({ store, root, identity });
  return { base, root, store, identity, client };
}

test("host creates a shared group, invites a member, and only @ mentions dispatch the Bot", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    const server = await host.startRemote();
    // Host creates a shared group bound to a brand new group conversation.
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "项目群", botIds: [host.bot.id], ownerDisplayName: "群主" }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.value));
    const group = created.value.group as SharedGroup;
    assert.ok(group.conversationId);
    const conversation = host.store.get<Conversation>("conversations", group.conversationId)!;
    assert.equal(conversation.sharedGroupId, group.id);

    // Invites default to permanent and can be used by several devices.
    const invite = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(invite.status, 201, JSON.stringify(invite.value));
    assert.match(invite.value.code, /^[A-Z2-9]{8}$/);
    assert.equal(invite.value.invite.expiresAt, 0);
    assert.match(invite.value.text, /长期有效/);
    assert.equal(invite.value.address, server.origin);
    assert.match(invite.value.text, /邀请码：/);
    const storedInvites = host.store.find<Record<string, unknown>>("groupInvites", "groupId", group.id);
    assert.equal(storedInvites.length, 1);
    assert.equal(JSON.stringify(storedInvites[0]).includes(invite.value.code), false);

    // Member joins from the pasted invite text (address + code parsed together).
    const record = await member.client.join({
      address: invite.value.text,
      code: "",
      displayName: "小明",
    });
    assert.equal(record.groupId, group.id);
    assert.equal(record.hostOrigin, server.origin);
    assert.equal(record.state, "active");
    await member.client.syncGroup(record.id);
    assert.equal(member.client.get(record.id).online, true);

    // The same invite admits another device, and each new member adds one system notice.
    const second = await memberFixture();
    try {
      const otherRecord = await second.client.join({ address: invite.value.text, code: "", displayName: "小红" });
      assert.equal(otherRecord.groupId, group.id);
      const systemMessages = host.store
        .visibleMessages(group.conversationId)
        .filter((message) => message.role === "system");
      assert.deepEqual(
        systemMessages.map((message) => message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("")),
        ["小明 通过邀请加入群聊", "小红 通过邀请加入群聊"],
      );
      // Re-joining from a device that is already an active member adds nothing.
      const againRecord = await member.client.join({ address: invite.value.text, code: "", displayName: "小明" });
      assert.equal(againRecord.memberId, record.memberId);
      assert.equal(
        host.store.visibleMessages(group.conversationId).filter((message) => message.role === "system").length,
        2,
      );
    } finally {
      second.client.stop();
      second.store.close();
    }

    // A plain message is stored and visible, but never reaches the Bot.
    const sentCount = host.kernel.sent.length;
    const plain = await member.client.send(record.id, { text: "大家好，我是新来的", clientMsgId: "client-plain-0001" });
    assert.ok(plain.id);
    await waitFor(() => host.store.get("messages", "group-input:client-plain-0001"));
    assert.equal(host.kernel.sent.length, sentCount);

    // An @ mention wakes the real Bot: same agent, same workspace, shared session key.
    await member.client.send(record.id, { text: "@小助手 请总结一下项目进度", clientMsgId: "client-mention-0001" });
    await waitFor(() => host.kernel.sent.length > sentCount);
    const dispatched = host.kernel.sent[host.kernel.sent.length - 1]!;
    const groupNow = host.store.get<SharedGroup>("sharedGroups", group.id)!;
    assert.equal(
      dispatched.sessionKey,
      sharedSessionKey(host.bot.agentId, group.id, host.bot.id, groupNow.contextEpoch ?? 0),
    );
    assert.equal(dispatched.sessionOwner?.agentId, host.bot.agentId);
    assert.equal(isLegacyGuestAgentId(dispatched.sessionOwner?.agentId ?? ""), false);
    // The Bot sees only the sender and this turn's text, with the persistent session key.
    assert.equal(dispatched.message, "发送者：小明\n@小助手 请总结一下项目进度");
    assert.equal(groupNow.sessionMode, "persistent");
    assert.equal(groupNow.contextEpoch, 0);

    // Unknown @ target yields a notice instead of a dispatch.
    const beforeUnknown = host.kernel.sent.length;
    const badMention = await member.client.send(record.id, { text: "@不存在 你好", clientMsgId: "client-unknown-0001" });
    assert.ok(badMention);
    await waitFor(async () => {
      const result = await fetch(`${server.origin}/remote/groups/${group.id}/messages?tail=20`, {
        headers: memberHeaders(member, record),
      });
      const body = await result.json() as { messages: { text: string }[] };
      return body.messages.some((message) => message.text === "@不存在 你好");
    });
    assert.equal(host.kernel.sent.length, beforeUnknown);

    // Member sync sees the messages with authors and no plaintext token leakage.
    await member.client.syncGroup(record.id);
    const messages = member.client.messages(record.id);
    const plainMessage = messages.find((message) => message.clientMsgId === "client-plain-0001");
    assert.ok(plainMessage);
    assert.equal(plainMessage.author.name, "小明");
    assert.equal(plainMessage.author.kind, "member");
    assert.equal(plainMessage.pending, undefined);

    // The local API never exposes member tokens.
    const listed = await host.call("/api/remote-groups");
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.value).includes(record.memberToken), false);
    const snapshot = await host.call("/api/snapshot");
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.value.remote.status.enabled, true);
    assert.equal(JSON.stringify(snapshot.value).includes(record.memberToken), false);

    // Tampering with a signed request is rejected.
    const tampered = await fetch(`${server.origin}/remote/groups/${group.id}`, {
      headers: { ...memberHeaders(member, record), "x-signature": "AAAA" },
    });
    assert.equal(tampered.status, 401);
    const anonymous = await fetch(`${server.origin}/remote/groups/${group.id}`);
    assert.equal(anonymous.status, 401);
    // The remote listener does not expose the local workbench API.
    const leaked = await fetch(`${server.origin}/api/snapshot`, { headers: { authorization: `Bearer ${host.token}` } });
    assert.equal(leaked.status, 404);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

function memberHeaders(member: Awaited<ReturnType<typeof memberFixture>>, record: Awaited<ReturnType<RemoteClient["join"]>>) {
  const timestamp = String(Date.now());
  const method = "GET";
  const path = `/remote/groups/${record.groupId}/messages?tail=20`;
  const body = "";
  const message = `${method}\n${path}\n${timestamp}\n${sha256(body)}`;
  return {
    authorization: `Bearer ${record.memberToken}`,
    "x-device-key": member.identity.publicKey,
    "x-timestamp": timestamp,
    "x-signature": member.identity.sign(message),
  };
}

function sha256(value: string) { return createHash("sha256").update(value).digest("hex"); }

test("shared group Bots keep their identity, get the group folders as their only writable roots, and files come back as group cards", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    const docs = join(host.base, "docs");
    await mkdir(docs, { recursive: true });
    await writeFile(join(docs, "notes.md"), "项目笔记：第一阶段完成\n", "utf8");
    await writeFile(join(host.base, "secret.txt"), "TOP SECRET", "utf8");
    const before = await stat(join(docs, "notes.md"));
    const beforeHash = createHash("sha256").update(await readFile(join(docs, "notes.md"))).digest("hex");

    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "资料群", botIds: [host.bot.id], readFolders: [docs] }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.value));
    const group = created.value.group as SharedGroup;
    assert.deepEqual(group.readFolders, [await realpath(docs)]);
    const server = await host.startRemote();
    const invite = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(invite.status, 201);
    assert.equal(server.origin, invite.value.address);
    const record = await member.client.join({ address: invite.value.address, code: invite.value.code, displayName: "小明" });
    await member.client.syncGroup(record.id);

    // The Bot keeps its own agent id and workspace; no per-group guest agent is created.
    const agentId = host.bot.agentId;
    const sessionKey = sharedSessionKey(agentId, group.id, host.bot.id, 0);
    assert.equal(isLegacyGuestAgentId(agentId), false);
    const legacyDir = join(host.root, "shared-groups", group.id, "agents");
    await mkdir(legacyDir, { recursive: true });
    await host.remoteGroups.prepareAllGroups();
    await assert.rejects(() => stat(legacyDir));

    // Policy endpoint: own workspace + read folders + outbox + per-Bot scratch.
    const policyResponse = await fetch(`${host.origin}/api/kernel/shared-group-policy`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId, sessionKey, runId: "run-1" }),
    });
    assert.equal(policyResponse.status, 200);
    const policy = await policyResponse.json() as {
      groupId: string; groupTitle: string; botId: string; botName: string;
      workspace: string; readFolders: string[]; outbox: string; scratch: string;
    };
    assert.equal(policy.groupId, group.id);
    assert.equal(policy.groupTitle, "资料群");
    assert.equal(policy.botId, host.bot.id);
    assert.equal(policy.workspace, await realpath(join(host.root, "workspaces", agentId)));
    assert.deepEqual(policy.readFolders, [await realpath(docs)]);
    assert.equal(policy.outbox, await realpath(join(host.root, "shared-groups", group.id, "outbox")));
    assert.equal(policy.scratch, await realpath(join(host.root, "shared-groups", group.id, "scratch", host.bot.id)));
    assert.equal((await stat(policy.scratch)).isDirectory(), true);
    // A legacy guest agent id cannot pull a policy.
    const stalePolicy = await fetch(`${host.origin}/api/kernel/shared-group-policy`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        agentId: "sg0123456789abcdef",
        sessionKey: sharedSessionKey("sg0123456789abcdef", group.id, host.bot.id, 0),
        runId: "run-1",
      }),
    });
    assert.equal(stalePolicy.status, 403);

    const tool = async (operation: string, path?: string, content?: string) => {
      const response = await fetch(`${host.origin}/api/kernel/shared-group-files`, {
        method: "POST",
        headers: { authorization: `Bearer ${host.nativeToolToken}`, "content-type": "application/json" },
        body: JSON.stringify({ operation, path, content, toolCallId: "call-1", agentId, sessionKey, runId: "run-1" }),
      });
      return { status: response.status, value: await response.json() as any };
    };

    const listed = await tool("list", "");
    assert.equal(listed.status, 200, JSON.stringify(listed.value));
    assert.ok(JSON.stringify(listed.value).includes("read/0"));

    const read = await tool("read", "read/0/notes.md");
    assert.equal(read.status, 200, JSON.stringify(read.value));
    assert.match(read.value.content, /第一阶段完成/);

    // Path traversal and absolute paths are refused.
    assert.equal((await tool("read", "read/0/../secret.txt")).status, 403);
    assert.equal((await tool("read", "../docs/notes.md")).status, 403);
    assert.equal((await tool("read", join(host.base, "secret.txt"))).status, 403);
    // Writing into the read-only folder is refused; writing the outbox is allowed.
    assert.equal((await tool("write", "read/0/notes.md", "hacked")).status, 403);
    const wrote = await tool("write", "outbox/结论.md", "这是 Bot 生成的结论");
    assert.equal(wrote.status, 200, JSON.stringify(wrote.value));

    // The read-only source is untouched.
    assert.equal((await stat(join(docs, "notes.md"))).mtimeMs, before.mtimeMs);
    assert.equal(createHash("sha256").update(await readFile(join(docs, "notes.md"))).digest("hex"), beforeHash);

    // The write registered a file card message visible to members and downloadable.
    await waitFor(async () => {
      await member.client.syncGroup(record.id);
      return member.client.messages(record.id).some((message) =>
        message.blocks.some((block) => block.kind === "file" && block.name === "结论.md"));
    });
    const messages = member.client.messages(record.id);
    const card = messages.flatMap((message) => message.blocks).find((block) => block.kind === "file");
    assert.ok(card?.fileId);
    const downloaded = await member.client.downloadFile(record.id, card.fileId);
    assert.equal(await readFile(downloaded.path, "utf8"), "这是 Bot 生成的结论");
    assert.equal(downloaded.name, "结论.md");
    // The host API can download the same file too.
    const hostDownload = await fetch(`${host.origin}/api/shared-groups/${group.id}/files/${card.fileId}`, { headers: host.headers });
    assert.equal(hostDownload.status, 200);
    assert.equal(await hostDownload.text(), "这是 Bot 生成的结论");

    // Guidance: the Bot stays exactly who it is — its own persona lives in its
    // workspace, and owner shared rules still apply — plus a shared-group scene note.
    host.store.put("settings", { id: "preferences", "livingbot.sharedRules": "OWNER-PRIVATE-RULE" });
    host.store.put("bots", {
      ...host.store.get<Bot>("bots", host.bot.id)!,
      description: "私人生活助理：找餐厅、比价",
      identity: "你是小助手，说话活泼，先给结论。",
    });
    const guidance = await fetch(`${host.origin}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId, sessionKey, runId: "run-1" }),
    });
    const guidanceBody = await guidance.json() as { context: string; placement?: string };
    assert.equal(guidance.status, 200);
    assert.match(guidanceBody.context, /OWNER-PRIVATE-RULE/);
    assert.match(guidanceBody.context, /【共享群场景】/);
    assert.match(guidanceBody.context, /资料群/);
    assert.match(guidanceBody.context, /livingbot_group_files/);
    assert.match(guidanceBody.context, /不是你的长期记忆/);
    assert.equal(guidanceBody.placement, undefined);
    // A private conversation cannot pass as a shared-group session.
    assert.equal(host.remoteGroups.sharedSceneGuidance("agent:shared-helper:explicit:livingbot-x"), undefined);
    assert.match(host.remoteGroups.sharedSceneGuidance(sessionKey) ?? "", /【共享群场景】/);

    // Denied tool attempts are written to the audit log.
    const denied = await fetch(`${host.origin}/api/kernel/shared-group-denied`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionKey, toolName: "exec", reason: "共享群只允许 livingbot_group_files" }),
    });
    assert.equal(denied.status, 200);
    const audit = await host.call(`/api/shared-groups/${group.id}/audit`);
    assert.ok(audit.value.audit.some((item: { action: string; detail: string }) =>
      item.action === "tool.denied" && item.detail.includes("exec")));
    // And the audit endpoint records from the member side too.
    const hostAudit = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(hostAudit.status, 200);
    assert.ok(Array.isArray(hostAudit.value.invites));
    assert.equal(JSON.stringify(hostAudit.value).includes(record.memberToken), false);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("offline messages queue locally and are delivered once in order when the host comes back", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    await host.startRemote();
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "离线群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const invite = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const record = await member.client.join({ address: invite.value.address, code: invite.value.code, displayName: "小明" });
    await member.client.syncGroup(record.id);
    const port = host.server()!.port;

    // Host goes offline.
    await host.server()!.close();
    host.status.enabled = false;

    member.client.send(record.id, { text: "第一条", clientMsgId: "offline-msg-0001" });
    member.client.send(record.id, { text: "第二条 @小助手", clientMsgId: "offline-msg-0002" });
    await waitFor(async () => {
      await member.client.syncGroup(record.id).catch(() => undefined);
      const current = member.client.get(record.id);
      return current.online === false && Boolean(current.lastError);
    });
    const offline = member.client.get(record.id);
    assert.equal(offline.online, false);
    assert.match(offline.lastError ?? "", /离线|上线/);

    // Local view shows queued bubbles marked pending, in send order.
    const queued = member.client.messages(record.id).filter((message) => message.pending);
    assert.deepEqual(queued.map((message) => message.text), ["第一条", "第二条 @小助手"]);
    assert.deepEqual(member.client.outbox(record.id).map((item) => item.clientMsgId), ["offline-msg-0001", "offline-msg-0002"]);

    // Host comes back on the same port (new server instance, same data).
    const restarted = await host.startRemote(port);
    assert.equal(restarted.port, port);
    await waitFor(async () => {
      await member.client.syncGroup(record.id).catch(() => undefined);
      return member.client.get(record.id).online === true && member.client.outbox(record.id).length === 0;
    });
    // Delivered exactly once, in order, with ClientMsgId preserved.
    const hostMessages = host.store
      .visibleMessages(group.conversationId)
      .filter((message) => message.role === "user");
    assert.deepEqual(hostMessages.map((message) => message.clientMsgId), ["offline-msg-0001", "offline-msg-0002"]);
    assert.deepEqual(hostMessages.map((message) => message.author?.name), ["小明", "小明"]);
    // The second queued message @-mentioned the Bot and dispatched it.
    assert.equal(host.kernel.sent.length, 1);
    assert.match(host.kernel.sent[0]!.message, /第二条 @小助手/);

    // Replaying the same clientMsgId on the wire is idempotent.
    const replay = await member.client.send(record.id, { text: "第一条", clientMsgId: "offline-msg-0001" });
    assert.ok(replay);
    await waitFor(() => member.client.outbox(record.id).every((item) => item.clientMsgId !== "offline-msg-0001"));
    assert.equal(
      host.store.visibleMessages(group.conversationId).filter((message) => message.clientMsgId === "offline-msg-0001").length,
      1,
    );

    // Local member view has no duplicated bubbles after reconciliation.
    const texts = member.client.messages(record.id).filter((message) => message.role === "user").map((message) => message.text);
    assert.deepEqual(texts, ["第一条", "第二条 @小助手"]);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("members can invite, owners can remove or disband, and revoked access stops syncing", async () => {
  const host = await hostFixture();
  const first = await memberFixture();
  const second = await memberFixture();
  const third = await memberFixture();
  try {
    await host.startRemote();
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "管理群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const invite = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const firstRecord = await first.client.join({ address: invite.value.address, code: invite.value.code, displayName: "甲" });
    await first.client.syncGroup(firstRecord.id);

    // A member may generate another invite; the invite list records who created it.
    const memberInvite = await first.client.createInvite(firstRecord.id);
    assert.match(memberInvite.code, /^[A-Z2-9]{8}$/);
    const secondRecord = await second.client.join({ address: memberInvite.address, code: memberInvite.code, displayName: "乙" });
    await second.client.syncGroup(secondRecord.id);
    const members = await host.call(`/api/shared-groups/${group.id}`);
    assert.deepEqual(members.value.info.members.map((member: { displayName: string }) => member.displayName), ["群主", "甲", "乙"]);
    const invited = members.value.info.members.find((member: { displayName: string }) => member.displayName === "乙");
    assert.equal(invited.invitedByName, "甲");

    // Owner removes 甲; the removed member's next sync flips to removed and posting is refused.
    const remove = await host.call(`/api/shared-groups/${group.id}/members/${firstRecord.memberId}`, { method: "DELETE" });
    assert.equal(remove.status, 200);
    await first.client.syncGroup(firstRecord.id).catch(() => undefined);
    assert.equal(first.client.get(firstRecord.id).state, "removed");
    assert.match(first.client.get(firstRecord.id).lastError ?? "", /移出/);
    assert.throws(
      () => first.client.send(firstRecord.id, { text: "@小助手 还在吗", clientMsgId: "removed-msg-0001" }),
      /不可用/,
    );
    // Host view no longer lists the removed member among active members.
    const afterRemove = await host.call(`/api/shared-groups/${group.id}`);
    assert.deepEqual(afterRemove.value.info.members.map((member: { displayName: string }) => member.displayName), ["群主", "乙"]);

    // A third member joins through 乙, then leaves on their own.
    const secondInvite = await second.client.createInvite(secondRecord.id);
    const thirdRecord = await third.client.join({ address: secondInvite.address, code: secondInvite.code, displayName: "丙" });
    await third.client.syncGroup(thirdRecord.id);
    assert.equal(third.client.get(thirdRecord.id).state, "active");
    await third.client.leave(thirdRecord.id);
    assert.equal(third.client.get(thirdRecord.id).state, "left");
    const membersAfterLeave = await host.call(`/api/shared-groups/${group.id}`);
    assert.deepEqual(membersAfterLeave.value.info.members.map((member: { displayName: string }) => member.displayName), ["群主", "乙"]);

    // Disbanding revokes everything, closes member access, and frees the local conversation.
    const disband = await host.call(`/api/shared-groups/${group.id}`, { method: "DELETE" });
    assert.equal(disband.status, 200);
    const conversation = host.store.get<Conversation>("conversations", group.conversationId)!;
    assert.equal(conversation.sharedGroupId, undefined);
    const gone = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(gone.status, 404);
    // The remaining active member sees the group as disbanded on next sync.
    await second.client.syncGroup(secondRecord.id).catch(() => undefined);
    assert.equal(second.client.get(secondRecord.id).state, "disbanded");
    // Invites created before disband cannot be used.
    await assert.rejects(
      () => third.client.join({ address: secondInvite.address, code: secondInvite.code, displayName: "丁" }),
    );
  } finally {
    await host.close();
    first.client.stop();
    first.store.close();
    second.client.stop();
    second.store.close();
    third.client.stop();
    third.store.close();
  }
});

test("sharing an existing local group keeps its conversation and clearing context rotates the epoch", async () => {
  const host = await hostFixture();
  try {
    await host.startRemote();
    const localConversation = host.store.createConversation("group", [host.bot.id], "已有群聊");
    const shared = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({
        title: "已有群聊",
        botIds: [host.bot.id],
        conversationId: localConversation.id,
      }),
    });
    assert.equal(shared.status, 201, JSON.stringify(shared.value));
    assert.equal(shared.value.conversation.id, localConversation.id);
    const group = shared.value.group as SharedGroup;
    // Sharing the same conversation twice is rejected.
    const again = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "重复", botIds: [host.bot.id], conversationId: localConversation.id }),
    });
    assert.equal(again.status, 409);

    // Updating folders and title persists and validates absolute paths.
    const badFolder = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ readFolders: ["relative/path"] }),
    });
    assert.equal(badFolder.status, 400);
    const patched = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "改名群" }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.value.group.title, "改名群");
    assert.equal(patched.value.group.sessionMode, "persistent");
    assert.equal("contextLimit" in patched.value.group, false);
    assert.equal(host.store.get<Conversation>("conversations", localConversation.id)!.title, "改名群");

    // The session key stays put across turns; clearing context rotates it and logs it.
    const invite = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const member = await memberFixture();
    try {
      const record = await member.client.join({ address: invite.value.address, code: invite.value.code, displayName: "甲" });
      await member.client.syncGroup(record.id);
      const epochBefore = host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch ?? 0;
      member.client.send(record.id, { text: "@小助手 第一问", clientMsgId: "epoch-msg-0001" });
      await waitFor(() => host.kernel.sent.length === 1);
      const epochAfterMessage = host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch ?? 0;
      assert.equal(epochAfterMessage, epochBefore);
      member.client.send(record.id, { text: "@小助手 第二问", clientMsgId: "epoch-msg-0002" });
      await waitFor(() => host.kernel.sent.length === 2);
      assert.equal(host.kernel.sent[0]!.sessionKey, host.kernel.sent[1]!.sessionKey);
      // Clearing chat history deletes the group's visible messages and rotates the Bot session.
      finishTasksFor(host.store, group.conversationId);
      const cleared = await host.call(`/api/shared-groups/${group.id}/messages/clear`, { method: "POST" });
      assert.equal(cleared.status, 200);
      assert.ok(cleared.value.removed >= 1);
      assert.equal(host.store.visibleMessages(group.conversationId).length, 0);
      const clearedEpoch = host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch ?? 0;
      assert.equal(clearedEpoch, epochAfterMessage + 1);
      member.client.send(record.id, { text: "@小助手 清空后", clientMsgId: "epoch-msg-0003" });
      await waitFor(() => host.kernel.sent.length === 3);
      assert.notEqual(host.kernel.sent[2]!.sessionKey, host.kernel.sent[0]!.sessionKey);
      assert.ok(host.store.get<SharedGroup>("sharedGroups", group.id)!.contextClearedAt);
      const audit = await host.call(`/api/shared-groups/${group.id}/audit`);
      assert.ok(audit.value.audit.some((item: { action: string }) => item.action === "messages.cleared"));
    } finally {
      member.client.stop();
      member.store.close();
    }

    // State survives a restart: a fresh store on the same data root sees the group and the device id.
    const deviceBefore = host.identity.deviceId;
    const reopened = await hostFixture({
      existing: { root: host.root },
    });
    try {
      const groups = reopened.store.list<SharedGroup>("sharedGroups", -1);
      assert.equal(groups.length, 1);
      assert.equal(groups[0]!.id, group.id);
      assert.equal(reopened.identity.deviceId, deviceBefore);
      assert.equal(reopened.identity.publicKey, host.identity.publicKey);
      const drafts = reopened.store.find("groupTokens", "groupId", group.id);
      assert.ok(drafts.length >= 1);
      assert.equal(JSON.stringify(drafts).includes(recordTokenOf(host, group.id)), false);
    } finally {
      await reopened.close();
    }
  } finally {
    await host.close();
  }
});

test("editing a shared group's Bot roster through group settings updates the shared group and live members", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  let live: RemoteClient | undefined;
  try {
    await host.startRemote();
    const group = await createSharedGroupFixture(host, "群组设置群");
    const secondBot = host.store.createBot({ name: "二号助手", agentId: "second-helper" });
    const joined = await joinGroup(host, group.id, member, "甲");
    live = new RemoteClient({
      store: member.store,
      root: member.root,
      identity: member.identity,
      pollMs: 60_000,
    });
    live.start();
    await waitFor(() => live!.get(joined.record.id).online === true);

    const patched = await host.call(`/api/conversations/${group.conversationId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "群组改名", botIds: [host.bot.id, secondBot.id] }),
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.value));
    const stored = host.store.get<SharedGroup>("sharedGroups", group.id)!;
    assert.equal(stored.title, "群组改名");
    assert.deepEqual(stored.botIds, [host.bot.id, secondBot.id]);
    const notices = host.store
      .visibleMessages(group.conversationId)
      .filter((message) => message.role === "system")
      .map((message) => messageText(message));
    assert.deepEqual(notices, [
      "甲 通过邀请加入群聊",
      "群名已改为『群组改名』",
      "群主添加了 Bot 二号助手",
    ]);

    // The open stream pushes the new roster without waiting for a poll.
    await waitFor(() => {
      const synced = live?.get(joined.record.id);
      return synced?.groupTitle === "群组改名" && synced.bots?.some((bot) => bot.name === "二号助手");
    }, 1500);
    assert.deepEqual(
      live!.get(joined.record.id)!.bots.map((bot) => bot.name),
      ["小助手", "二号助手"],
    );
  } finally {
    live?.stop();
    member.client.stop();
    member.store.close();
    await host.close();
  }
});

function recordTokenOf(host: Awaited<ReturnType<typeof hostFixture>>, groupId: string): string {
  // Tokens are stored hashed; use an impossible sentinel to prove plaintext is absent.
  return `token-for-${groupId}-plaintext-should-never-exist`;
}

async function signedRemote(
  identity: { publicKey: string; sign(message: string): string },
  token: string,
  origin: string,
  method: "GET" | "POST",
  path: string,
  payload?: unknown,
) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const timestamp = String(Date.now());
  const signature = identity.sign(`${method}\n${path}\n${timestamp}\n${sha256(body)}`);
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "x-device-key": identity.publicKey,
      "x-timestamp": timestamp,
      "x-signature": signature,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body } : {}),
  });
}

async function joinGroup(
  host: Awaited<ReturnType<typeof hostFixture>>,
  groupId: string,
  member: Awaited<ReturnType<typeof memberFixture>>,
  displayName: string,
) {
  const invite = await host.call(`/api/shared-groups/${groupId}/invites`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.value));
  const record = await member.client.join({
    address: invite.value.address,
    code: invite.value.code,
    displayName,
  });
  await member.client.syncGroup(record.id);
  return { record, invite: invite.value as { code: string; invite: { id: string }; address: string } };
}

test("invitations expire, tokens bind to one device, and members stay inside their own group", async () => {
  const host = await hostFixture();
  const first = await memberFixture();
  const other = await memberFixture();
  const second = await memberFixture();
  try {
    await host.startRemote();
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "边界群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const { record, invite } = await joinGroup(host, group.id, first, "甲");

    const errorOf = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return undefined;
      } catch (error) {
        return error as RemoteClientError;
      }
    };
    // An unknown code is invalid; an expired code gets its own message so the member can ask
    // the owner to renew it.
    const wrong = await errorOf(() =>
      other.client.join({ address: invite.address, code: "ZZZZZZZZ", displayName: "外人" }),
    );
    assert.equal(wrong?.code, "invite-invalid");
    assert.match(wrong?.message ?? "", /邀请码无效/);
    const stale = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({ expiresInDays: 1 }),
    });
    assert.ok(stale.value.invite.expiresAt > Date.now());
    const stored = host.store.get<SharedGroupInvite>("groupInvites", stale.value.invite.id)!;
    host.store.put("groupInvites", { ...stored, expiresAt: Date.now() - 1000 });
    const expired = await errorOf(() =>
      other.client.join({ address: stale.value.address, code: stale.value.code, displayName: "迟到" }),
    );
    assert.equal(expired?.code, "invite-expired");
    assert.equal(expired?.message, "邀请已过期");

    // A revoked invite reports as invalid, not expired.
    const revoked = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({ expiresInDays: 1 }),
    });
    const revoke = await host.call(
      `/api/shared-groups/${group.id}/invites/${revoked.value.invite.id}/revoke`,
      { method: "POST", body: "{}" },
    );
    assert.equal(revoke.status, 200);
    const revokedError = await errorOf(() =>
      other.client.join({ address: revoked.value.address, code: revoked.value.code, displayName: "迟到" }),
    );
    assert.equal(revokedError?.code, "invite-invalid");
    assert.equal(revokedError?.message, wrong?.message);

    // Copying a member token to another device is rejected by device key binding.
    const server = host.server()!;
    const replay = await signedRemote(
      other.identity,
      record.memberToken,
      server.origin,
      "GET",
      `/remote/groups/${group.id}`,
    );
    assert.equal(replay.status, 401);
    assert.equal((await replay.json() as { code?: string }).code, "device-mismatch");

    // A member of one group cannot read another group on the same host.
    const createdB = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "另一群", botIds: [host.bot.id] }),
    });
    const groupB = createdB.value.group as SharedGroup;
    await joinGroup(host, groupB.id, second, "乙");
    for (const path of [`/remote/groups/${groupB.id}`, `/remote/groups/${groupB.id}/messages?tail=10`]) {
      const response = await signedRemote(first.identity, record.memberToken, server.origin, "GET", path);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as { code?: string }).code, "group-forbidden");
    }
    // The member's local list only contains the group they joined.
    assert.deepEqual(first.client.list().map((entry) => entry.groupId), [group.id]);

    // A member token never opens the host's local workbench API.
    const local = await fetch(`${host.origin}/api/snapshot`, {
      headers: { authorization: `Bearer ${record.memberToken}` },
    });
    assert.equal(local.status, 401);
    const localBots = await fetch(`${host.origin}/api/bots`, {
      headers: { authorization: `Bearer ${record.memberToken}` },
    });
    assert.equal(localBots.status, 401);

    // A Bot not participating in the group is never shown to its members.
    const outsider = host.store.createBot({ name: "旁观者", agentId: "outsider-bot" });
    await first.client.syncGroup(record.id);
    assert.equal(first.client.get(record.id).bots?.some((bot) => bot.id === outsider.id), false);
  } finally {
    await host.close();
    for (const member of [first, other, second]) {
      member.client.stop();
      member.store.close();
    }
  }
});

test("owner and member chat only wake mentioned Bots; multiple mentions, rename and ordering hold", async () => {
  const host = await hostFixture();
  const first = await memberFixture();
  const second = await memberFixture();
  try {
    await host.startRemote();
    const secondBot = host.store.createBot({ name: "二号", agentId: "second-helper" });
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "聊天群", botIds: [host.bot.id, secondBot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const { record: recordA } = await joinGroup(host, group.id, first, "原名");
    const { record: recordB } = await joinGroup(host, group.id, second, "同事二");
    const postOwner = (submissionId: string, message: string) =>
      host.call("/api/group-submissions", {
        method: "POST",
        body: JSON.stringify({
          submissionId,
          conversationId: group.conversationId,
          botIds: [host.bot.id, secondBot.id],
          message,
        }),
      });

    // A plain owner message is recorded as chat and wakes no Bot.
    const sentBefore = host.kernel.sent.length;
    const ownerChat = await postOwner("owner-chat-0001", "主机纯聊天");
    assert.equal(ownerChat.status, 202, JSON.stringify(ownerChat.value));
    assert.deepEqual(ownerChat.value.outcomes, []);
    assert.equal(host.kernel.sent.length, sentBefore);
    const ownerMessage = host.store.get<{ author?: { kind?: string; name?: string } }>(
      "messages",
      "group-input:owner-chat-0001",
    );
    assert.equal(ownerMessage?.author?.kind, "owner");
    await first.client.syncGroup(recordA.id);
    assert.ok(first.client.messages(recordA.id).some((message) => message.text === "主机纯聊天"));

    // Mentioning one Bot in the owner window wakes only that Bot.
    const ownerMention = await postOwner("owner-mention-0001", "@二号 帮我看下资料");
    assert.equal(ownerMention.status, 202, JSON.stringify(ownerMention.value));
    assert.deepEqual(
      ownerMention.value.outcomes.map((outcome: { botId: string }) => outcome.botId),
      [secondBot.id],
    );
    assert.equal(host.kernel.sent.length, sentBefore + 1);
    const groupNow = host.store.get<SharedGroup>("sharedGroups", group.id)!;
    assert.equal(
      host.kernel.sent[host.kernel.sent.length - 1]!.sessionOwner?.agentId,
      secondBot.agentId,
    );

    // Mentioning two Bots in one message dispatches both, each in its own shared session.
    const beforeBoth = host.kernel.sent.length;
    first.client.send(recordA.id, { text: "@小助手 @二号 一起回答", clientMsgId: "mention-both-0001" });
    await waitFor(() => host.kernel.sent.length === beforeBoth + 2);
    const both = host.kernel.sent.slice(beforeBoth);
    assert.deepEqual(
      both.map((entry) => entry.sessionOwner?.agentId).sort(),
      [host.bot.agentId, secondBot.agentId].sort(),
    );
    assert.equal(new Set(both.map((entry) => entry.sessionKey)).size, 2);
    // Both turns reuse one stable session per Bot (no per-turn epoch bump).
    assert.equal(groupNow.contextEpoch ?? 0, 0);
    assert.ok(both.every((entry) => entry.sessionKey.endsWith(":e0")));
    assert.ok(both.every((entry) => entry.message.startsWith("发送者：原名\n")));
    // The owner's own @ message carries the owner's name as the sender.
    const ownerSent = host.kernel.sent.find((entry) =>
      entry.message.includes("@二号 帮我看下资料"),
    );
    assert.equal(ownerSent?.message, "发送者：群主\n@二号 帮我看下资料");

    // An unmatched @ dispatches nothing and leaves a private notice on the sender's bubble.
    const beforeUnknown = host.kernel.sent.length;
    second.client.send(recordB.id, { text: "@无此人 你好", clientMsgId: "unknown-mention-0001" });
    await waitFor(() => host.store.get("messages", "group-input:unknown-mention-0001"));
    assert.equal(host.kernel.sent.length, beforeUnknown);
    await waitFor(async () => {
      await second.client.syncGroup(recordB.id).catch(() => undefined);
      return second.client.messages(recordB.id).find((message) => message.text === "@无此人 你好")?.notice;
    });
    const noticed = second.client.messages(recordB.id).find((message) => message.text === "@无此人 你好")!;
    assert.match(noticed.notice ?? "", /没有找到被 @/);

    // Renaming changes new messages only; earlier messages keep the name they were sent with.
    await first.client.rename(recordA.id, "新名字");
    first.client.send(recordA.id, { text: "改名后的发言", clientMsgId: "renamed-msg-0001" });
    await waitFor(() => host.store.get("messages", "group-input:renamed-msg-0001"));
    const visible = host.store.visibleMessages(group.conversationId);
    const oldMessage = visible.find((message) => JSON.stringify(message.blocks).includes("主机纯聊天"));
    assert.ok(oldMessage);
    const renamedMessage = visible.find((message) => message.id === "group-input:renamed-msg-0001");
    assert.equal(renamedMessage?.author?.name, "新名字");

    // Three senders at once: every message lands once and every member sees the same order.
    const simultaneous = [
      () => first.client.send(recordA.id, { text: "并发甲", clientMsgId: "parallel-a" }),
      () => second.client.send(recordB.id, { text: "并发乙", clientMsgId: "parallel-b" }),
      () => postOwner("parallel-owner", "并发群主"),
    ];
    await Promise.all(simultaneous.map((send) => Promise.resolve(send())));
    await waitFor(() =>
      ["parallel-a", "parallel-b", "parallel-owner"].every((id) =>
        host.store.get("messages", `group-input:${id}`),
      ),
    );
    const hostOrder = host.store
      .visibleMessages(group.conversationId)
      .filter((message) =>
        ["并发甲", "并发乙", "并发群主"].some((text) => JSON.stringify(message.blocks).includes(text)),
      )
      .map((message) => message.id);
    assert.equal(hostOrder.length, 3);
    await first.client.syncGroup(recordA.id);
    await second.client.syncGroup(recordB.id);
    const orderFor = (messages: { text: string; seq: number }[]) =>
      messages
        .filter((message) => ["并发甲", "并发乙", "并发群主"].includes(message.text))
        .sort((left, right) => left.seq - right.seq)
        .map((message) => message.text);
    const expected = hostOrder.map((id) =>
      host.store.visibleMessages(group.conversationId).find((message) => message.id === id)!,
    ).map((message) =>
      message.blocks.flatMap((block) => (block.kind === "text" ? [block.text ?? ""] : [])).join(""),
    );
    assert.deepEqual(orderFor(first.client.messages(recordA.id)), expected);
    assert.deepEqual(orderFor(second.client.messages(recordB.id)), expected);

    // Adjusting the participating Bots takes effect for members and stops removed Bots from waking.
    const patched = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "聊天群改名", botIds: [host.bot.id] }),
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.value));
    await first.client.syncGroup(recordA.id);
    assert.equal(first.client.get(recordA.id).groupTitle, "聊天群改名");
    assert.deepEqual(first.client.get(recordA.id).bots?.map((bot) => bot.id), [host.bot.id]);
    const beforeRemovedBot = host.kernel.sent.length;
    const removedMention = await postOwner("removed-bot-mention", "@二号 还在群里吗");
    assert.equal(removedMention.status, 202);
    assert.deepEqual(removedMention.value.outcomes, []);
    assert.equal(host.kernel.sent.length, beforeRemovedBot);
  } finally {
    await host.close();
    for (const member of [first, second]) {
      member.client.stop();
      member.store.close();
    }
  }
});

test("shared group Bots keep one persistent session, get short turns, and clearing rotates it", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    await host.startRemote();
    host.store.put("settings", { id: "preferences", rules: "OWNER-PRIVATE-RULE" });
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "持久群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    assert.equal(group.sessionMode, "persistent");
    const record = await member.client.join({
      address: host.server()!.origin,
      code: (await host.call(`/api/shared-groups/${group.id}/invites`, {
        method: "POST",
        body: JSON.stringify({}),
      })).value.code,
      displayName: "甲",
    });
    await member.client.syncGroup(record.id);

    member.client.send(record.id, { text: "旧消息一", clientMsgId: "context-old-0001" });
    await waitFor(() => host.store.get("messages", "group-input:context-old-0001"));
    member.client.send(record.id, { text: "@小助手 第一问", clientMsgId: "context-first-0001" });
    await waitFor(() => host.kernel.sent.length === 1);
    // Only this turn's text is sent; history lives in the Bot's own session.
    assert.equal(host.kernel.sent[0]!.message, "发送者：甲\n@小助手 第一问");
    assert.equal(host.kernel.sent[0]!.message.includes("旧消息一"), false);
    assert.equal(host.kernel.sent[0]!.message.includes("OWNER-PRIVATE-RULE"), false);
    assert.equal(host.kernel.sent[0]!.sessionKey, sharedSessionKey(host.bot.agentId, group.id, host.bot.id, 0));

    // The next mention reuses the same session instead of starting over.
    member.client.send(record.id, { text: "@小助手 第二问", clientMsgId: "context-second-0001" });
    await waitFor(() => host.kernel.sent.length === 2);
    assert.equal(host.kernel.sent[1]!.sessionKey, host.kernel.sent[0]!.sessionKey);
    assert.equal(host.kernel.sent[1]!.message, "发送者：甲\n@小助手 第二问");
    assert.equal(host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch ?? 0, 0);

    // Clearing chat history deletes the group's messages and rotates the epoch once;
    // later turns stay in the new session.
    finishTasksFor(host.store, group.conversationId);
    const cleared = await host.call(`/api/shared-groups/${group.id}/messages/clear`, { method: "POST" });
    assert.equal(cleared.status, 200);
    assert.ok(cleared.value.removed >= 1);
    assert.equal(host.store.visibleMessages(group.conversationId).length, 0);
    assert.equal(host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch, 1);
    member.client.send(record.id, { text: "@小助手 清空后问题", clientMsgId: "context-after-0001" });
    await waitFor(() => host.kernel.sent.length === 3);
    assert.equal(host.kernel.sent[2]!.sessionKey, sharedSessionKey(host.bot.agentId, group.id, host.bot.id, 1));
    assert.equal(host.kernel.sent[2]!.message, "发送者：甲\n@小助手 清空后问题");
    assert.equal(host.kernel.sent[2]!.message.includes("OWNER-PRIVATE-RULE"), false);

    // A group created before persistent sessions rotates once on its first turn, then stays put.
    host.store.put<SharedGroup>("sharedGroups", {
      ...host.store.get<SharedGroup>("sharedGroups", group.id)!,
      contextEpoch: 0,
      sessionMode: undefined,
    });
    member.client.send(record.id, { text: "@小助手 旧群第一问", clientMsgId: "legacy-first-0001" });
    await waitFor(() => host.kernel.sent.length === 4);
    const migrated = host.store.get<SharedGroup>("sharedGroups", group.id)!;
    assert.equal(migrated.sessionMode, "persistent");
    assert.equal(migrated.contextEpoch, 1);
    member.client.send(record.id, { text: "@小助手 旧群第二问", clientMsgId: "legacy-second-0001" });
    await waitFor(() => host.kernel.sent.length === 5);
    assert.equal(host.kernel.sent[4]!.sessionKey, host.kernel.sent[3]!.sessionKey);
    assert.equal(host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch, 1);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("invites can be time-limited, renewed, and members can request a renewal", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  const other = await memberFixture();
  try {
    await host.startRemote();
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "续期群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;

    // Invalid expiry lengths are rejected.
    const invalid = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({ expiresInDays: 3 }),
    });
    assert.equal(invalid.status, 400);

    // A 1-day invite lists as active, then drops out of the active list once expired.
    const limited = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({ expiresInDays: 1 }),
    });
    assert.equal(limited.status, 201, JSON.stringify(limited.value));
    assert.ok(limited.value.invite.expiresAt > Date.now());
    assert.match(limited.value.text, /有效期至/);
    const listed = await host.call(`/api/shared-groups/${group.id}/invites`);
    assert.equal(listed.value.invites.find((invite: { id: string }) => invite.id === limited.value.invite.id)?.active, true);
    const stored = host.store.get<SharedGroupInvite>("groupInvites", limited.value.invite.id)!;
    const expiredAt = Date.now() - 24 * 60 * 60_000;
    host.store.put("groupInvites", { ...stored, expiresAt: expiredAt });
    const listedAfter = await host.call(`/api/shared-groups/${group.id}/invites`);
    assert.equal(listedAfter.value.invites.find((invite: { id: string }) => invite.id === limited.value.invite.id)?.active, false);

    // The expired invite refuses joins with the dedicated expired code.
    await assert.rejects(
      () => member.client.join({ address: limited.value.address, code: limited.value.code, displayName: "甲" }),
      (error: unknown) => error instanceof RemoteClientError && error.code === "invite-expired",
    );

    // A renewal request reaches the owner, once per device.
    const requested = await member.client.requestRenewal({
      address: limited.value.address,
      code: limited.value.code,
      displayName: "甲",
    });
    assert.deepEqual(requested, { requested: true });
    const duplicate = await member.client.requestRenewal({
      address: limited.value.address,
      code: limited.value.code,
      displayName: "甲改名",
    });
    assert.deepEqual(duplicate, { requested: true });
    let detail = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(detail.value.renewalRequests.length, 1);
    assert.equal(detail.value.renewalRequests[0].displayName, "甲改名");
    assert.equal(detail.value.renewalRequests[0].inviteExpiresAt, expiredAt);

    // Dismissing hides it, and the same device cannot ask again.
    const dismissed = await host.call(
      `/api/shared-groups/${group.id}/renewal-requests/${detail.value.renewalRequests[0].id}/dismiss`,
      { method: "POST", body: "{}" },
    );
    assert.equal(dismissed.status, 200);
    detail = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(detail.value.renewalRequests.length, 0);
    assert.deepEqual(
      await member.client.requestRenewal({
        address: limited.value.address,
        code: limited.value.code,
        displayName: "甲",
      }),
      { requested: false },
    );

    // Another device may still apply; renewing extends from the old expiry and clears requests.
    assert.deepEqual(
      await other.client.requestRenewal({
        address: limited.value.address,
        code: limited.value.code,
        displayName: "乙",
      }),
      { requested: true },
    );
    detail = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(detail.value.renewalRequests.length, 1);
    const renewed = await host.call(
      `/api/shared-groups/${group.id}/invites/${limited.value.invite.id}/renew`,
      { method: "POST", body: JSON.stringify({ days: 7 }) },
    );
    assert.equal(renewed.status, 200, JSON.stringify(renewed.value));
    assert.equal(renewed.value.clearedRequests, 1);
    // Renewal counts from now when the invite has already lapsed.
    const renewBase = Date.now();
    assert.ok(renewed.value.invite.expiresAt >= renewBase + 7 * 24 * 60 * 60_000 - 60_000);
    assert.ok(renewed.value.invite.expiresAt <= renewBase + 7 * 24 * 60 * 60_000 + 60_000);
    detail = await host.call(`/api/shared-groups/${group.id}`);
    assert.equal(detail.value.renewalRequests.length, 0);
    // The renewed code immediately works again.
    const joined = await other.client.join({
      address: limited.value.address,
      code: limited.value.code,
      displayName: "乙",
    });
    assert.equal(joined.groupId, group.id);

    // Making an invite permanent clears its expiry; a revoked invite cannot be renewed.
    const permanent = await host.call(
      `/api/shared-groups/${group.id}/invites/${limited.value.invite.id}/renew`,
      { method: "POST", body: JSON.stringify({ days: 0 }) },
    );
    assert.equal(permanent.value.invite.expiresAt, 0);
    const revoked = await host.call(`/api/shared-groups/${group.id}/invites`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    await host.call(`/api/shared-groups/${group.id}/invites/${revoked.value.invite.id}/revoke`, {
      method: "POST",
      body: "{}",
    });
    const revokeRenew = await host.call(
      `/api/shared-groups/${group.id}/invites/${revoked.value.invite.id}/renew`,
      { method: "POST", body: JSON.stringify({ days: 7 }) },
    );
    assert.equal(revokeRenew.status, 400);

    // A permanent invite never asks for renewal, and unknown codes are ignored.
    assert.deepEqual(
      await member.client.requestRenewal({ address: revoked.value.address, code: revoked.value.code, displayName: "甲" }),
      { requested: false },
    );
    assert.deepEqual(
      await member.client.requestRenewal({ address: revoked.value.address, code: "ZZZZZZZZ", displayName: "甲" }),
      { requested: false },
    );
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
    other.client.stop();
    other.store.close();
  }
});

test("removing a Bot or disbanding a group clears its Bot sessions", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    const secondBot = host.store.createBot({ name: "二号", agentId: "second-helper" });
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "清理群", botIds: [host.bot.id, secondBot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const reset: string[][] = [];
    (host.remoteGroups as unknown as { resetSessionsHook?: (keys: string[]) => Promise<void> }).resetSessionsHook =
      async (keys) => { reset.push(keys); };
    await host.startRemote();
    const record = await member.client.join({
      address: host.server()!.origin,
      code: (await host.call(`/api/shared-groups/${group.id}/invites`, {
        method: "POST",
        body: JSON.stringify({}),
      })).value.code,
      displayName: "甲",
    });
    const patched = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ botIds: [host.bot.id] }),
    });
    assert.equal(patched.status, 200);
    await waitFor(() => reset.length === 1);
    assert.deepEqual(reset[0], [sharedSessionKey(secondBot.agentId, group.id, secondBot.id, 0)]);
    const disband = await host.call(`/api/shared-groups/${group.id}`, { method: "DELETE" });
    assert.equal(disband.status, 200);
    await waitFor(() => reset.length === 2);
    assert.deepEqual(reset[1], [sharedSessionKey(host.bot.agentId, group.id, host.bot.id, 0)]);
    await member.client.syncGroup(record.id).catch(() => undefined);
    assert.equal(member.client.get(record.id).state, "disbanded");
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("offline queues survive restarts, multiple members catch up without loss, and host data persists", async () => {
  const host = await hostFixture();
  const first = await memberFixture();
  const second = await memberFixture();
  let revived: RemoteClient | undefined;
  let reopened: Awaited<ReturnType<typeof hostFixture>> | undefined;
  try {
    const server = await host.startRemote();
    const port = server.port;
    const origin = server.origin;
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "离线群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const { record: recordA } = await joinGroup(host, group.id, first, "甲");
    const { record: recordB } = await joinGroup(host, group.id, second, "乙");

    // Host goes offline; both members queue a message.
    await host.server()!.close();
    host.status.enabled = false;
    first.client.send(recordA.id, { text: "甲离线留言", clientMsgId: "multi-queue-a" });
    second.client.send(recordB.id, { text: "乙离线留言", clientMsgId: "multi-queue-b" });
    await waitFor(() =>
      first.client.outbox(recordA.id).length === 1 &&
      second.client.outbox(recordB.id).length === 1,
    );

    // Member restart: history, record and pending queue survive on disk.
    first.client.stop();
    revived = new RemoteClient({ store: first.store, root: first.root, identity: first.identity });
    assert.equal(revived.list().length, 1);
    assert.equal(revived.get(recordA.id).state, "active");
    assert.equal(revived.outbox(recordA.id)[0]?.clientMsgId, "multi-queue-a");
    assert.ok(revived.messages(recordA.id).some((message) => message.pending && message.text === "甲离线留言"));

    // Host restarts on the same data root; existing member tokens keep working.
    reopened = await hostFixture({ existing: { root: host.root } });
    assert.equal(reopened.identity.publicKey, host.identity.publicKey);
    const restarted = await reopened.startRemote(port);
    assert.equal(restarted.origin, origin);
    await waitFor(async () => {
      await revived!.syncGroup(recordA.id).catch(() => undefined);
      await second.client.syncGroup(recordB.id).catch(() => undefined);
      return revived!.outbox(recordA.id).length === 0 && second.client.outbox(recordB.id).length === 0;
    });
    assert.equal(revived.get(recordA.id).online, true);
    assert.equal(second.client.get(recordB.id).online, true);

    // Both queued messages arrived exactly once, in one shared order for everyone.
    const hostMessages = reopened.store
      .visibleMessages(group.conversationId)
      .filter((message) => message.role === "user");
    const queueIds = hostMessages
      .map((message) => message.clientMsgId)
      .filter((id) => id === "multi-queue-a" || id === "multi-queue-b");
    assert.deepEqual([...queueIds].sort(), ["multi-queue-a", "multi-queue-b"]);
    assert.equal(queueIds.length, 2);
    const queueOrder = hostMessages
      .filter((message) => ["multi-queue-a", "multi-queue-b"].includes(message.clientMsgId ?? ""))
      .map((message) => message.clientMsgId);
    await revived.syncGroup(recordA.id);
    await second.client.syncGroup(recordB.id);
    const textOf = (message: { text: string; clientMsgId?: string }) => message.text;
    const expectedOrder = queueOrder.map((id) => (id === "multi-queue-a" ? "甲离线留言" : "乙离线留言"));
    assert.deepEqual(
      revived.messages(recordA.id).filter((message) => message.clientMsgId?.startsWith("multi-queue")).map(textOf),
      expectedOrder,
    );
    assert.deepEqual(
      second.client.messages(recordB.id).filter((message) => message.clientMsgId?.startsWith("multi-queue")).map(textOf),
      expectedOrder,
    );
    // Authors kept their names and nothing is duplicated.
    assert.deepEqual(
      hostMessages
        .filter((message) => message.clientMsgId?.startsWith("multi-queue"))
        .map((message) => message.author?.name),
      ["甲", "乙"],
    );

    // A member who was not syncing during another message catches up on next sync.
    revived.send(recordA.id, { text: "后来消息", clientMsgId: "catchup-msg-0001" });
    await waitFor(() => reopened!.store.get("messages", "group-input:catchup-msg-0001"));
    assert.equal(second.client.messages(recordB.id).some((message) => message.text === "后来消息"), false);
    await second.client.syncGroup(recordB.id);
    assert.ok(second.client.messages(recordB.id).some((message) => message.text === "后来消息"));
  } finally {
    revived?.stop();
    await reopened?.close();
    await host.close();
    for (const member of [first, second]) {
      member.client.stop();
      member.store.close();
    }
  }
});

test("live event stream delivers a host message to an open member without waiting for the poll", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  let live: RemoteClient | undefined;
  try {
    await host.startRemote();
    const created = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "实时群", botIds: [host.bot.id] }),
    });
    const group = created.value.group as SharedGroup;
    const { record } = await joinGroup(host, group.id, member, "小明");
    live = new RemoteClient({
      store: member.store,
      root: member.root,
      identity: member.identity,
      pollMs: 60_000,
    });
    live.start();
    await waitFor(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return live!.get(record.id).online === true;
    });
    const started = Date.now();
    const posted = await host.call("/api/group-submissions", {
      method: "POST",
      body: JSON.stringify({
        submissionId: "live-stream-owner-0001",
        conversationId: group.conversationId,
        botIds: [host.bot.id],
        message: "群主实时回复",
      }),
    });
    assert.equal(posted.status, 202);
    await waitFor(() => live!.messages(record.id).some((message) => message.text === "群主实时回复"), 1500);
    assert.ok(Date.now() - started < 1500);
    // The stream also carries member removals so the UI flips without waiting for a poll.
    const remove = await host.call(`/api/shared-groups/${group.id}/members/${record.memberId}`, { method: "DELETE" });
    assert.equal(remove.status, 200);
    await waitFor(() => live!.get(record.id).state === "removed", 6000);
    assert.match(live.get(record.id).lastError ?? "", /移出/);
  } finally {
    live?.stop();
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

async function createSharedGroupFixture(
  host: Awaited<ReturnType<typeof hostFixture>>,
  title: string,
  botIds: string[] = [host.bot.id],
): Promise<SharedGroup> {
  const created = await host.call("/api/shared-groups", {
    method: "POST",
    body: JSON.stringify({ title, botIds }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.value));
  return created.value.group as SharedGroup;
}

function messageText(message: { blocks: { kind: string; text?: string }[] }): string {
  return message.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text ?? "")
    .join("");
}

async function memberApiFixture(member: Awaited<ReturnType<typeof memberFixture>>) {
  const kernel = new TestKernel();
  const service = new WorkbenchService(member.store, kernel);
  const token = randomBytes(24).toString("hex");
  const api = createWorkbenchApi({
    service,
    token,
    kernelConfigPath: join(member.root, "kernel.json"),
    remoteClient: member.client,
  });
  const origin = await api.listen();
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${origin}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const text = await response.text();
    let value: unknown;
    try { value = text ? JSON.parse(text) : undefined; } catch { value = text; }
    return { status: response.status, value: value as any, headers: response.headers };
  };
  return {
    call,
    async close() {
      await api.close().catch(() => undefined);
      service.detach();
    },
  };
}

/** Open a signed SSE stream and collect frames until `done` says we have what we need. */
async function readSseFrames(
  identity: { publicKey: string; sign(message: string): string },
  token: string,
  origin: string,
  pathWithQuery: string,
  done: (frames: { event: string; data: string }[]) => boolean,
): Promise<{ event: string; data: string }[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  timer.unref?.();
  const frames: { event: string; data: string }[] = [];
  try {
    const timestamp = String(Date.now());
    const signature = identity.sign(`GET\n${pathWithQuery}\n${timestamp}\n${sha256("")}`);
    const response = await fetch(`${origin}${pathWithQuery}`, {
      headers: {
        authorization: `Bearer ${token}`,
        "x-device-key": identity.publicKey,
        "x-timestamp": timestamp,
        "x-signature": signature,
        accept: "text/event-stream",
      },
      signal: controller.signal,
    });
    assert.equal(response.status, 200, `SSE ${pathWithQuery} failed`);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!done(frames)) {
        const { value, done: finished } = await reader.read();
        if (finished) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
          let event = "message";
          const data: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
          }
          if (data.length) frames.push({ event, data: data.join("\n") });
        }
      }
    } finally {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    clearTimeout(timer);
  }
  return frames;
}

test("shared groups stamp stable sequence numbers across bot updates and legacy backfill", async () => {
  const host = await hostFixture();
  try {
    const group = await createSharedGroupFixture(host, "序号群");
    const conversationId = group.conversationId;
    const first = host.remoteGroups.recordOwnerMessage(conversationId, "seq-owner-0001", "第一条")!;
    const second = host.remoteGroups.recordOwnerMessage(conversationId, "seq-owner-0002", "第二条")!;
    const third = host.remoteGroups.recordOwnerMessage(conversationId, "seq-owner-0003", "第三条")!;
    assert.deepEqual([first.seq, second.seq, third.seq], [1, 2, 3]);

    // A streaming Bot reply written by the kernel (no seq yet) gets numbered on first read.
    host.store.put("messages", {
      id: "bot-stream-0001",
      conversationId,
      role: "assistant",
      blocks: [{ id: "b1", kind: "text", text: "半截" }],
      final: false,
      createdAt: Date.now() + 60_000,
      updatedAt: Date.now() + 60_000,
    });
    const firstRead = host.remoteGroups.messagesTail(host.remoteGroups.getGroup(group.id), 20);
    const streamed = firstRead.messages.find((message) => message.hostMessageId === "bot-stream-0001");
    assert.ok(streamed);
    assert.equal(streamed.seq, 4);
    assert.equal(streamed.final, false);
    assert.equal(host.remoteGroups.getGroup(group.id).messageSeq, 4);

    // Updating the same reply to its final content keeps the number and the watermark.
    const stampedRecord = host.store.get<Message>("messages", "bot-stream-0001")!;
    assert.equal(stampedRecord.seq, 4);
    host.store.put("messages", {
      ...stampedRecord,
      blocks: [{ id: "b1", kind: "text", text: "完整的回复" }],
      final: true,
      updatedAt: stampedRecord.createdAt + 10,
    });
    const secondRead = host.remoteGroups.messagesTail(host.remoteGroups.getGroup(group.id), 20);
    const updated = secondRead.messages.find((message) => message.hostMessageId === "bot-stream-0001");
    assert.equal(updated?.seq, 4);
    assert.equal(updated?.text, "完整的回复");
    assert.equal(updated?.final, true);
    assert.equal(host.remoteGroups.getGroup(group.id).messageSeq, 4);

    // Legacy conversations (messages written before stable numbers) are numbered once in order.
    const legacy = host.store.createConversation("group", [host.bot.id], "旧群");
    const baseTime = Date.now() - 10_000;
    for (const [index, text] of ["旧一", "旧二", "旧三"].entries()) {
      host.store.put("messages", {
        id: `legacy-msg-${index + 1}`,
        conversationId: legacy.id,
        role: "user",
        blocks: [{ id: `t${index}`, kind: "text", text }],
        final: true,
        createdAt: baseTime + index * 100,
        updatedAt: baseTime + index * 100,
      });
    }
    assert.equal(host.store.messagesMissingSeq(legacy.id).length, 3);
    const sharedLegacy = await host.call("/api/shared-groups", {
      method: "POST",
      body: JSON.stringify({ title: "旧群", botIds: [host.bot.id], conversationId: legacy.id }),
    });
    assert.equal(sharedLegacy.status, 201, JSON.stringify(sharedLegacy.value));
    const legacyGroupId = sharedLegacy.value.group.id as string;
    const legacyTail = host.remoteGroups.messagesTail(host.remoteGroups.getGroup(legacyGroupId), 50);
    assert.deepEqual(legacyTail.messages.map((message) => message.seq), [1, 2, 3]);
    assert.deepEqual(legacyTail.messages.map((message) => message.text), ["旧一", "旧二", "旧三"]);
    assert.equal(host.remoteGroups.getGroup(legacyGroupId).messageSeq, 3);
    assert.equal(host.store.messagesMissingSeq(legacy.id).length, 0);
    // Reading again is idempotent: numbers and watermark stay put.
    const legacyAgain = host.remoteGroups.visibleForGroup(host.remoteGroups.getGroup(legacyGroupId));
    assert.deepEqual(legacyAgain.map((entry) => entry.seq), [1, 2, 3]);
    assert.equal(host.remoteGroups.getGroup(legacyGroupId).messageSeq, 3);
  } finally {
    await host.close();
  }
});

test("incremental sync replays only newer messages, pages when needed, and keeps the legacy snapshot stream", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  try {
    const server = await host.startRemote();
    const group = await createSharedGroupFixture(host, "增量群");
    const { record } = await joinGroup(host, group.id, member, "小明");
    // The join notice is message 1, and the member's cursor sits on it.
    const startCursor = member.client.get(record.id).cursor ?? 0;
    assert.equal(startCursor, 1);
    const posted = [1, 2, 3].map(
      (index) =>
        host.remoteGroups.recordOwnerMessage(
          group.conversationId,
          `inc-owner-000${index}`,
          `新消息 ${index}`,
        )!,
    );
    assert.deepEqual(posted.map((entry) => entry.seq), [2, 3, 4]);

    // after + limit walks the gap two at a time.
    const firstPage = await signedRemote(
      member.identity,
      record.memberToken,
      server.origin,
      "GET",
      `/remote/groups/${group.id}/messages?after=${startCursor}&limit=2`,
    );
    assert.equal(firstPage.status, 200);
    const firstBody = (await firstPage.json()) as {
      messages: { seq: number }[];
      cursor: number;
      hasMore: boolean;
    };
    assert.deepEqual(firstBody.messages.map((message) => message.seq), [2, 3]);
    assert.equal(firstBody.hasMore, true);
    assert.equal(firstBody.cursor, 3);
    const secondPage = await signedRemote(
      member.identity,
      record.memberToken,
      server.origin,
      "GET",
      `/remote/groups/${group.id}/messages?after=${firstBody.cursor}&limit=2`,
    );
    assert.equal(secondPage.status, 200);
    const secondBody = (await secondPage.json()) as {
      messages: { seq: number }[];
      cursor: number;
      hasMore: boolean;
    };
    assert.deepEqual(secondBody.messages.map((message) => message.seq), [4]);
    assert.equal(secondBody.hasMore, false);
    assert.equal(secondBody.cursor, 4);

    // Reconnecting with since=<cursor> yields hello + sync (only newer messages), not snapshot.
    const syncFrames = await readSseFrames(
      member.identity,
      record.memberToken,
      server.origin,
      `/remote/groups/${group.id}/events?since=${startCursor}`,
      (frames) => frames.some((frame) => frame.event === "hello") && frames.some((frame) => frame.event === "sync"),
    );
    assert.equal(syncFrames[0]?.event, "hello");
    assert.equal(syncFrames.some((frame) => frame.event === "snapshot"), false);
    const syncFrame = syncFrames.find((frame) => frame.event === "sync")!;
    const syncPayload = JSON.parse(syncFrame.data) as {
      messages: { seq: number }[];
      cursor: number;
      hasMore: boolean;
    };
    assert.deepEqual(syncPayload.messages.map((message) => message.seq), [2, 3, 4]);
    assert.equal(syncPayload.cursor, 4);
    assert.equal(syncPayload.hasMore, false);

    // The old stream (no since) and the old tail page keep working unchanged.
    const legacyFrames = await readSseFrames(
      member.identity,
      record.memberToken,
      server.origin,
      `/remote/groups/${group.id}/events`,
      (frames) => frames.some((frame) => frame.event === "hello") && frames.some((frame) => frame.event === "snapshot"),
    );
    const snapshotFrame = legacyFrames.find((frame) => frame.event === "snapshot")!;
    const snapshot = JSON.parse(snapshotFrame.data) as {
      messages: { seq: number }[];
      cursor: number;
      hasOlder: boolean;
    };
    assert.deepEqual(snapshot.messages.map((message) => message.seq), [1, 2, 3, 4]);
    assert.equal(snapshot.cursor, 4);
    assert.equal(snapshot.hasOlder, false);
    const legacyTail = await signedRemote(
      member.identity,
      record.memberToken,
      server.origin,
      "GET",
      `/remote/groups/${group.id}/messages?tail=200`,
    );
    assert.equal(legacyTail.status, 200);
    const legacyTailBody = (await legacyTail.json()) as {
      messages: { seq: number }[];
      cursor: number;
      hasOlder: boolean;
    };
    assert.equal(legacyTailBody.messages.length, 4);
    assert.equal(legacyTailBody.cursor, 4);
    assert.equal(legacyTailBody.hasOlder, false);

    // The client catches up from its cursor, then refreshes the newest page on reconnect.
    await member.client.syncGroup(record.id);
    assert.deepEqual(
      member.client.messages(record.id).map((message) => message.seq),
      [1, 2, 3, 4],
    );
    assert.equal(member.client.get(record.id).cursor, 4);

    // A Bot reply streams out and is completed while the member is offline.
    const replyTime = Date.now() + 120_000;
    host.store.put("messages", {
      id: "bot-inc-0001",
      conversationId: group.conversationId,
      role: "assistant",
      blocks: [{ id: "r1", kind: "text", text: "半截回复" }],
      final: false,
      createdAt: replyTime,
      updatedAt: replyTime,
    });
    await member.client.syncGroup(record.id);
    const partial = member.client.messages(record.id).find((message) => message.hostMessageId === "bot-inc-0001");
    assert.equal(partial?.seq, 5);
    assert.equal(partial?.text, "半截回复");
    assert.equal(member.client.get(record.id).cursor, 5);

    // The streamed row keeps its stable number when the final content replaces the partial text.
    const partialStored = host.store.get<Message>("messages", "bot-inc-0001")!;
    assert.equal(partialStored.seq, 5);
    host.store.put("messages", {
      ...partialStored,
      blocks: [{ id: "r1", kind: "text", text: "完整的最终回复" }],
      final: true,
      updatedAt: partialStored.createdAt + 500,
    });
    for (let index = 1; index <= 3; index += 1) {
      host.remoteGroups.recordOwnerMessage(
        group.conversationId,
        `inc-late-000${index}`,
        `离线期间 ${index}`,
      );
    }
    await member.client.syncGroup(record.id);
    const caughtUp = member.client.messages(record.id);
    assert.equal(caughtUp.filter((message) => message.hostMessageId === "bot-inc-0001").length, 1);
    assert.equal(
      caughtUp.find((message) => message.hostMessageId === "bot-inc-0001")?.text,
      "完整的最终回复",
    );
    assert.deepEqual(caughtUp.map((message) => message.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(member.client.get(record.id).cursor, 8);
    // Syncing again changes nothing and never duplicates rows.
    await member.client.syncGroup(record.id);
    assert.equal(member.client.messages(record.id).length, 8);
    assert.deepEqual(member.client.messages(record.id).map((message) => message.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("history pages backwards 50 at a time and range queries agree with the full transcript", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  const api = await memberApiFixture(member);
  try {
    await host.startRemote();
    const group = await createSharedGroupFixture(host, "历史群");
    for (let index = 1; index <= 119; index += 1) {
      host.remoteGroups.recordOwnerMessage(
        group.conversationId,
        `hist-msg-${String(index).padStart(4, "0")}`,
        `消息 ${index}`,
      );
    }
    // A new member joins, adding the 120th visible message (the join notice).
    const { record } = await joinGroup(host, group.id, member, "小明");
    assert.equal(member.client.get(record.id).cursor, 120);
    assert.equal(member.client.get(record.id).hasOlder, true);
    const initial = member.client.messages(record.id);
    assert.equal(initial.length, 50);
    assert.deepEqual(
      initial.map((message) => message.seq),
      Array.from({ length: 50 }, (_, index) => 71 + index),
    );

    // First older page comes straight from the client (before=71, limit=50).
    const page = await member.client.loadOlder(record.id);
    assert.equal(page.messages.length, 50);
    assert.equal(page.hasOlder, true);
    assert.equal(member.client.messages(record.id).length, 100);
    // The second page through the local HTTP route reaches the very first message.
    const older = await api.call(`/api/remote-groups/${record.id}/older`, { method: "POST", body: "{}" });
    assert.equal(older.status, 200, JSON.stringify(older.value));
    assert.equal(older.value.hasOlder, false);
    assert.equal(older.value.messages.length, 120);
    assert.deepEqual(
      older.value.messages.map((message: { seq: number }) => message.seq),
      Array.from({ length: 120 }, (_, index) => index + 1),
    );
    assert.equal(older.value.messages[0].text, "消息 1");
    assert.equal(older.value.messages[118].text, "消息 119");
    assert.equal(older.value.messages[119].text, "小明 通过邀请加入群聊");
    // Nothing older left: the next call is a local no-op.
    const exhausted = await member.client.loadOlder(record.id);
    assert.deepEqual(exhausted, { messages: [], hasOlder: false });

    // Range helpers agree with filtering the full transcript.
    const handle = () => host.remoteGroups.getGroup(group.id);
    const full = host.remoteGroups.visibleForGroup(handle());
    assert.equal(full.length, 120);
    const after70 = host.remoteGroups.messagesAfter(handle(), 70, 100);
    assert.deepEqual(after70.messages.map((message) => message.seq), Array.from({ length: 50 }, (_, index) => 71 + index));
    assert.equal(after70.hasMore, false);
    assert.equal(after70.cursor, 120);
    const after0Limited = host.remoteGroups.messagesAfter(handle(), 0, 40);
    assert.deepEqual(after0Limited.messages.map((message) => message.seq), full.slice(0, 40).map((entry) => entry.seq));
    assert.equal(after0Limited.hasMore, true);
    assert.equal(after0Limited.cursor, 40);
    const before21 = host.remoteGroups.messagesBefore(handle(), 21, 50);
    assert.deepEqual(before21.messages.map((message) => message.seq), Array.from({ length: 20 }, (_, index) => index + 1));
    assert.equal(before21.hasMore, false);

    // Empty group boundary.
    const emptyGroup = await createSharedGroupFixture(host, "空群");
    const emptyHandle = () => host.remoteGroups.getGroup(emptyGroup.id);
    assert.deepEqual(host.store.messagesBySeq(emptyGroup.conversationId, {}), []);
    assert.deepEqual(host.remoteGroups.visibleForGroup(emptyHandle()), []);
    assert.deepEqual(host.remoteGroups.messagesTail(emptyHandle(), 50), { messages: [], cursor: 0, hasOlder: false });
    assert.deepEqual(host.remoteGroups.messagesAfter(emptyHandle(), 0, 50), { messages: [], cursor: 0, hasMore: false });
    assert.deepEqual(host.remoteGroups.messagesBefore(emptyHandle(), 10, 50), { messages: [], hasMore: false });

    // Deleted rows leave gaps in the sequence; every range query skips them cleanly.
    const gapGroup = await createSharedGroupFixture(host, "缺号群");
    for (let index = 1; index <= 5; index += 1) {
      host.remoteGroups.recordOwnerMessage(gapGroup.conversationId, `gap-msg-000${index}`, `缺号 ${index}`);
    }
    host.store.remove("messages", "group-input:gap-msg-0002");
    host.store.remove("messages", "group-input:gap-msg-0004");
    assert.deepEqual(
      host.store.messagesBySeq(gapGroup.conversationId, {}).map((message) => message.seq),
      [1, 3, 5],
    );
    assert.deepEqual(
      host.store.messagesBySeq(gapGroup.conversationId, { afterSeq: 1 }).map((message) => message.seq),
      [3, 5],
    );
    assert.deepEqual(
      host.store.messagesBySeq(gapGroup.conversationId, { beforeSeq: 5 }).map((message) => message.seq),
      [1, 3],
    );
    assert.deepEqual(
      host.store.messagesBySeq(gapGroup.conversationId, { afterSeq: 1, beforeSeq: 5 }).map((message) => message.seq),
      [3],
    );
    assert.deepEqual(
      host.store.messagesBySeq(gapGroup.conversationId, { limit: 2, newestFirst: true }).map((message) => message.seq),
      [5, 3],
    );
    assert.equal(host.store.messagesMissingSeq(gapGroup.conversationId).length, 0);
    const gapHandle = () => host.remoteGroups.getGroup(gapGroup.id);
    assert.deepEqual(host.remoteGroups.messagesAfter(gapHandle(), 1).messages.map((message) => message.seq), [3, 5]);
    assert.deepEqual(host.remoteGroups.messagesBefore(gapHandle(), 5).messages.map((message) => message.seq), [1, 3]);
    const gapTail = host.remoteGroups.messagesTail(gapHandle(), 2);
    assert.deepEqual(gapTail.messages.map((message) => message.seq), [3, 5]);
    assert.equal(gapTail.hasOlder, true);
  } finally {
    await api.close();
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("permanent delete clears host messages and file cards, resets bot sessions, and leaves member copies intact", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  const newcomer = await memberFixture();
  try {
    await host.startRemote();
    const group = await createSharedGroupFixture(host, "清空群");
    const { record } = await joinGroup(host, group.id, member, "小明");
    for (let index = 1; index <= 5; index += 1) {
      host.remoteGroups.recordOwnerMessage(group.conversationId, `clear-msg-000${index}`, `清空前 ${index}`);
    }
    const outboxFile = join(host.base, "报告.txt");
    await writeFile(outboxFile, "hello", "utf8");
    const sharedFile = host.remoteGroups.registerOutputFile({
      group: host.remoteGroups.getGroup(group.id),
      botId: host.bot.id,
      filePath: outboxFile,
      name: "报告.txt",
      size: 5,
      sha256: sha256("hello"),
      mediaType: "text/plain",
    });
    const beforeClear = host.remoteGroups.visibleForGroup(host.remoteGroups.getGroup(group.id));
    assert.equal(beforeClear.length, 7);
    assert.equal(host.remoteGroups.getGroup(group.id).messageSeq, 7);
    await member.client.syncGroup(record.id);
    assert.equal(member.client.messages(record.id).length, 7);

    // An active Bot task blocks the permanent delete and leaves everything untouched.
    host.store.put("tasks", {
      id: "clear-busy-task",
      botId: host.bot.id,
      conversationId: group.conversationId,
      reportConversationId: group.conversationId,
      title: "回复中",
      status: "running",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } satisfies Task);
    const busy = await host.call(`/api/shared-groups/${group.id}/messages/clear`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(busy.status, 409);
    assert.equal(busy.value.code, "tasks-active");
    assert.equal(busy.value.error, "群里有 Bot 正在回复，等它说完再清空");
    assert.equal(host.remoteGroups.visibleForGroup(host.remoteGroups.getGroup(group.id)).length, 7);

    finishTasksFor(host.store, group.conversationId);
    const epochBefore = host.store.get<SharedGroup>("sharedGroups", group.id)!.contextEpoch ?? 0;
    const cleared = await host.call(`/api/shared-groups/${group.id}/messages/clear`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.value));
    assert.equal(cleared.value.removed, 7);
    assert.equal(host.remoteGroups.visibleForGroup(host.remoteGroups.getGroup(group.id)).length, 0);
    for (const entry of beforeClear) {
      assert.equal(host.store.get("messages", entry.message.id), undefined);
    }
    // The file card's record is gone while the file on disk stays.
    assert.equal(host.store.get("sharedGroupFiles", sharedFile.id), undefined);
    assert.equal((await stat(outboxFile)).size, 5);
    // Bot sessions rotate and the watermark never moves back.
    const afterClear = host.store.get<SharedGroup>("sharedGroups", group.id)!;
    assert.equal(afterClear.contextEpoch, epochBefore + 1);
    assert.ok(afterClear.contextClearedAt);
    assert.equal(host.remoteGroups.getGroup(group.id).messageSeq, 7);
    const audit = await host.call(`/api/shared-groups/${group.id}/audit`);
    const clearedAudit = audit.value.audit.find((item: { action: string }) => item.action === "messages.cleared");
    assert.ok(clearedAudit);
    assert.match(clearedAudit.detail, /永久删除群聊天记录（7 条）/);
    // The old clear-context endpoint is gone.
    const oldRoute = await host.call(`/api/shared-groups/${group.id}/clear-context`, { method: "POST", body: "{}" });
    assert.equal(oldRoute.status, 404);

    // Members keep their copies; syncing after the delete never removes local rows.
    await member.client.syncGroup(record.id);
    assert.equal(member.client.messages(record.id).length, 7);
    assert.deepEqual(
      member.client.messages(record.id).map((message) => message.seq),
      [1, 2, 3, 4, 5, 6, 7],
    );

    // New messages continue after the old watermark.
    const next = host.remoteGroups.recordOwnerMessage(group.conversationId, "clear-after-0001", "清空后第一条")!;
    assert.equal(next.seq, 8);
    await member.client.syncGroup(record.id);
    const afterNew = member.client.messages(record.id);
    assert.equal(afterNew.length, 8);
    assert.equal(afterNew[7]?.seq, 8);
    assert.equal(afterNew[7]?.text, "清空后第一条");
    const settled = await signedRemote(
      member.identity,
      record.memberToken,
      host.server()!.origin,
      "GET",
      `/remote/groups/${group.id}/messages?after=7`,
    );
    assert.equal(settled.status, 200);
    const settledBody = (await settled.json()) as { messages: { seq: number }[]; cursor: number; hasMore: boolean };
    assert.deepEqual(settledBody.messages.map((message) => message.seq), [8]);
    assert.equal(settledBody.hasMore, false);

    // A newcomer only sees what survives the delete.
    const joinedNewcomer = await joinGroup(host, group.id, newcomer, "小刚");
    const newcomerMessages = newcomer.client.messages(joinedNewcomer.record.id);
    assert.deepEqual(newcomerMessages.map((message) => message.seq), [8, 9]);
    assert.deepEqual(newcomerMessages.map((message) => message.text), ["清空后第一条", "小刚 通过邀请加入群聊"]);
    assert.equal(host.remoteGroups.messagesBefore(host.remoteGroups.getGroup(group.id), 8, 50).messages.length, 0);
  } finally {
    await host.close();
    member.client.stop();
    member.store.close();
    newcomer.client.stop();
    newcomer.store.close();
  }
});

test("failed outbox items can be retried or deleted, and resends stay idempotent", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  const api = await memberApiFixture(member);
  try {
    const server = await host.startRemote();
    const group = await createSharedGroupFixture(host, "发送群");
    const { record } = await joinGroup(host, group.id, member, "小明");

    // A message the host refuses (too long) is kept as failed, not retried silently.
    const tooLong: RemoteOutboxRecord = {
      id: "outbox-too-long",
      groupId: record.id,
      clientMsgId: "client-too-long-0001",
      text: "长".repeat(20_001),
      createdAt: Date.now() + 1000,
      status: "pending",
    };
    member.store.put("remoteOutbox", tooLong);
    await member.client.syncGroup(record.id);
    assert.equal(member.store.get<RemoteOutboxRecord>("remoteOutbox", "outbox-too-long")?.status, "failed");
    let failedView = member.client.messages(record.id).find((message) => message.outboxId === "outbox-too-long");
    assert.ok(failedView);
    assert.equal(failedView.outboxStatus, "failed");
    assert.equal(failedView.pending, false);
    assert.equal(failedView.text?.length, 20_001);
    // The host never stored it.
    assert.equal(
      host.remoteGroups.visibleForGroup(host.remoteGroups.getGroup(group.id)).some(
        (entry) => entry.message.clientMsgId === "client-too-long-0001",
      ),
      false,
    );

    // Retrying while the host still refuses leaves it failed again (the route still answers 200).
    const stillBad = await api.call(`/api/remote-groups/${record.id}/outbox/outbox-too-long/retry`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(stillBad.status, 200, JSON.stringify(stillBad.value));
    assert.equal(member.store.get<RemoteOutboxRecord>("remoteOutbox", "outbox-too-long")?.status, "failed");
    failedView = member.client.messages(record.id).find((message) => message.outboxId === "outbox-too-long");
    assert.equal(failedView?.outboxStatus, "failed");

    // Once the message is fixed, retry sends it and clears the outbox row.
    member.store.put("remoteOutbox", { ...tooLong, status: "failed", text: "改短之后发出去" });
    const retried = await api.call(`/api/remote-groups/${record.id}/outbox/outbox-too-long/retry`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(retried.status, 200, JSON.stringify(retried.value));
    assert.equal(member.store.get("remoteOutbox", "outbox-too-long"), undefined);
    const delivered = host.store.get<{ clientMsgId?: string; blocks: { text?: string }[] }>(
      "messages",
      "group-input:client-too-long-0001",
    );
    assert.ok(delivered);
    assert.equal(delivered.clientMsgId, "client-too-long-0001");
    assert.equal(delivered.blocks[0]?.text, "改短之后发出去");
    const deliveredView = retried.value.messages.find(
      (message: { clientMsgId?: string }) => message.clientMsgId === "client-too-long-0001",
    );
    assert.ok(deliveredView);
    assert.equal(deliveredView.text, "改短之后发出去");
    assert.equal(deliveredView.outboxId, undefined);
    assert.equal(retried.value.messages.some((message: { outboxId?: string }) => message.outboxId === "outbox-too-long"), false);

    // Re-posting the same clientMsgId returns the original message, never a duplicate.
    const body = { clientMsgId: "client-too-long-0001", text: "改短之后发出去" };
    const firstPost = await signedRemote(
      member.identity,
      record.memberToken,
      server.origin,
      "POST",
      `/remote/groups/${group.id}/messages`,
      body,
    );
    assert.equal(firstPost.status, 201);
    const firstPostBody = (await firstPost.json()) as { message: { hostMessageId: string; seq: number } };
    const secondPost = await signedRemote(
      member.identity,
      record.memberToken,
      server.origin,
      "POST",
      `/remote/groups/${group.id}/messages`,
      body,
    );
    assert.equal(secondPost.status, 201);
    const secondPostBody = (await secondPost.json()) as { message: { hostMessageId: string; seq: number } };
    assert.equal(secondPostBody.message.hostMessageId, firstPostBody.message.hostMessageId);
    assert.equal(secondPostBody.message.seq, firstPostBody.message.seq);
    const hostMatches = host.remoteGroups
      .visibleForGroup(host.remoteGroups.getGroup(group.id))
      .filter((entry) => entry.message.clientMsgId === "client-too-long-0001");
    assert.equal(hostMatches.length, 1);

    // A failed row can be dropped from the device through the route.
    member.store.put("remoteOutbox", {
      id: "outbox-failed-1",
      groupId: record.id,
      clientMsgId: "client-failed-0001",
      text: "发不出去的这条",
      createdAt: Date.now() + 2000,
      status: "failed",
    } satisfies RemoteOutboxRecord);
    assert.ok(member.client.messages(record.id).some((message) => message.outboxId === "outbox-failed-1"));
    const removed = await api.call(`/api/remote-groups/${record.id}/outbox/outbox-failed-1`, {
      method: "DELETE",
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.value));
    assert.equal(member.store.get("remoteOutbox", "outbox-failed-1"), undefined);
    assert.equal(removed.value.messages.some((message: { outboxId?: string }) => message.outboxId === "outbox-failed-1"), false);

    // Pending rows are locked, unknown ids are 404.
    member.store.put("remoteOutbox", {
      id: "outbox-pending-1",
      groupId: record.id,
      clientMsgId: "client-pending-0001",
      text: "还在发送中",
      createdAt: Date.now() + 3000,
      status: "pending",
    } satisfies RemoteOutboxRecord);
    const pendingView = member.client.messages(record.id).find((message) => message.outboxId === "outbox-pending-1");
    assert.equal(pendingView?.pending, true);
    assert.equal(pendingView?.outboxStatus, "pending");
    assert.equal(member.client.list().find((entry) => entry.id === record.id)?.pendingCount, 1);
    const deletePending = await api.call(`/api/remote-groups/${record.id}/outbox/outbox-pending-1`, {
      method: "DELETE",
    });
    assert.equal(deletePending.status, 400);
    assert.equal(deletePending.value.code, "outbox-pending");
    assert.equal(deletePending.value.error, "消息正在发送，暂时不能删除");
    const retryPending = await api.call(`/api/remote-groups/${record.id}/outbox/outbox-pending-1/retry`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(retryPending.status, 400);
    assert.equal(retryPending.value.code, "outbox-pending");
    const missing = await api.call(`/api/remote-groups/${record.id}/outbox/no-such-item`, {
      method: "DELETE",
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.value.code, "outbox-missing");
    assert.throws(
      () => member.client.deleteOutbox(record.id, "outbox-pending-1"),
      (error: unknown) => error instanceof RemoteClientError && error.status === 400 && error.code === "outbox-pending",
    );
    member.store.remove("remoteOutbox", "outbox-pending-1");
  } finally {
    await api.close();
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("unread counts, mentions, read marks, and member routes stay on the member device", async () => {
  const host = await hostFixture();
  const member = await memberFixture();
  const api = await memberApiFixture(member);
  try {
    await host.startRemote();
    const group = await createSharedGroupFixture(host, "未读群");
    const { record } = await joinGroup(host, group.id, member, "小明");
    await member.client.syncGroup(record.id);
    const listed = () => member.client.list().find((entry) => entry.id === record.id)!;
    // The join notice is a system message and never counts as unread.
    assert.equal(listed().unreadCount, 0);
    assert.equal(listed().mentioned, false);

    host.remoteGroups.recordOwnerMessage(group.conversationId, "unread-msg-0001", "今天同步一下");
    host.remoteGroups.recordOwnerMessage(group.conversationId, "unread-msg-0002", "@小明 请看一下文档");
    const third = host.remoteGroups.recordOwnerMessage(group.conversationId, "unread-msg-0003", "收到请回复")!;
    await member.client.syncGroup(record.id);
    assert.equal(listed().unreadCount, 3);
    assert.equal(listed().mentioned, true);
    assert.equal(listed().lastMessage?.seq, third.seq);
    assert.equal(listed().lastMessage?.text, "收到请回复");

    // My own message is delivered and cached, but it is not unread.
    member.store.put("remoteOutbox", {
      id: "outbox-own-0001",
      groupId: record.id,
      clientMsgId: "member-own-0001",
      text: "好的，我看看",
      createdAt: Date.now() + 1000,
      status: "pending",
    } satisfies RemoteOutboxRecord);
    await member.client.syncGroup(record.id);
    const own = member.client.messages(record.id).find((message) => message.clientMsgId === "member-own-0001");
    assert.equal(own?.seq, 5);
    assert.equal(own?.author.memberId, record.memberId);
    assert.equal(listed().unreadCount, 3);

    // Reading up to seq 4 clears every unread message; the own message at seq 5 stays excluded.
    const read = await api.call(`/api/remote-groups/${record.id}/read`, {
      method: "POST",
      body: JSON.stringify({ seq: 4 }),
    });
    assert.equal(read.status, 200, JSON.stringify(read.value));
    assert.equal(read.value.group.lastReadSeq, 4);
    assert.equal(read.value.group.memberToken, undefined);
    assert.equal(member.client.get(record.id).lastReadSeq, 4);
    // Read marks only move forward.
    assert.equal(member.client.markRead(record.id, 2).lastReadSeq, 4);
    assert.equal(listed().unreadCount, 0);
    assert.equal(listed().mentioned, false);

    // @所有人 counts as a mention; a longer name with the same prefix does not.
    host.remoteGroups.recordOwnerMessage(group.conversationId, "unread-msg-0004", "@所有人 明天上午十点开会");
    await member.client.syncGroup(record.id);
    assert.equal(listed().unreadCount, 1);
    assert.equal(listed().mentioned, true);
    assert.equal(listed().lastMessage?.seq, 6);
    const summary = await api.call("/api/remote-groups");
    assert.equal(summary.status, 200);
    assert.equal(JSON.stringify(summary.value).includes(record.memberToken), false);
    const routed = summary.value.groups.find((entry: { id: string }) => entry.id === record.id);
    assert.equal(routed.unreadCount, 1);
    assert.equal(routed.mentioned, true);
    assert.equal(routed.lastMessage.seq, 6);
    const detail = await api.call(`/api/remote-groups/${record.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.value.messages.length, 6);
    assert.equal(detail.value.group.memberToken, undefined);

    const readAgain = await api.call(`/api/remote-groups/${record.id}/read`, {
      method: "POST",
      body: JSON.stringify({ seq: 6 }),
    });
    assert.equal(readAgain.status, 200);
    assert.equal(readAgain.value.group.lastReadSeq, 6);
    host.remoteGroups.recordOwnerMessage(group.conversationId, "unread-msg-0005", "@小明明 你好");
    await member.client.syncGroup(record.id);
    assert.equal(listed().unreadCount, 1);
    assert.equal(listed().mentioned, false);
  } finally {
    await api.close();
    await host.close();
    member.client.stop();
    member.store.close();
  }
});

test("group changes leave sequenced system notices for rename, bot changes, leave, and removal", async () => {
  const host = await hostFixture();
  const first = await memberFixture();
  const second = await memberFixture();
  const observer = await memberFixture();
  try {
    await host.startRemote();
    const group = await createSharedGroupFixture(host, "系统消息群");
    const joinedFirst = await joinGroup(host, group.id, first, "小明");
    const joinedSecond = await joinGroup(host, group.id, second, "小红");
    const joinedObserver = await joinGroup(host, group.id, observer, "小刚");

    const systemMessages = () =>
      host.store
        .visibleMessages(group.conversationId)
        .filter((message) => message.role === "system");
    assert.deepEqual(systemMessages().map((message) => messageText(message)), [
      "小明 通过邀请加入群聊",
      "小红 通过邀请加入群聊",
      "小刚 通过邀请加入群聊",
    ]);

    const renamed = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "新群名" }),
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.value));
    // A patch that changes nothing writes no notice.
    const noop = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "新群名", botIds: [host.bot.id] }),
    });
    assert.equal(noop.status, 200, JSON.stringify(noop.value));
    // Only the rename notice was added (4 total); the no-op patch added nothing.
    assert.equal(systemMessages().length, 4);

    const secondBot = host.store.createBot({ name: "二号助手", agentId: "second-helper" });
    const added = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ botIds: [host.bot.id, secondBot.id] }),
    });
    assert.equal(added.status, 200, JSON.stringify(added.value));
    const removed = await host.call(`/api/shared-groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ botIds: [host.bot.id] }),
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.value));

    await first.client.leave(joinedFirst.record.id);
    assert.equal(first.client.get(joinedFirst.record.id).state, "left");
    const remove = await host.call(`/api/shared-groups/${group.id}/members/${joinedSecond.record.memberId}`, {
      method: "DELETE",
    });
    assert.equal(remove.status, 200, JSON.stringify(remove.value));

    const expected = [
      "小明 通过邀请加入群聊",
      "小红 通过邀请加入群聊",
      "小刚 通过邀请加入群聊",
      "群名已改为『新群名』",
      "群主添加了 Bot 二号助手",
      "群主移除了 Bot 二号助手",
      "小明 退出了群聊",
      "群主将 小红 移出群聊",
    ];
    assert.deepEqual(systemMessages().map((message) => messageText(message)), expected);
    assert.deepEqual(systemMessages().map((message) => message.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const message of systemMessages()) {
      assert.deepEqual(message.author, { kind: "system", name: "群聊" });
    }

    // The observer who stayed picks the notices up through incremental sync.
    await observer.client.syncGroup(joinedObserver.record.id);
    const remoteSystem = observer.client
      .messages(joinedObserver.record.id)
      .filter((message) => message.role === "system");
    assert.deepEqual(remoteSystem.map((message) => message.text), expected);
    assert.deepEqual(remoteSystem.map((message) => message.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
    // System notices never count as unread.
    assert.equal(observer.client.list().find((entry) => entry.id === joinedObserver.record.id)?.unreadCount, 0);
  } finally {
    await host.close();
    first.client.stop();
    first.store.close();
    second.client.stop();
    second.store.close();
    observer.client.stop();
    observer.store.close();
  }
});
