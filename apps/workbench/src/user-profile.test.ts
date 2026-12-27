import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Acceptance, GatewayRequests } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { userProfileSection } from "../../../packages/workbench/src/user-profile.ts";
import { createWorkbenchApi } from "./http.ts";
import { readUserProfile, userProfileGuidance, writeUserProfile } from "./user-profile.ts";

const PNG_AVATAR = "data:image/png;base64,iVBORw0KGgo=";

async function tempRoot() {
  return mkdtemp(join(tmpdir(), "livingbot-user-profile-"));
}

test("an unconfigured profile is empty and adds nothing to the prompt", async () => {
  const root = await tempRoot();
  try {
    assert.deepEqual(await readUserProfile(root), { name: "", avatar: null, userDoc: "" });
    assert.equal(await userProfileGuidance(root), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("saving keeps the name and avatar in user-profile.json and the global doc in USER.md", async () => {
  const root = await tempRoot();
  try {
    const saved = await writeUserProfile(root, {
      name: "  小林  ",
      avatar: PNG_AVATAR,
      userDoc: "我主要做跨境电商，回答简洁一点。",
    });
    assert.deepEqual(saved, {
      name: "小林",
      avatar: PNG_AVATAR,
      userDoc: "我主要做跨境电商，回答简洁一点。",
    });
    assert.deepEqual(JSON.parse(await readFile(join(root, "user-profile.json"), "utf8")), {
      name: "小林",
      avatar: PNG_AVATAR,
    });
    assert.equal(await readFile(join(root, "USER.md"), "utf8"), "我主要做跨境电商，回答简洁一点。");
    assert.deepEqual(await readUserProfile(root), saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a partial update leaves the other fields alone and null clears the avatar", async () => {
  const root = await tempRoot();
  try {
    await writeUserProfile(root, { name: "小林", avatar: PNG_AVATAR, userDoc: "旧说明" });
    const renamed = await writeUserProfile(root, { name: "阿林" });
    assert.equal(renamed.name, "阿林");
    assert.equal(renamed.avatar, PNG_AVATAR);
    assert.equal(renamed.userDoc, "旧说明");
    const cleared = await writeUserProfile(root, { avatar: null });
    assert.equal(cleared.avatar, null);
    assert.equal(cleared.name, "阿林");
    const emptied = await writeUserProfile(root, { userDoc: "" });
    assert.equal(emptied.userDoc, "");
    assert.equal(await readFile(join(root, "USER.md"), "utf8"), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bad input is refused without touching what was saved", async () => {
  const root = await tempRoot();
  try {
    await writeUserProfile(root, { name: "小林", userDoc: "说明" });
    await assert.rejects(writeUserProfile(root, { avatar: "https://example.test/a.png" }), /头像格式不正确/);
    await assert.rejects(
      writeUserProfile(root, { avatar: "data:image/svg+xml;base64,PHN2Zz4=" }),
      /头像格式不正确/,
    );
    await assert.rejects(writeUserProfile(root, { name: 42 }), /名字格式不正确/);
    await assert.rejects(writeUserProfile(root, { userDoc: 1 }), /用户说明格式不正确/);
    await assert.rejects(writeUserProfile(root, { userDoc: "字".repeat(4001) }), /不能超过 4000 字/);
    assert.deepEqual(await readUserProfile(root), { name: "小林", avatar: null, userDoc: "说明" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a damaged profile file reads as empty instead of failing the turn", async () => {
  const root = await tempRoot();
  try {
    await writeFile(join(root, "user-profile.json"), "{not json");
    assert.deepEqual(await readUserProfile(root), { name: "", avatar: null, userDoc: "" });
    assert.equal(await userProfileGuidance(root), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the guidance section carries the name and the global USER.md", async () => {
  const root = await tempRoot();
  try {
    await writeUserProfile(root, { name: "小林", userDoc: "回答尽量简洁。" });
    const section = await userProfileGuidance(root);
    assert.match(section, /^## 关于用户/);
    assert.match(section, /称呼：小林/);
    assert.match(section, /回答尽量简洁。/);
    assert.equal(userProfileSection({ name: "", userDoc: "" }), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

class StubKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  request: GatewayRequests["request"] = async () => {
    throw new Error("Unexpected native call");
  };
  async recoverHistory() {
    return { messages: [] };
  }
  async send(): Promise<Acceptance> {
    throw new Error("A profile save must not submit work");
  }
  async abort() {
    return { aborted: true };
  }
}

test("GET and POST /api/user-profile need the token and persist to the data root", async () => {
  const root = await tempRoot();
  const store = new WorkbenchStore(":memory:");
  const service = new WorkbenchService(store, new StubKernel());
  const token = "synthetic-user-profile-token-32-chars";
  const api = createWorkbenchApi({
    service,
    token,
    kernelConfigPath: join(root, "kernel-config.json"),
  });
  const origin = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  try {
    assert.equal((await fetch(`${origin}/api/user-profile`)).status, 401);
    assert.equal(
      (await fetch(`${origin}/api/user-profile`, { method: "POST", body: "{}" })).status,
      401,
    );
    const empty = await fetch(`${origin}/api/user-profile`, { headers });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { name: "", avatar: null, userDoc: "" });

    const saved = await fetch(`${origin}/api/user-profile`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "小林", avatar: PNG_AVATAR, userDoc: "简洁回答" }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { name: "小林", avatar: PNG_AVATAR, userDoc: "简洁回答" });
    assert.equal(await readFile(join(root, "USER.md"), "utf8"), "简洁回答");

    const bad = await fetch(`${origin}/api/user-profile`, {
      method: "POST",
      headers,
      body: JSON.stringify({ avatar: "not-an-image" }),
    });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /头像格式不正确/);
  } finally {
    await api.close();
    service.detach();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
