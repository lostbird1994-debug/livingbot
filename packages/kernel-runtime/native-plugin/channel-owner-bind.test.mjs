import assert from "node:assert/strict";
import test from "node:test";
import { registerChannelOwnerBind } from "./channel-owner-bind.mjs";

function registerWithFakeFetch(fetchImpl) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    calls.push({ url, init });
    return fetchImpl(url, init);
  };
  const commands = [];
  const api = {
    registerCommand(definition) {
      commands.push(definition);
    },
  };
  registerChannelOwnerBind(
    api,
    new URL("http://127.0.0.1:1/api/kernel/conversation-context"),
    "token-123",
  );
  return {
    calls,
    commands,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("bindowner command is open to unbind senders and posts the code to the workbench", async () => {
  const fake = registerWithFakeFetch(async () => Response.json({ ok: true }));
  try {
    assert.equal(fake.commands.length, 1);
    const [command] = fake.commands;
    assert.equal(command.name, "bindowner");
    assert.equal(command.acceptsArgs, true);
    assert.equal(command.requireAuth, false);
    assert.ok(command.description.length > 0);

    const result = await command.handler({
      channel: "openclaw-weixin",
      senderId: "wx_user_1",
      args: " 482913 ",
    });
    assert.deepEqual(result, { text: "已绑定：以后这个账号按主人身份处理。" });
    assert.equal(fake.calls.length, 1);
    const [{ url, init }] = fake.calls;
    assert.equal(url.toString(), "http://127.0.0.1:1/api/kernel/channel-owner-bind");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.authorization, "Bearer token-123");
    assert.deepEqual(JSON.parse(init.body), {
      channel: "openclaw-weixin",
      senderId: "wx_user_1",
      code: "482913",
    });
  } finally {
    fake.restore();
  }
});

test("bindowner returns the workbench refusal text when the code is wrong", async () => {
  const fake = registerWithFakeFetch(async () =>
    Response.json({ ok: false, error: "绑定码不正确，请检查后重试。" }),
  );
  try {
    const [command] = fake.commands;
    const result = await command.handler({
      channel: "feishu",
      senderId: "ou_1",
      args: "000000",
    });
    assert.deepEqual(result, { text: "绑定码不正确，请检查后重试。" });
  } finally {
    fake.restore();
  }
});

test("bindowner asks for a code and never throws when the workbench is offline", async () => {
  const fake = registerWithFakeFetch(async () => {
    throw new Error("offline");
  });
  try {
    const [command] = fake.commands;
    const missing = await command.handler({ channel: "feishu", senderId: "ou_1", args: "" });
    assert.match(missing.text, /绑定码/);
    assert.equal(fake.calls.length, 0);
    const offline = await command.handler({ channel: "feishu", senderId: "ou_1", args: "123456" });
    assert.match(offline.text, /无法连接本机/);
    const unknown = await command.handler({ channel: "", senderId: "", args: "123456" });
    assert.match(unknown.text, /无法识别当前聊天账号/);
  } finally {
    fake.restore();
  }
});
