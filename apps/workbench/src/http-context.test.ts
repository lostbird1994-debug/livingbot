import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { Acceptance, GatewayRequests } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import { createWorkbenchApi } from "./http.ts";

class ContextKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  request: GatewayRequests["request"] = async () => { throw new Error("Unexpected native call"); };
  async recoverHistory() { return { messages: [] }; }
  async send(): Promise<Acceptance> { throw new Error("Context must not submit work"); }
  async abort() { return { aborted: true }; }
}

async function fixture() {
  await mkdir(resolve("local/test-fixtures"), { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/http-context-"));
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Synthetic Bot" });
  const other = store.createBot({ name: "Other Bot" });
  const archived = store.createBot({ name: "Archived Bot" });
  store.updateBot(archived.id, { archivedAt: Date.now() });
  const kernel = new ContextKernel();
  const service = new WorkbenchService(store, kernel);
  const token = "synthetic-context-token-at-least-32-characters";
  const api = createWorkbenchApi({
    service, token, botWorkspaces: new Workspaces(root),
    kernelConfigPath: join(root, "unused-config.json"),
  });
  const origin = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const get = (path: string, botId = bot.id) =>
    fetch(`${origin}/api/bots/${botId}/${path}`, { headers });
  const post = (input: unknown, botId = bot.id) =>
    fetch(`${origin}/api/bots/${botId}/context-document`, {
      method: "POST", headers, body: JSON.stringify(input),
    });
  return { root, store, bot, other, archived, kernel, origin, get, post,
    async close() {
      assert.deepEqual(store.list("tasks"), []);
      assert.deepEqual(store.list("runs"), []);
      await api.close();
      service.detach();
      store.close();
      const trash = await mkdtemp(join(homedir(), ".Trash/LivingBot-http-context-test-"));
      await rename(root, join(trash, "fixture"));
      console.log(JSON.stringify({ original: root, recovery: join(trash, "fixture") }));
    },
  };
}

test("context skill HTTP reads the selected Bot catalog, authenticates and keeps document shape", async () => {
  const f = await fixture();
  const calls: unknown[] = [];
  try {
    const directory = join(f.root, "skill & name");
    await mkdir(directory);
    const content = "# Native skill\n" + "完整文本".repeat(10000);
    await writeFile(join(directory, "SKILL.md"), content);
    await symlink(join(directory, "SKILL.md"), join(directory, "link.md"));
    f.kernel.request = async <T>(method: string, params: unknown) => {
      calls.push([method, params]);
      assert.equal(method, "skills.status");
      return { skills: (params as { agentId: string }).agentId === f.bot.agentId ? [{
        name: "Native", description: "Actual catalog", source: "openclaw-extra",
        baseDir: directory, filePath: join(directory, "SKILL.md"),
      }] : [] } as T;
    };
    const endpoint = `context-skills/document?location=${encodeURIComponent(join(directory, "SKILL.md"))}&path=SKILL.md`;
    assert.equal((await fetch(`${f.origin}/api/bots/${f.bot.id}/${endpoint}`)).status, 401);
    assert.equal(calls.length, 0);
    const response = await f.get(endpoint);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      skill: { key: "openclaw-extra:Native", name: "Native", description: "Actual catalog", source: "openclaw-extra" },
      path: "SKILL.md", content, files: ["SKILL.md"], changes: [],
    });
    assert.deepEqual(calls[0], ["skills.status", { agentId: f.bot.agentId, refresh: true }]);
    assert.equal((await f.get(endpoint, f.other.id)).status, 400);
    assert.equal((await f.get(endpoint, f.archived.id)).status, 404);
    assert.equal((await f.get(endpoint, "missing")).status, 404);
    assert.equal((await f.get("context-skills/document?location=/etc/passwd")).status, 400);
    assert.equal((await f.get(endpoint.replace("path=SKILL.md", "path=../outside.md"))).status, 400);
    assert.equal((await f.get(endpoint.replace("path=SKILL.md", "path=link.md"))).status, 400);
  } finally { await f.close(); }
});

test("context document saves use native compare-and-set and reject shared, stale and unsupported input", async () => {
  const f = await fixture();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let content = "original full text";
  let race = false;
  const workspace = join(f.root, "native-workspace");
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  try {
    f.kernel.request = async <T>(method: string, params: unknown) => {
      const input = params as Record<string, unknown>;
      calls.push({ method, params: input });
      assert.equal(input.agentId, f.bot.agentId);
      if (method === "agents.files.get") return {
        workspace, file: { name: input.name, content, hash: hash(content), missing: false },
      } as T;
      assert.equal(method, "agents.files.set");
      assert.equal(input.expectedHash, hash(content));
      assert.equal(input.expectedWorkspace, workspace);
      if (race) throw Object.assign(new Error("Native write conflict"), {
        details: { type: "agent_file_conflict", name: input.name },
      });
      content = input.content as string;
      return { ok: true } as T;
    };
    const input = { scope: "bot", name: "AGENTS.md", content: "updated", expectedContent: content };
    assert.equal((await fetch(`${f.origin}/api/bots/${f.bot.id}/context-document`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    })).status, 401);
    for (const bad of [
      { ...input, scope: "user" }, { ...input, scope: "unknown" },
      { ...input, name: "../AGENTS.md" }, { ...input, name: "memory/private.md" },
      { ...input, expectedContent: undefined }, { ...input, content: undefined },
    ]) assert.equal((await f.post(bad)).status, 400);
    assert.equal(calls.length, 0);
    const saved = await f.post(input);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ok: true });
    assert.equal(content, "updated");
    assert.equal((await f.post(input)).status, 409);
    assert.equal(calls.filter((call) => call.method === "agents.files.set").length, 1);
    race = true;
    assert.equal((await f.post({ ...input, expectedContent: "updated" })).status, 409);
    race = false;
    assert.equal((await f.post({ ...input, expectedContent: "updated", content: "" })).status, 200);
    assert.equal(content, "");
    assert.equal((await f.post(input, f.archived.id)).status, 404);
    assert.equal((await f.post(input, "missing")).status, 404);
  } finally { await f.close(); }
});

test("context memory inventories metadata and reads only regular text inside this Bot without initializing directories", async () => {
  const f = await fixture();
  try {
    const memory = join(f.root, f.bot.agentId, "memory");
    await mkdir(join(memory, "nested"), { recursive: true });
    await writeFile(join(memory, "nested/note.md"), "# 记忆\nFull note");
    await writeFile(join(memory, "binary.md"), Buffer.from([0, 1, 2]));
    await writeFile(join(memory, "invalid.md"), Buffer.from([0xff, 0xfe]));
    await writeFile(join(memory, "large.md"), "x".repeat(1024 * 1024 + 1));
    await writeFile(join(f.root, "outside.md"), "not this Bot");
    await symlink(join(f.root, "outside.md"), join(memory, "link.md"));
    await symlink(join(memory, "nested"), join(memory, "linked-directory"));
    assert.equal((await fetch(`${f.origin}/api/bots/${f.bot.id}/context-memory`)).status, 401);
    const response = await f.get("context-memory");
    assert.equal(response.status, 200);
    const files = await response.json();
    assert.deepEqual(files.find((file: { path: string }) => file.path === "memory/nested/note.md"), {
      path: "memory/nested/note.md", bytes: Buffer.byteLength("# 记忆\nFull note"), kind: "file",
    });
    assert.ok(files.every((file: object) => !("content" in file)));
    const read = await f.get("context-memory/document?path=memory/nested/note.md");
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { path: "memory/nested/note.md", content: "# 记忆\nFull note" });
    assert.deepEqual(await readdir(join(f.root, f.bot.agentId)), ["memory"]);
    for (const path of ["../outside.md", "/etc/passwd", "memory/../outside.md", "memory/link.md",
      "memory/linked-directory/note.md", "memory/binary.md", "memory/invalid.md", "memory/large.md"]) {
      assert.equal((await f.get(`context-memory/document?path=${encodeURIComponent(path)}`)).status, 400, path);
    }
    assert.deepEqual(await (await f.get("context-memory", f.other.id)).json(), []);
    assert.equal((await f.get("context-memory/document?path=memory/nested/note.md", f.other.id)).status, 400);
    assert.equal((await f.get("context-memory", f.archived.id)).status, 404);
    assert.equal((await f.get("context-memory", "missing")).status, 404);
    assert.ok(!(await readdir(f.root)).includes(f.other.agentId));
  } finally { await f.close(); }
});
