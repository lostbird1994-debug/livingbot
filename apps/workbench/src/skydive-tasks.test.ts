import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { createSkydiveTaskBridge } from "./skydive-tasks.ts";

function fakeService(cancelled: string[]): WorkbenchService {
  const messages = new Map<string, Record<string, unknown>>();
  const store = {
    get(kind: string, id: string) {
      if (kind === "bots") return id === "bot-1" ? { id } : undefined;
      if (kind === "conversations") return id === "conv-1" ? { id } : undefined;
      if (kind === "messages") return messages.get(id);
      return undefined;
    },
    put(kind: string, value: Record<string, unknown>) {
      if (kind === "messages") messages.set(String(value.id), value);
    },
    remove(kind: string, id: string) {
      if (kind === "messages") messages.delete(id);
    },
    privateConversation() {
      return { id: "conv-1" };
    },
  };
  return {
    store,
    async cancel(taskId: string) {
      cancelled.push(taskId);
      return { id: taskId };
    },
  } as unknown as WorkbenchService;
}

test("stops the LivingBot task from the card even when the MiniSkydive brain is down", async () => {
  const dir = await mkdtemp(join(tmpdir(), "skydive-tasks-"));
  const stateFile = join(dir, "deep_tasks.json");
  await writeFile(
    stateFile,
    JSON.stringify({
      version: 2,
      counter: 1,
      updated_at: 1,
      tasks: [
        {
          local_id: "d_abc",
          short_id: "t1",
          prompt: "跑一个任务",
          title: "跑一个任务",
          lb_task_id: "lb-task-1",
          bot: { id: "bot-1", name: "Bot" },
          state: "running",
          steps: ["执行命令 看代码"],
          finished: false,
          created_at: 1,
          updated_at: 2,
        },
      ],
    }),
  );
  const cancelled: string[] = [];
  const bridge = createSkydiveTaskBridge({
    service: fakeService(cancelled),
    stateFile,
    // Nothing listens here, so the brain is treated as unreachable.
    brainUrl: "http://127.0.0.1:1",
  });
  await bridge.sync();
  assert.equal(bridge.list()[0]?.status, "running");

  const result = await bridge.cancelTask("d_abc");
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(cancelled, ["lb-task-1"]);
  const stored = JSON.parse(await readFile(stateFile, "utf8")) as {
    tasks: { state: string; finished: boolean; error: string }[];
  };
  assert.equal(stored.tasks[0]?.state, "cancelled");
  assert.equal(stored.tasks[0]?.finished, true);
  assert.equal(stored.tasks[0]?.error, "用户取消");
  assert.equal(bridge.list()[0]?.status, "cancelled");
});
