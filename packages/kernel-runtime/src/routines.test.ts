import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayRequests } from "./contracts.ts";
import { OpenClawRoutines, routineSchedule } from "./routines.ts";

const definition = {
  declarationKey: "livingbot:synthetic", agentId: "atlas", sessionKey: "agent:atlas:explicit:synthetic",
  name: "Weekly summary", message: "Summarize synthetic project work",
  schedule: { kind: "every" as const, everyMs: 86_400_000 },
};
function fixture() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let saved: Record<string, unknown> | undefined;
  let lost = false;
  const gateway: GatewayRequests = {
    async request<T>(method: string, params: unknown): Promise<T> {
      const input = params as Record<string, unknown>;
      calls.push({ method, params: input });
      if (method === "cron.list") return { jobs: saved ? [saved] : [], hasMore: false } as T;
      if (method === "cron.add") {
        saved = { ...input, id: "native-job", configRevision: "revision-one", state: { nextRunAtMs: 123 } };
        if (lost) { lost = false; throw new Error("Synthetic lost creation acknowledgment"); }
        return { created: true, job: saved } as T;
      }
      if (method === "cron.get") return saved as T;
      if (method === "cron.update") {
        saved = { ...saved, ...(input.patch as object), configRevision: "revision-two" };
        return saved as T;
      }
      if (method === "cron.runs") return { entries: [{
        jobId: "native-job", runId: "occurrence", ts: 234, status: "ok",
        completionStatus: "unknown", deliveryStatus: "not-delivered", summary: "Synthetic outcome",
        diagnostics: { secret: "not exposed" }, delivery: { to: "not exposed" },
      }], hasMore: false } as T;
      return {} as T;
    },
  };
  return {
    adapter: new OpenClawRoutines(gateway), calls,
    loseCreation() { lost = true; }, changeSaved(value: Record<string, unknown>) { saved = { ...saved, ...value }; },
  };
}
test("native schedule creation retains jobs, uses internal delivery and recovers a lost acknowledgment without overwriting", async () => {
  const f = fixture();
  f.loseCreation();
  await assert.rejects(f.adapter.create(definition), /lost creation/);
  const recovered = await f.adapter.create(definition);
  assert.equal(recovered.id, "native-job");
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
  const sent = f.calls.find((call) => call.method === "cron.add")!.params;
  assert.equal("message" in sent, false);
  assert.deepEqual(sent.payload, { kind: "agentTurn", message: definition.message });
  assert.deepEqual(sent.delivery, { mode: "none" });
  assert.equal(sent.deleteAfterRun, false);
  assert.equal(sent.sessionTarget, `session:${definition.sessionKey}`);
  f.changeSaved({ payload: { kind: "agentTurn", message: "Changed by owner" } });
  await assert.rejects(f.adapter.create(definition), /differs/);
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
});
test("native enable changes use definition revision and run summaries retain uncertain delivery without private traces", async () => {
  const f = fixture();
  await f.adapter.create(definition);
  const disabled = await f.adapter.setEnabled("native-job", "revision-one", false);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(f.calls.find((call) => call.method === "cron.update")!.params, {
    id: "native-job", expectedConfigRevision: "revision-one", patch: { enabled: false },
  });
  const page = await f.adapter.history("native-job");
  assert.equal(page.entries[0].completion, "unknown");
  assert.equal(page.entries[0].delivery, "not-delivered");
  assert.equal(JSON.stringify(page).includes("not exposed"), false);
});
test("editing patches only schedule content under its observed native revision", async () => {
  const f = fixture();
  await f.adapter.create(definition);
  const edit = { name: "Revised work", message: "Revised brief", schedule: { kind: "cron" as const, expr: "15 9 * * 1-5", tz: "Asia/Shanghai" } };
  const saved = await f.adapter.update("native-job", "revision-one", edit);
  assert.deepEqual(f.calls.find((call) => call.method === "cron.update")!.params, {
    id: "native-job", expectedConfigRevision: "revision-one", patch: {
      name: edit.name, schedule: edit.schedule, payload: { kind: "agentTurn", message: edit.message },
    },
  });
  assert.equal(saved.id, "native-job");
  assert.equal(saved.enabled, true);
  assert.equal(saved.sessionKey, definition.sessionKey);
});
test("invalid interval, timezone, date and agent fail before native mutation", async () => {
  for (const schedule of [
    { kind: "every", everyMs: 0 }, { kind: "every", everyMs: 1000 }, { kind: "cron", expr: "* * * * *", tz: "Invalid/Zone" },
    { kind: "at", at: "tomorrow" }, { kind: "command", command: "synthetic" },
  ]) assert.throws(() => routineSchedule(schedule));
  const f = fixture();
  await assert.rejects(f.adapter.create({ ...definition, agentId: "../foreign" }));
  assert.equal(f.calls.length, 0);
});

test("native timestamp-only outcomes remain inspectable without inventing a native run id or success", async () => {
  const gateway: GatewayRequests = {
    async request<T>(): Promise<T> {
      return { entries: [
        { jobId: "native-job", ts: 123, runAtMs: 120, status: "skipped" },
        { jobId: "native-job", ts: 234 },
      ], hasMore: false } as T;
    },
  };
  const page = await new OpenClawRoutines(gateway).history("native-job");
  assert.deepEqual(page.entries.map((entry) => [entry.occurrenceKey, entry.runId, entry.status, entry.delivery]), [
    ["time:120", undefined, "skipped", "unknown"], ["time:234", undefined, "unknown", "unknown"],
  ]);
});

test("an old detached schedule cannot be accepted as an execution bound to the destination session", async () => {
  const f = fixture();
  await f.adapter.create(definition);
  f.changeSaved({ sessionTarget: "isolated" });
  await assert.rejects(f.adapter.get("native-job"), /execution session differs/);
  await assert.rejects(f.adapter.create(definition), /execution session differs/);
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
});

test("native history preserves the full execution id and separately exposes its product occurrence", async () => {
  const gateway: GatewayRequests = {
    async request<T>(): Promise<T> {
      return { entries: [{
        jobId: "job", runId: "cron:job:123:cron-slot-v1.synthetic",
        runAtMs: 123, ts: 456, status: "error", completionStatus: "failed",
      }], hasMore: false } as T;
    },
  };
  const [receipt] = (await new OpenClawRoutines(gateway).history("job")).entries;
  assert.equal(receipt.runId, "cron:job:123:cron-slot-v1.synthetic");
  assert.equal(receipt.occurrenceKey, "run:cron:job:123:cron-slot-v1.synthetic");
  assert.equal(receipt.occurrenceId, "cron:job:123");
});

test("a native schedule redirected to an external channel cannot be silently adopted or edited", async () => {
  const f = fixture();
  await f.adapter.create(definition);
  f.changeSaved({ delivery: { mode: "announce", channel: "synthetic", to: "foreign" } });
  await assert.rejects(f.adapter.get("native-job"), /conversation-only/);
  await assert.rejects(f.adapter.create(definition), /conversation-only/);
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
});

test("native inventory pages discover conversational jobs without declaration keys and preserve their execution policy", async () => {
  const calls: Record<string, unknown>[] = [];
  const raw = {
    id: "bot-created", agentId: definition.agentId, sessionKey: definition.sessionKey,
    name: definition.name, schedule: definition.schedule, enabled: false, configRevision: "native-revision",
    sessionTarget: "current", delivery: { mode: "announce" },
    payload: { kind: "agentTurn", message: definition.message, timeoutSeconds: 1800, toolsAllow: ["*"] },
  };
  const gateway: GatewayRequests = {
    async request<T>(method: string, params: unknown): Promise<T> {
      assert.equal(method, "cron.list");
      const input = params as Record<string, unknown>;
      calls.push(input);
      return (input.offset === 0 ? { jobs: [
        { ...raw, id: "system", agentId: undefined, sessionTarget: "isolated" },
        { ...raw, id: "foreign", agentId: "other" },
      ], hasMore: true } : { jobs: [raw], hasMore: false }) as T;
    },
  };
  const jobs = await new OpenClawRoutines(gateway).list("atlas");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, raw.id);
  assert.equal(jobs[0].declarationKey, undefined);
  assert.equal(jobs[0].enabled, false);
  assert.equal(jobs[0].sessionKey, definition.sessionKey);
  assert.deepEqual(calls.map((call) => call.offset), [0, 2]);
  assert(calls.every((call) => call.agentId === "atlas" && call.includeDisabled === true));
});

test("idle-only schedules are created with the native rule and parsed from the native job", async () => {
  const f = fixture();
  const created = await f.adapter.create({ ...definition, idleOnly: true });
  assert.equal(created.idleOnly, true);
  const sent = f.calls.find((call) => call.method === "cron.add")!.params;
  assert.equal(sent.idleOnly, true);
  assert.equal((await f.adapter.create({ ...definition, idleOnly: true })).idleOnly, true);
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
  const plainFixture = fixture();
  const plain = await plainFixture.adapter.create(definition);
  assert.equal("idleOnly" in plain, false);
});

test("an existing matching schedule without the idle rule gains it instead of conflicting", async () => {
  const f = fixture();
  await f.adapter.create(definition);
  const converged = await f.adapter.create({ ...definition, idleOnly: true });
  assert.equal(converged.idleOnly, true);
  const update = f.calls.find((call) => call.method === "cron.update")!.params;
  assert.deepEqual(update, { id: "native-job", expectedConfigRevision: "revision-one", patch: { idleOnly: true } });
  assert.equal(f.calls.filter((call) => call.method === "cron.add").length, 1);
  const settled = await f.adapter.create({ ...definition, idleOnly: true });
  assert.equal(settled.idleOnly, true);
  assert.equal(f.calls.filter((call) => call.method === "cron.update").length, 1);
});

test("editing a schedule carries the idle rule only when the change asks for it", async () => {
  const f = fixture();
  await f.adapter.create({ ...definition, idleOnly: true });
  const edit = { name: "Revised work", message: "Revised brief", schedule: definition.schedule };
  await f.adapter.update("native-job", "revision-one", edit);
  assert.deepEqual(f.calls.find((call) => call.method === "cron.update")!.params, {
    id: "native-job", expectedConfigRevision: "revision-one", patch: {
      name: edit.name, schedule: edit.schedule, payload: { kind: "agentTurn", message: edit.message },
    },
  });
  const kept = await f.adapter.get("native-job");
  assert.equal(kept.idleOnly, true);
});
