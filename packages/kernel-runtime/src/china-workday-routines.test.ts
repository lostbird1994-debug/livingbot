import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayRequests } from "./contracts.ts";
import { OpenClawRoutines } from "./routines.ts";
import { nextChinaWorkdayAt } from "../../core/src/china-workdays.ts";

const schedule = { kind: "cron" as const, expr: "@cn-workday 09:00", tz: "Asia/Shanghai" };

function nextWorkday() {
  return nextChinaWorkdayAt("09:00", "Asia/Shanghai").toISOString();
}

function fixture() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let saved: Record<string, unknown> | undefined;
  const gateway: GatewayRequests = {
    async request<T>(method: string, params: unknown): Promise<T> {
      const input = params as Record<string, unknown>;
      calls.push({ method, params: input });
      if (method === "sessions.create") return {} as T;
      if (method === "cron.list") return { jobs: saved ? [saved] : [], hasMore: false } as T;
      if (method === "cron.add") {
        saved = { ...input, id: "cn-job", configRevision: "rev-1", state: { nextRunAtMs: 1 } };
        return { created: true, job: saved } as T;
      }
      if (method === "cron.get") return saved as T;
      if (method === "cron.update") {
        saved = { ...saved, ...(input.patch as object), configRevision: `rev-${calls.length}` };
        return saved as T;
      }
      return {} as T;
    },
  };
  return {
    adapter: new OpenClawRoutines(gateway),
    calls,
    saved: () => saved,
    setSaved(value: Record<string, unknown>) { saved = value; },
  };
}

test("a China workday schedule is armed as the next workday occurrence in the kernel", async () => {
  const f = fixture();
  const before = nextWorkday();
  const native = await f.adapter.create({
    declarationKey: "livingbot:synthetic", agentId: "atlas", sessionKey: "agent:atlas:synthetic",
    name: "Morning check", message: "Synthetic work", schedule,
  });
  const after = nextWorkday();
  const add = f.calls.find((call) => call.method === "cron.add");
  assert.ok(add);
  const armed = (add.params.schedule as { kind: string; at: string }).at;
  assert.equal((add.params.schedule as { kind: string }).kind, "at");
  assert.ok([before, after].includes(armed));
  assert.equal(add.params.description, "livingbot:cn-workday:09:00|Asia/Shanghai");
  assert.equal(add.params.deleteAfterRun, false);
  assert.deepEqual(native.schedule, schedule);
  assert.equal(native.armedAt, Date.parse(armed));
});

test("a fired occurrence reports that the next workday must be armed", async () => {
  const f = fixture();
  await f.adapter.create({
    declarationKey: "livingbot:synthetic", agentId: "atlas", sessionKey: "agent:atlas:synthetic",
    name: "Morning check", message: "Synthetic work", schedule,
  });
  const firedAt = Date.parse("2026-10-08T01:00:00.000Z"); // a past workday 09:00 in Shanghai
  f.setSaved({
    ...f.saved()!, enabled: false,
    schedule: { kind: "at", at: new Date(firedAt).toISOString() },
    state: { lastRunAtMs: firedAt + 1_000 },
  });
  const spent = await f.adapter.get("cn-job");
  assert.deepEqual(spent.schedule, schedule);
  assert.equal(spent.enabled, false);
  assert.equal(spent.pendingRearm, true);
  const rearmed = await f.adapter.update("cn-job", spent.revision, {
    name: "Morning check", message: "Synthetic work", schedule, enabled: true,
  });
  const patch = f.calls.at(-1)!.params.patch as Record<string, unknown>;
  assert.equal(patch.enabled, true);
  assert.equal((patch.schedule as { kind: string }).kind, "at");
  assert.equal(patch.description, "livingbot:cn-workday:09:00|Asia/Shanghai");
  assert.deepEqual(rearmed.schedule, schedule);
  assert.equal(rearmed.enabled, true);
  assert.equal(rearmed.pendingRearm, undefined);
  assert.ok(rearmed.armedAt !== undefined && rearmed.armedAt > firedAt);

  const edited = await f.adapter.update("cn-job", rearmed.revision, {
    name: "Morning check", message: "Synthetic work",
    schedule: { kind: "cron", expr: "0 9 * * 1-5", tz: "Asia/Shanghai" }, clearWorkday: true,
  });
  const clearPatch = f.calls.at(-1)!.params.patch as Record<string, unknown>;
  assert.equal(clearPatch.description, "");
  assert.deepEqual(edited.schedule, { kind: "cron", expr: "0 9 * * 1-5", tz: "Asia/Shanghai" });
});

test("a paused China workday job is not reported as needing rearm", async () => {
  const f = fixture();
  await f.adapter.create({
    declarationKey: "livingbot:synthetic", agentId: "atlas", sessionKey: "agent:atlas:synthetic",
    name: "Morning check", message: "Synthetic work", schedule,
  });
  const armed = (f.saved()!.schedule as { at: string }).at;
  f.setSaved({ ...f.saved()!, enabled: false, state: { lastRunAtMs: Date.parse(armed) - 60_000 } });
  const paused = await f.adapter.get("cn-job");
  assert.equal(paused.enabled, false);
  assert.equal(paused.pendingRearm, undefined);
  assert.deepEqual(paused.schedule, schedule);
});

test("a multi-time China workday schedule keeps its daily times through the kernel marker", async () => {
  const f = fixture();
  const multi = { kind: "cron" as const, expr: "@cn-workday 0,20 18", tz: "Asia/Shanghai" };
  const native = await f.adapter.create({
    declarationKey: "livingbot:synthetic", agentId: "atlas", sessionKey: "agent:atlas:synthetic",
    name: "Evening check", message: "Synthetic work", schedule: multi,
  });
  const add = f.calls.find((call) => call.method === "cron.add");
  assert.ok(add);
  assert.equal(add.params.description, "livingbot:cn-workday:0,20 18|Asia/Shanghai");
  assert.deepEqual(native.schedule, multi);
  const at = Date.parse((add.params.schedule as { at: string }).at);
  assert.ok(Number.isFinite(at) && at > Date.now());
  assert.equal(native.armedAt, at);
});
