import assert from "node:assert/strict";
import test from "node:test";
import type {
  NativeRoutine,
  RoutineDefinition,
  RoutineEdit,
  RoutineOutcome,
  RoutineProvider,
} from "../../kernel-runtime/src/routines.ts";
import {
  chinaWorkdayDateKey,
  nextChinaWorkdayAt,
  parseChinaWorkdayCron,
  setChinaWorkdayCalendar,
} from "../../core/src/china-workdays.ts";
import { Routines } from "./routines.ts";
import { WorkbenchStore } from "./store.ts";

const schedule = { kind: "cron" as const, expr: "@cn-workday 09:00", tz: "Asia/Shanghai" };
const otherSchedule = { kind: "cron" as const, expr: "0 9 * * 1-5", tz: "Asia/Shanghai" };

function arm() {
  const clock = parseChinaWorkdayCron(schedule.expr)!;
  const next = nextChinaWorkdayAt(
    `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`,
    schedule.tz,
  );
  return { at: next.toISOString(), ms: next.getTime() };
}

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  let native: NativeRoutine | undefined;
  const updates: RoutineEdit[] = [];
  let enabledCalls = 0;
  const provider: RoutineProvider = {
    async list() { return native ? [native] : []; },
    async create(definition: RoutineDefinition) {
      const armed = arm();
      native = {
        ...definition, id: "cn-job", revision: "rev-1", enabled: true,
        armedAt: armed.ms, nextRunAt: armed.ms,
      };
      return native;
    },
    async get() {
      assert.ok(native);
      return native;
    },
    async setEnabled(_id, _revision, enabled) {
      enabledCalls += 1;
      native = { ...native!, enabled, revision: `rev-enabled-${enabledCalls}` };
      return native;
    },
    async update(_id, revision, changes) {
      assert.equal(revision, native!.revision);
      updates.push(changes);
      const armed = arm();
      const { enabled } = changes;
      native = {
        ...native!, name: changes.name, message: changes.message, schedule: changes.schedule,
        ...(typeof enabled === "boolean" ? { enabled } : {}),
        armedAt: armed.ms,
        nextRunAt: enabled === false ? undefined : armed.ms,
        revision: `rev-${updates.length + 1}`,
      };
      delete native.pendingRearm;
      return native;
    },
    async remove() {},
    async runNow() { return { runId: null }; },
    async history() { return { entries: [] as RoutineOutcome[], hasMore: false }; },
  };
  const routines = new Routines(store, provider);
  const input = {
    id: "cn-one", botId: bot.id, conversationId: conversation.id,
    name: "Morning check", message: "Synthetic work", schedule,
  };
  return {
    store, routines, input, updates,
    native: () => {
      assert.ok(native);
      return native;
    },
    setNative(value: NativeRoutine) { native = value; },
    enabledCalls: () => enabledCalls,
  };
}

test("a China workday routine arms the next workday after each run and keeps its own on/off state", async () => {
  const f = fixture();
  try {
    const created = await f.routines.create(f.input);
    assert.deepEqual(created.schedule, schedule);
    assert.equal(created.enabled, true);
    assert.equal(created.nextRunAt, f.native().armedAt);

    // The kernel fires the armed occurrence, then disables the one-shot job.
    const armedAt = f.native().armedAt!;
    f.setNative({ ...f.native(), enabled: false, lastRunAt: armedAt + 1_000, nextRunAt: undefined, pendingRearm: true });
    await f.routines.refresh(created.id);
    assert.equal(f.updates.length, 1);
    assert.deepEqual(f.updates[0]!.schedule, schedule);
    assert.equal(f.updates[0]!.enabled, true);
    const afterRun = f.routines.get(created.id);
    assert.equal(afterRun.enabled, true);
    assert.equal(afterRun.nextRunAt, f.native().nextRunAt);
    assert.ok(afterRun.nextRunAt !== undefined);

    // Pausing is the product's decision; a spent kernel job must not be re-armed while paused.
    await f.routines.setEnabled(created.id, false, afterRun.revision!);
    assert.equal(f.routines.get(created.id).enabled, false);
    assert.equal(f.enabledCalls(), 1);
    f.setNative({ ...f.native(), enabled: false, pendingRearm: true, nextRunAt: undefined });
    const updatesBefore = f.updates.length;
    await f.routines.refresh(created.id);
    assert.equal(f.updates.length, updatesBefore);
    assert.equal(f.routines.get(created.id).enabled, false);

    // Enabling again arms a fresh future occurrence.
    await f.routines.setEnabled(created.id, true, f.routines.get(created.id).revision!);
    assert.equal(f.routines.get(created.id).enabled, true);
    assert.equal(f.updates.length, updatesBefore + 1);
    assert.equal(f.updates.at(-1)!.enabled, true);
    assert.ok((f.routines.get(created.id).nextRunAt ?? 0) > Date.now());
  } finally {
    f.routines.detach();
    f.store.close();
  }
});

test("a holiday calendar change moves an armed China workday occurrence", async () => {
  const f = fixture();
  try {
    const created = await f.routines.create(f.input);
    const armed = f.native().armedAt!;
    setChinaWorkdayCalendar({ holidays: [chinaWorkdayDateKey(new Date(armed), schedule.tz)], workdays: [] });
    await f.routines.rescheduleWorkdays();
    assert.equal(f.updates.length, 1);
    assert.equal(f.updates[0]!.enabled, true);
    assert.ok((f.routines.get(created.id).nextRunAt ?? 0) > armed);
  } finally {
    setChinaWorkdayCalendar(undefined);
    f.routines.detach();
    f.store.close();
  }
});

test("changing a China workday routine to a plain schedule clears the kernel marker", async () => {
  const f = fixture();
  try {
    const created = await f.routines.create(f.input);
    await f.routines.update(created.id, f.routines.get(created.id).revision!, {
      name: "Morning check", message: "Synthetic work", schedule: otherSchedule,
    });
    assert.equal(f.updates.length, 1);
    assert.equal(f.updates[0]!.clearWorkday, true);
    assert.deepEqual(f.routines.get(created.id).schedule, otherSchedule);
  } finally {
    f.routines.detach();
    f.store.close();
  }
});
