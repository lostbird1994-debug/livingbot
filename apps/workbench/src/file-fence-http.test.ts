import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { sharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import { createWorkbenchApi } from "./http.ts";
import { setSandboxExecAvailableForTests } from "./sandbox-profile.ts";
import { WarehouseRuntime } from "./warehouse-runtime.ts";

class TestKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission) {
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
}

async function fixture(overrides: Record<string, unknown> = {}) {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example Bot", agentId: "examplebot" });
  const other = store.createBot({ name: "Other Bot", agentId: "otherbot" });
  const conversation = store.privateConversation(bot.id);
  const kernel = new TestKernel();
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lb-fence-data-"));
  const workspacesRoot = join(workspaceRoot, "workspaces");
  await mkdir(workspacesRoot, { recursive: true });
  const workspaceDir = await mkdtemp(join(tmpdir(), "lb-fence-out-"));
  const workspaces = new Workspaces(workspacesRoot);
  const warehouse = new WarehouseService(store);
  const runtime = new WarehouseRuntime();
  const service = new WorkbenchService(
    store,
    kernel as never,
    undefined,
    undefined,
    undefined,
    undefined,
  );
  const token = randomBytes(32).toString("hex");
  const nativeToken = randomBytes(32).toString("hex");
  const api = createWorkbenchApi({
    service,
    token,
    nativeToolToken: nativeToken,
    kernelConfigPath: join(workspaceRoot, "kernel-config.json"),
    botWorkspaces: workspaces,
    warehouse: { service: warehouse, runtime },
    ...overrides,
  });
  const url = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const nativeHeaders = {
    authorization: `Bearer ${nativeToken}`,
    "content-type": "application/json",
  };
  const cleanup = async () => {
    await api.close();
    service.detach();
    store.close();
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  };
  return {
    store,
    service,
    bot,
    other,
    conversation,
    warehouse,
    workspaceRoot,
    workspaceDir,
    url,
    headers,
    nativeHeaders,
    cleanup,
  };
}

test("signal: from approval intent to warehouse grant keeps one path per decision", async () => {
  const f = await fixture();
  try {
    const sharedDir = join(f.workspaceDir, "approved");
    await mkdir(sharedDir, { recursive: true });
    const singleFile = join(f.workspaceDir, "one.txt");
    await writeFile(singleFile, "one");
    await writeFile(join(f.workspaceDir, "sibling.txt"), "two");

    // The plugin asks for the fence policy with its native token.
    const policy = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.bot.agentId,
          sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        }),
      })
    ).json();
    assert.equal(policy.enabled, true);
    assert.equal(
      policy.workspace,
      await realpath(join(f.workspaceRoot, "workspaces", f.bot.agentId)),
    );
    assert.deepEqual(policy.allowedPaths, []);

    // An approval intent survives repeated reads until replaced.
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const intent = await fetch(`${f.url}/api/kernel/file-fence-intent`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({
        sessionKey,
        agentId: f.bot.agentId,
        toolName: "read",
        targets: [{ path: sharedDir, kind: "dir", raw: sharedDir, access: "read" }],
      }),
    });
    assert.equal(intent.status, 200);
    for (let i = 0; i < 2; i++) {
      const pending = await (
        await fetch(`${f.url}/api/file-fence/pending`, {
          method: "POST",
          headers: f.headers,
          body: JSON.stringify({ sessionKey }),
        })
      ).json();
      assert.equal(pending.intent.toolName, "read");
      assert.equal(pending.intent.agentId, f.bot.agentId);
      assert.deepEqual(pending.intent.targets, [
        { path: sharedDir, kind: "dir", raw: sharedDir, access: "read" },
      ]);
    }

    // No intent for another session.
    const none = await (
      await fetch(`${f.url}/api/file-fence/pending`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ sessionKey: "session:elsewhere" }),
      })
    ).json();
    assert.equal(none.intent, null);

    // The second prompt adds the folder and the Bot can then see it in the warehouse.
    const added = await (
      await fetch(`${f.url}/api/file-fence/warehouse`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ agentId: f.bot.agentId, path: sharedDir }),
      })
    ).json();
    assert.equal(added.created, true);
    assert.equal(added.source.kind, "local_dir");
    assert.deepEqual(added.source.botIds, [f.bot.id]);

    // A single file is granted exactly, without its parent folder.
    const single = await (
      await fetch(`${f.url}/api/file-fence/warehouse`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ agentId: f.bot.agentId, path: singleFile }),
      })
    ).json();
    assert.equal(single.created, true);
    assert.equal(single.source.kind, "files");
    assert.deepEqual(single.source.paths, [await realpath(singleFile)]);

    // The fence policy now exposes both grants to this Bot only.
    const next = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.bot.agentId,
          sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        }),
      })
    ).json();
    const realShared = await realpath(sharedDir);
    const realSingle = await realpath(singleFile);
    assert.ok(
      next.allowedPaths.some(
        (entry: { path: string; kind: string }) =>
          entry.path === realShared && entry.kind === "dir",
      ),
    );
    assert.ok(
      next.allowedPaths.some(
        (entry: { path: string; kind: string }) =>
          entry.path === realSingle && entry.kind === "file",
      ),
    );
    assert.ok(
      !next.allowedPaths.some((entry: { path: string }) => entry.path.endsWith("sibling.txt")),
    );

    const otherPolicy = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.other.agentId,
          sessionKey: f.store.engineSessionKey(
            f.store.privateConversation(f.other.id).id,
            f.other.id,
          ),
        }),
      })
    ).json();
    assert.deepEqual(otherPolicy.allowedPaths, []);
  } finally {
    await f.cleanup();
  }
});

test("signal: fence settings default on and persist patches", async () => {
  const f = await fixture();
  try {
    const initial = await (
      await fetch(`${f.url}/api/file-fence/settings`, { headers: f.headers })
    ).json();
    assert.deepEqual(initial, {
      enabled: true,
      autoAddToWarehouse: false,
      askedAutoScan: false,
      botOverrides: {},
      groupOverrides: {},
    });

    const saved = await (
      await fetch(`${f.url}/api/file-fence/settings`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ enabled: false }),
      })
    ).json();
    assert.deepEqual(saved, {
      enabled: false,
      autoAddToWarehouse: false,
      askedAutoScan: false,
      botOverrides: {},
      groupOverrides: {},
    });

    const withExtras = await (
      await fetch(`${f.url}/api/file-fence/settings`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ autoAddToWarehouse: true, askedAutoScan: true }),
      })
    ).json();
    assert.deepEqual(withExtras, {
      enabled: false,
      autoAddToWarehouse: true,
      askedAutoScan: true,
      botOverrides: {},
      groupOverrides: {},
    });

    // A disabled fence reports no granted paths even when the warehouse has some.
    await f.warehouse.saveWarehouseSettings({ autoScanOnAdd: false });
    await f.warehouse.addSource({
      kind: "local_dir",
      locator: f.workspaceDir,
      botIds: [f.bot.id],
    });
    const policy = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.bot.agentId,
          sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        }),
      })
    ).json();
    assert.equal(policy.enabled, false);
    assert.deepEqual(policy.allowedPaths, []);

    // Human endpoints reject a missing or foreign token.
    assert.equal((await fetch(`${f.url}/api/file-fence/settings`)).status, 401);
    assert.equal(
      (
        await fetch(`${f.url}/api/file-fence/settings`, {
          headers: { authorization: `Bearer ${f.nativeHeaders.authorization.slice(7)}x` },
        })
      ).status,
      401,
    );
  } finally {
    await f.cleanup();
  }
});

test("signal: per-bot fence overrides follow or replace the global switch", async () => {
  const f = await fixture();
  try {
    const policyOf = async (bot: { agentId: string; id: string }) =>
      (
        await fetch(`${f.url}/api/kernel/file-fence-policy`, {
          method: "POST",
          headers: f.nativeHeaders,
          body: JSON.stringify({
            agentId: bot.agentId,
            sessionKey: f.store.engineSessionKey(f.store.privateConversation(bot.id).id, bot.id),
          }),
        })
      ).json();

    const setBot = (botId: string, enabled: boolean | null) =>
      fetch(`${f.url}/api/file-fence/bots`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ botId, enabled }),
      });

    // Global off; this Bot turns its own fence on.
    await fetch(`${f.url}/api/file-fence/settings`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ enabled: false }),
    });
    const turnedOn = await (await setBot(f.bot.id, true)).json();
    assert.deepEqual(turnedOn.botOverrides, { [f.bot.id]: true });
    assert.equal(turnedOn.enabled, false);
    assert.equal((await policyOf(f.bot)).enabled, true);
    assert.equal((await policyOf(f.other)).enabled, false);

    // Global on; this Bot turns its own fence off.
    await fetch(`${f.url}/api/file-fence/settings`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ enabled: true }),
    });
    await setBot(f.bot.id, false);
    assert.equal((await policyOf(f.bot)).enabled, false);
    assert.equal((await policyOf(f.other)).enabled, true);

    // null removes the override and the Bot follows the global switch again.
    const inherited = await (await setBot(f.bot.id, null)).json();
    assert.deepEqual(inherited.botOverrides, {});
    assert.equal((await policyOf(f.bot)).enabled, true);

    // Unknown Bots and malformed payloads are refused.
    assert.equal((await setBot("missing", true)).status, 404);
    const bad = await fetch(`${f.url}/api/file-fence/bots`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ botId: f.bot.id, enabled: "yes" }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await f.cleanup();
  }
});

test("signal: shared-group sessions and unknown bots are refused by the fence policy", async () => {
  const f = await fixture();
  try {
    const group = f.store.createConversation("group", [f.bot.id, f.other.id], "共享群");
    const sharedKey = sharedSessionKey(f.bot.agentId, group.id, f.bot.id, 1);
    const shared = await fetch(`${f.url}/api/kernel/file-fence-policy`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({ agentId: f.bot.agentId, sessionKey: sharedKey }),
    });
    assert.equal(shared.status, 400);
    assert.match(((await shared.json()) as { error: string }).error, /共享群/);

    const unknown = await fetch(`${f.url}/api/kernel/file-fence-policy`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({ agentId: "nobody", sessionKey: "session:unknown" }),
    });
    assert.equal(unknown.status, 403);

    const badIntent = await fetch(`${f.url}/api/kernel/file-fence-intent`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({ sessionKey: "" }),
    });
    assert.equal(badIntent.status, 400);

    const missingBot = await fetch(`${f.url}/api/file-fence/warehouse`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ agentId: "nobody", path: f.workspaceDir }),
    });
    assert.equal(missingBot.status, 404);

    const missingPath = await fetch(`${f.url}/api/file-fence/warehouse`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ agentId: f.bot.agentId, path: join(f.workspaceDir, "nope") }),
    });
    assert.equal(missingPath.status, 400);
    assert.equal(((await missingPath.json()) as { error: string }).error, "找不到这个路径");
  } finally {
    await f.cleanup();
  }
});

test("signal: group fence overrides sit between a Bot's own switch and the global switch", async () => {
  const f = await fixture();
  try {
    const group = f.store.createSpace("角色扮演");
    f.store.updateBot(f.bot.id, { spaceId: group.id });
    const policyOf = async (bot: { agentId: string; id: string }) =>
      (
        await fetch(`${f.url}/api/kernel/file-fence-policy`, {
          method: "POST",
          headers: f.nativeHeaders,
          body: JSON.stringify({
            agentId: bot.agentId,
            sessionKey: f.store.engineSessionKey(f.store.privateConversation(bot.id).id, bot.id),
          }),
        })
      ).json();
    const setBot = (botId: string, enabled: boolean | null) =>
      fetch(`${f.url}/api/file-fence/bots`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ botId, enabled }),
      });
    const setGroup = (spaceId: string, enabled: boolean | null) =>
      fetch(`${f.url}/api/file-fence/groups`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({ spaceId, enabled }),
      });

    // Global off; the group turns its fence on.
    await fetch(`${f.url}/api/file-fence/settings`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ enabled: false }),
    });
    const turnedOn = await (await setGroup(group.id, true)).json();
    assert.deepEqual(turnedOn.groupOverrides, { [group.id]: true });
    assert.equal(turnedOn.enabled, false);
    assert.equal((await policyOf(f.bot)).enabled, true);
    assert.equal((await policyOf(f.other)).enabled, false);

    // A Bot's own switch outranks its group.
    await setBot(f.bot.id, false);
    assert.equal((await policyOf(f.bot)).enabled, false);
    await setBot(f.bot.id, null);
    assert.equal((await policyOf(f.bot)).enabled, true);

    // Clearing the group override returns to the global switch.
    const cleared = await (await setGroup(group.id, null)).json();
    assert.deepEqual(cleared.groupOverrides, {});
    assert.equal((await policyOf(f.bot)).enabled, false);

    assert.equal((await setGroup("missing", true)).status, 404);
    const bad = await fetch(`${f.url}/api/file-fence/groups`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ spaceId: group.id, enabled: "yes" }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await f.cleanup();
  }
});

test("signal: built-in skill dirs from the kernel config are read-only policy roots", async () => {
  const f = await fixture();
  try {
    const skillDir = join(f.workspaceDir, "skills");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(f.workspaceRoot, "kernel-config.json"),
      JSON.stringify({ skills: { load: { extraDirs: [skillDir] } } }),
    );
    const policy = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.bot.agentId,
          sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        }),
      })
    ).json();
    assert.deepEqual(policy.readOnlyPaths, [{ path: await realpath(skillDir), kind: "dir" }]);
  } finally {
    await f.cleanup();
  }
});

test("signal: inbound attachments are readable for the owner and hidden from external guests", async () => {
  setSandboxExecAvailableForTests(true);
  const f = await fixture();
  try {
    const inbound = join(f.workspaceRoot, "kernel-state", "media", "inbound");
    await mkdir(inbound, { recursive: true });
    await writeFile(join(inbound, "report.xlsx"), "data");
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const policyOf = async (extra: Record<string, unknown>) =>
      (
        await fetch(`${f.url}/api/kernel/file-fence-policy`, {
          method: "POST",
          headers: f.nativeHeaders,
          body: JSON.stringify({ agentId: f.bot.agentId, sessionKey, ...extra }),
        })
      ).json();

    const owner = await policyOf({ trigger: "user" });
    assert.equal(owner.tier, "owner");
    assert.deepEqual(owner.readOnlyPaths, [{ path: await realpath(inbound), kind: "dir" }]);
    assert.ok(owner.sandbox.readableRoots.includes(await realpath(inbound)));
    // Owner shell commands run directly: no Seatbelt profile is generated.
    assert.equal(owner.sandbox.profilePath, null);

    const cron = await policyOf({ trigger: "cron" });
    assert.deepEqual(cron.readOnlyPaths, [{ path: await realpath(inbound), kind: "dir" }]);
    assert.equal(cron.sandbox.profilePath, null);

    const guest = await policyOf({
      sessionKey: "agent:helper:feishu:group:group1",
      requester: { channel: "feishu", senderId: "ou_guest", senderIsOwner: false },
    });
    assert.equal(guest.tier, "external");
    assert.deepEqual(guest.readOnlyPaths, []);
    assert.ok(!guest.sandbox.readableRoots.includes(await realpath(inbound)));
  } finally {
    setSandboxExecAvailableForTests(undefined);
    await f.cleanup();
  }
});

test("signal: channel guests get the external tier with scratch-only writes and no network", async () => {
  setSandboxExecAvailableForTests(true);
  const f = await fixture();
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const policyOf = async (extra: Record<string, unknown>) =>
      (
        await fetch(`${f.url}/api/kernel/file-fence-policy`, {
          method: "POST",
          headers: f.nativeHeaders,
          body: JSON.stringify({ agentId: f.bot.agentId, sessionKey, ...extra }),
        })
      ).json();

    // A stranger writing through a chat channel: external tier, labelled source.
    const guest = await policyOf({
      sessionKey: "agent:helper:feishu:group:group1",
      requester: { channel: "feishu", senderId: "ou_guest", senderIsOwner: false },
      trigger: "user",
    });
    assert.equal(guest.tier, "external");
    assert.equal(guest.sourceLabel, "飞书用户 ou_guest");
    assert.equal(guest.sandbox.tier, "external");
    assert.equal(guest.sandbox.network, false);
    assert.equal(typeof guest.scratch, "string");
    assert.match(guest.scratch, /file-fence-scratch/);
    const scratchStat = await stat(guest.scratch);
    assert.equal(scratchStat.isDirectory(), true);
    assert.equal(scratchStat.mode & 0o777, 0o700);

    // The generated Seatbelt profile denies memory reads and has no network rules.
    assert.equal(typeof guest.sandbox.profilePath, "string");
    const profile = await readFile(guest.sandbox.profilePath, "utf8");
    assert.match(profile, /\(deny default\)/);
    assert.ok(
      profile.includes(`(deny file-read* (literal "${join(guest.workspace, "MEMORY.md")}"))`),
    );
    assert.ok(profile.includes(`(deny file-read* (subpath "${join(guest.workspace, "memory")}"))`));
    assert.ok(profile.includes(`(subpath "${guest.scratch}")`));
    assert.ok(!profile.includes("(allow network-outbound)"));
    assert.ok(!profile.includes("TrustEvaluationAgent"));
    const profileStat = await stat(guest.sandbox.profilePath);
    assert.equal(profileStat.mode & 0o777, 0o600);

    // Without the owner flag the channel sender is never treated as the owner.
    const missingFlag = await policyOf({
      sessionKey: "agent:helper:feishu:group:group1",
      requester: { channel: "feishu", senderId: "ou_guest" },
    });
    assert.equal(missingFlag.tier, "external");
    assert.equal(missingFlag.sourceLabel, "飞书用户 ou_guest");

    // The owner writing from the same channel keeps the owner tier and runs without a sandbox.
    const owner = await policyOf({
      sessionKey: "agent:helper:feishu:group:group1",
      requester: { channel: "feishu", senderId: "ou_me", senderIsOwner: true },
    });
    assert.equal(owner.tier, "owner");
    assert.equal(owner.sourceLabel, "");
    assert.equal(owner.scratch, null);
    assert.equal(owner.sandbox.network, true);
    assert.equal(owner.sandbox.profilePath, null);

    // Desktop turns stay owner; automatic triggers become automation (no approval surface).
    const desktop = await policyOf({ trigger: "user" });
    assert.equal(desktop.tier, "owner");
    const cron = await policyOf({ trigger: "cron" });
    assert.equal(cron.tier, "automation");
    assert.equal(cron.scratch, null);
    assert.equal(cron.sandbox.network, true);
    // Automatic runs execute shell commands directly: no Seatbelt profile, no approval.
    assert.equal(cron.sandbox.profilePath, null);
  } finally {
    setSandboxExecAvailableForTests(undefined);
    await f.cleanup();
  }
});

test("signal: a channel account confirmed as the owner on this computer gets the owner tier", async () => {
  setSandboxExecAvailableForTests(true);
  let boundAt = 0;
  const f = await fixture({
    channelOwners: {
      isConfirmedOwner: async (channel: string, senderId: string) =>
        channel === "feishu" && senderId === "ou_me",
      createBindCode: () => ({ code: "482913", expiresAt: Date.now() + 600_000 }),
      bindWithCode: async (channel: string, senderId: string, code: string) => {
        const ok = channel === "feishu" && senderId === "ou_me" && code === "482913";
        if (ok) boundAt = Date.now();
        return { ok, ...(ok ? {} : { error: "绑定码不正确，请检查后重试。" }) };
      },
      ownerInfo: async (channel: string) =>
        channel === "feishu" && boundAt > 0
          ? ({ confirmed: true, how: "code", decidedAt: boundAt } as never)
          : undefined,
    },
  });
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const policyOf = async (requester: Record<string, unknown>) =>
      (
        await fetch(`${f.url}/api/kernel/file-fence-policy`, {
          method: "POST",
          headers: f.nativeHeaders,
          body: JSON.stringify({
            agentId: f.bot.agentId,
            sessionKey: "agent:helper:feishu:group:group1",
            requester,
            trigger: "user",
          }),
        })
      ).json();

    // The kernel has not refreshed commands.ownerAllowFrom yet, so senderIsOwner is still
    // false; the local confirmation made on this computer keeps the owner tier.
    const confirmed = await policyOf({
      channel: "feishu",
      senderId: "ou_me",
      senderIsOwner: false,
    });
    assert.equal(confirmed.tier, "owner");
    assert.equal(confirmed.sourceLabel, "");
    assert.equal(confirmed.scratch, null);
    assert.equal(confirmed.sandbox.network, true);

    // Any other sender stays external.
    const guest = await policyOf({ channel: "feishu", senderId: "ou_other", senderIsOwner: false });
    assert.equal(guest.tier, "external");
    assert.equal(guest.sandbox.network, false);

    // The desktop card asks for a one-time bind code; the chat sends /bindowner <code>.
    const issued = await fetch(`${f.url}/api/bot-channels/owner-code`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ botId: f.bot.id, channel: "feishu" }),
    });
    assert.equal(issued.status, 200);
    const issuedBody = (await issued.json()) as { code?: string; expiresAt?: number };
    assert.equal(issuedBody.code, "482913");
    assert.equal(typeof issuedBody.expiresAt, "number");
    const rejectedBogus = await fetch(`${f.url}/api/bot-channels/owner-code`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ botId: f.bot.id, channel: "webchat" }),
    });
    assert.equal(rejectedBogus.status, 400);

    // The plugin's /bindowner command completes the bind through the native endpoint.
    const refused = await fetch(`${f.url}/api/kernel/channel-owner-bind`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({ channel: "feishu", senderId: "ou_me", code: "000000" }),
    });
    assert.equal(refused.status, 200);
    assert.deepEqual(await refused.json(), {
      ok: false,
      error: "绑定码不正确，请检查后重试。",
    });
    const bound = await fetch(`${f.url}/api/kernel/channel-owner-bind`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({ channel: "feishu", senderId: "ou_me", code: "482913" }),
    });
    assert.equal(bound.status, 200);
    assert.deepEqual(await bound.json(), { ok: true });

    // The settings dialog polls this before and after the owner sends the command.
    const before = await fetch(
      `${f.url}/api/bot-channels/owner-status?botId=${f.bot.id}&channel=feishu`,
      { headers: f.headers },
    );
    assert.equal(before.status, 200);
    assert.deepEqual(await before.json(), { confirmed: true, how: "code", decidedAt: boundAt });

    const anonymous = await fetch(`${f.url}/api/kernel/channel-owner-bind`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "feishu", senderId: "ou_me", code: "482913" }),
    });
    assert.equal(anonymous.status, 401);
  } finally {
    setSandboxExecAvailableForTests(undefined);
    await f.cleanup();
  }
});

test("signal: fence audit lines record time, session, tier, tool, verdict and command", async () => {
  const f = await fixture();
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const response = await fetch(`${f.url}/api/kernel/file-fence-audit`, {
      method: "POST",
      headers: f.nativeHeaders,
      body: JSON.stringify({
        sessionKey,
        agentId: f.bot.agentId,
        tier: "external",
        tool: "exec",
        verdict: "sandboxed",
        command: "curl https://example.com",
      }),
    });
    assert.equal(response.status, 200);
    const raw = await readFile(join(f.workspaceRoot, "file-fence-audit.jsonl"), "utf8");
    const line = JSON.parse(raw.trim().split("\n")[0]) as Record<string, string>;
    assert.equal(line.sessionKey, sessionKey);
    assert.equal(line.agentId, f.bot.agentId);
    assert.equal(line.tier, "external");
    assert.equal(line.tool, "exec");
    assert.equal(line.verdict, "sandboxed");
    assert.equal(line.command, "curl https://example.com");
    assert.ok(!Number.isNaN(Date.parse(line.at)));

    const unauthorised = await fetch(`${f.url}/api/kernel/file-fence-audit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verdict: "x" }),
    });
    assert.equal(unauthorised.status, 401);
  } finally {
    await f.cleanup();
  }
});
