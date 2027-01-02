// 提示词库 HTTP 接口走真实服务表面 + 真实 store，只把内核换成静默桩。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Prompt } from "../../../packages/workbench/src/prompts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi } from "./http.ts";

class QuietKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T>(): Promise<T> {
    return {} as T;
  }
  async send() {
    return { runId: "run", status: "started" };
  }
  async recoverHistory() {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
}

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const kernel = new QuietKernel();
  const service = new WorkbenchService(store, kernel as never);
  const dataRoot = await mkdtemp(join(tmpdir(), "lb-prompts-"));
  const token = randomBytes(32).toString("hex");
  const api = createWorkbenchApi({
    service,
    token,
    kernelConfigPath: join(dataRoot, "kernel-config.json"),
  });
  const url = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const call = async (path: string, method = "GET", body?: unknown, auth = true) => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: auth ? headers : { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : method !== "GET" ? { body: "{}" } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const cleanup = async () => {
    await api.close();
    service.detach();
    store.close();
    await rm(dataRoot, { recursive: true, force: true });
  };
  return { store, call, cleanup };
}

test("prompts HTTP: create, list, patch, use count and delete", async () => {
  const f = await fixture();
  try {
    const empty = await f.call("/api/prompts");
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.prompts, []);

    // 权限：没有 token 进不来。
    const denied = await f.call("/api/prompts", "GET", undefined, false);
    assert.equal(denied.status, 401);

    // 正文必填；空正文报 400 且带可读的话。
    const noBody = await f.call("/api/prompts", "POST", { name: "空的" });
    assert.equal(noBody.status, 400);
    assert.equal(noBody.body.error, "正文不能为空");

    // 不给标题：用正文开头自动起名。
    const created = await f.call("/api/prompts", "POST", {
      body: "帮我用批判性视角审一遍这篇稿子，重点看论证有没有漏洞、证据够不够、有没有过度推断的地方",
    });
    assert.equal(created.status, 201);
    const prompt = created.body.prompt as Prompt;
    assert.equal(prompt.name, "帮我用批判性视角审一遍这…");
    assert.equal(prompt.pinned, false);
    assert.equal(prompt.uses, 0);
    assert.ok(prompt.id);

    // 给了标题就 trim 后用给的。
    const named = await f.call("/api/prompts", "POST", {
      name: "  周报润色  ",
      body: "帮我把这段周报润色一下，保留原意。",
    });
    assert.equal(named.status, 201);
    const second = named.body.prompt as Prompt;
    assert.equal(second.name, "周报润色");

    // 置顶 + 改名 + 改正文走 PATCH，只改给了的字段。
    const patched = await f.call(`/api/prompts/${prompt.id}`, "PATCH", { pinned: true });
    assert.equal(patched.status, 200);
    assert.equal((patched.body.prompt as Prompt).pinned, true);
    assert.equal((patched.body.prompt as Prompt).name, prompt.name);

    const renamed = await f.call(`/api/prompts/${prompt.id}`, "PATCH", { name: "审稿" });
    assert.equal(renamed.status, 200);
    assert.equal((renamed.body.prompt as Prompt).name, "审稿");
    assert.equal((renamed.body.prompt as Prompt).body, prompt.body);

    // 用过一次计数 +1，置顶的排在最前。
    const used = await f.call(`/api/prompts/${prompt.id}/used`, "POST");
    assert.equal(used.status, 200);
    assert.equal((used.body.prompt as Prompt).uses, 1);
    const listed = await f.call("/api/prompts");
    assert.equal(listed.status, 200);
    const list = listed.body.prompts as Prompt[];
    assert.equal(list.length, 2);
    assert.equal(list[0]!.id, prompt.id);

    // 删掉一个，另一个还在；再删同一条 404。
    const removed = await f.call(`/api/prompts/${second.id}`, "DELETE");
    assert.equal(removed.status, 200);
    const again = await f.call(`/api/prompts/${second.id}`, "DELETE");
    assert.equal(again.status, 404);
    assert.equal(again.body.error, "提示词不存在");

    const left = await f.call("/api/prompts");
    assert.equal((left.body.prompts as Prompt[]).length, 1);
  } finally {
    await f.cleanup();
  }
});

test("prompts HTTP: rejects bad input and unknown routes", async () => {
  const f = await fixture();
  try {
    const tooLong = await f.call("/api/prompts", "POST", { body: "长".repeat(20_001) });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.body.error, /20000/);

    const missing = await f.call("/api/prompts/not-there", "PATCH", { pinned: true });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "提示词不存在");

    const unknown = await f.call("/api/prompts/abc/unknown", "POST");
    assert.equal(unknown.status, 404);
  } finally {
    await f.cleanup();
  }
});
