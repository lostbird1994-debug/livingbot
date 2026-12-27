import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { sharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { createWorkbenchApi } from "./http.ts";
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

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example Bot", agentId: "examplebot" });
  const other = store.createBot({ name: "Other Bot", agentId: "otherbot" });
  const conversation = store.privateConversation(bot.id);
  const kernel = new TestKernel();
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lb-fence-ws-"));
  const workspaceDir = await mkdtemp(join(tmpdir(), "lb-fence-out-"));
  const workspaces = new Workspaces(workspaceRoot);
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
    assert.equal(policy.workspace, await realpath(join(f.workspaceRoot, f.bot.agentId)));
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
        (entry: { path: string; kind: string }) => entry.path === realShared && entry.kind === "dir",
      ),
    );
    assert.ok(
      next.allowedPaths.some(
        (entry: { path: string; kind: string }) =>
          entry.path === realSingle && entry.kind === "file",
      ),
    );
    assert.ok(!next.allowedPaths.some((entry: { path: string }) => entry.path.endsWith("sibling.txt")));

    const otherPolicy = await (
      await fetch(`${f.url}/api/kernel/file-fence-policy`, {
        method: "POST",
        headers: f.nativeHeaders,
        body: JSON.stringify({
          agentId: f.other.agentId,
          sessionKey: f.store.engineSessionKey(f.store.privateConversation(f.other.id).id, f.other.id),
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
    const initial = await (await fetch(`${f.url}/api/file-fence/settings`, { headers: f.headers })).json();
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
