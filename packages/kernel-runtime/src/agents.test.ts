import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { OpenClawAgents } from "./agents.ts";

test("native registration is additive, revision-bound and recoverable after lost acknowledgment", async () => {
  const entries: Record<string, unknown> = { original: { workspace: "/synthetic/original" } };
  const workspace = resolve("local/synthetic-import");
  let loseReply = true;
  let patches = 0;
  const adapter = new OpenClawAgents({
    async request<T>(method: string, params: unknown): Promise<T> {
      if (method === "config.get")
        return { hash: "revision", config: { agents: { entries } } } as T;
      assert.equal(method, "config.patch");
      const patch = params as { baseHash: string; raw: string };
      assert.equal(patch.baseHash, "revision");
      const data = JSON.parse(patch.raw);
      assert.deepEqual(Object.keys(data.agents.entries), ["imported"]);
      Object.assign(entries, data.agents.entries);
      ++patches;
      if (loseReply) {
        loseReply = false;
        throw new Error("Lost acknowledgment");
      }
      return { ok: true } as T;
    },
  });
  await assert.rejects(adapter.ensure({ agentId: "imported", workspace }), /Lost/);
  await adapter.ensure({ agentId: "imported", workspace });
  assert.equal(patches, 1);
  assert.deepEqual(entries.original, { workspace: "/synthetic/original" });
  await assert.rejects(
    adapter.ensure({ agentId: "imported", workspace: "/synthetic/elsewhere" }),
    /another/,
  );
});

test("registration writes the Bot's display name into the kernel identity that channel cards read", async () => {
  const entries: Record<string, Record<string, unknown>> = {};
  const workspace = resolve("local/synthetic-identity");
  const patches: unknown[] = [];
  const adapter = new OpenClawAgents({
    async request<T>(method: string, params: unknown): Promise<T> {
      if (method === "config.get") return { hash: "rev", config: { agents: { entries } } } as T;
      assert.equal(method, "config.patch");
      const data = JSON.parse((params as { raw: string }).raw);
      patches.push(data);
      for (const [agentId, value] of Object.entries(
        data.agents.entries as Record<string, unknown>,
      )) {
        const current = entries[agentId] ?? {};
        entries[agentId] = { ...current, ...(value as object) } as Record<string, unknown>;
      }
      return { ok: true } as T;
    },
  });
  await adapter.ensure({ agentId: "bot-a", workspace, identity: { name: "飞书经理" } });
  assert.deepEqual(entries["bot-a"]?.identity, { name: "飞书经理" });
  assert.equal(patches.length, 1);

  // Renaming patches only the identity and keeps previously stored fields such as emoji.
  entries["bot-a"] = { ...entries["bot-a"], identity: { name: "飞书经理", emoji: "✈️" } };
  await adapter.syncIdentities?.([
    { agentId: "bot-a", identity: { name: "Captain | 飞书经理" } },
    { agentId: "bot-unknown", identity: { name: "Ghost" } },
  ]);
  assert.deepEqual(entries["bot-a"]?.identity, { name: "Captain | 飞书经理", emoji: "✈️" });
  assert.equal(entries["bot-unknown"], undefined);
  assert.equal(patches.length, 2);

  // Unchanged names and missing kernel entries trigger no write.
  await adapter.syncIdentities?.([
    { agentId: "bot-a", identity: { name: "Captain | 飞书经理" } },
    { agentId: "bot-unknown", identity: { name: "Ghost" } },
  ]);
  assert.equal(patches.length, 2);
});
