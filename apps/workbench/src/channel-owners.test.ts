import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChannelOwners } from "./channel-owners.ts";

type PatchParams = { baseHash?: string; raw?: string; response?: string };

class FakeKernel {
  config: { commands?: Record<string, unknown> } = {};
  patches: PatchParams[] = [];
  conflicts = 0;

  async request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (method === "config.get") {
      return { hash: `hash-${this.patches.length}`, config: structuredClone(this.config) } as T;
    }
    if (method === "config.patch") {
      if (this.conflicts > 0) {
        this.conflicts -= 1;
        throw new Error("config changed");
      }
      const patch = params as PatchParams;
      this.patches.push(patch);
      const parsed = JSON.parse(String(patch.raw ?? "{}")) as {
        commands?: Record<string, unknown>;
      };
      this.config = { ...this.config, ...parsed };
      return { ok: true } as T;
    }
    throw new Error(`unexpected kernel request: ${method}`);
  }
}

function fakeService(kernel: FakeKernel) {
  return { store: { list: () => [] }, kernel } as never;
}

async function withDataRoot(run: (dataRoot: string) => Promise<void>) {
  const dataRoot = await mkdtemp(join(tmpdir(), "lb-channel-owners-"));
  try {
    await run(dataRoot);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test("recording the owner adds the account to the kernel owner list and remembers it", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    kernel.config = { commands: { native: true, ownerAllowFrom: ["wecom:u9"] } };
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });

    assert.equal(await owners.recordOwner("Feishu", " ou_me ", "张三"), true);
    assert.equal(kernel.patches.length, 1);
    assert.equal(kernel.patches[0]?.response, "summary");
    assert.deepEqual(JSON.parse(String(kernel.patches[0]?.raw)), {
      commands: { native: true, ownerAllowFrom: ["wecom:u9", "feishu:ou_me"] },
    });
    assert.deepEqual(kernel.config.commands?.ownerAllowFrom, ["wecom:u9", "feishu:ou_me"]);

    assert.equal(await owners.isConfirmedOwner("feishu", "ou_me"), true);
    assert.equal(await owners.isConfirmedOwner("qqbot", "ou_me"), false);
    const info = await owners.ownerInfo("feishu");
    assert.equal(info?.confirmed, true);
    assert.equal(info?.how, "code");
    assert.equal(info?.senderId, "ou_me");
    assert.equal(info?.senderName, "张三");
    assert.ok((info?.decidedAt ?? 0) > 0);
    assert.equal(await owners.ownerInfo("qqbot"), undefined);

    const filePath = join(dataRoot, "channel-owner-decisions.json");
    const saved = JSON.parse(await readFile(filePath, "utf8")) as {
      decisions: Record<
        string,
        { role: string; channel: string; senderId: string; senderName?: string }
      >;
    };
    assert.equal(saved.decisions["feishu:ou_me"]?.role, "owner");
    assert.equal(saved.decisions["feishu:ou_me"]?.senderName, "张三");
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);

    // Recording the same account again is a no-op for the kernel config.
    await owners.recordOwner("feishu", "ou_me");
    assert.equal(kernel.patches.length, 1);

    // A fresh process reads the remembered owner from disk.
    const restarted = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    assert.equal(await restarted.isConfirmedOwner("feishu", "ou_me"), true);
  });
});

test("an owner listed in the kernel config is still shown as the channel owner", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    kernel.config = { commands: { ownerAllowFrom: ["feishu:ou_me"] } };
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    const info = await owners.ownerInfo("feishu");
    assert.equal(info?.confirmed, true);
    assert.equal(info?.how, "config");
    assert.equal(info?.senderId, "ou_me");
    assert.equal(await owners.ownerInfo("wecom"), undefined);
    assert.equal(await owners.isConfirmedOwner("feishu", "ou_me"), false);
  });
});

test("binding again replaces the channel's previous owner", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    kernel.config = { commands: { ownerAllowFrom: ["wecom:u9"] } };
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    await owners.recordOwner("feishu", "ou_old", "旧号", "scan");
    await owners.recordOwner("feishu", "ou_new", "李四", "code");

    assert.deepEqual(kernel.config.commands?.ownerAllowFrom, ["wecom:u9", "feishu:ou_new"]);
    assert.equal(await owners.isConfirmedOwner("feishu", "ou_old"), false);
    assert.equal(await owners.isConfirmedOwner("feishu", "ou_new"), true);
    assert.equal(await owners.isConfirmedOwner("wecom", "u9"), false);
    const info = await owners.ownerInfo("feishu");
    assert.equal(info?.senderName, "李四");
    assert.equal(info?.how, "code");
    assert.equal(info?.senderId, "ou_new");

    const saved = JSON.parse(
      await readFile(join(dataRoot, "channel-owner-decisions.json"), "utf8"),
    ) as {
      decisions: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(saved.decisions), ["feishu:ou_new"]);

    // A fresh process sees only the new owner.
    const restarted = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    assert.equal(await restarted.isConfirmedOwner("feishu", "ou_old"), false);
    assert.equal(await restarted.isConfirmedOwner("feishu", "ou_new"), true);
  });
});

test("a config conflict is retried and the owner account is still written", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    kernel.conflicts = 1;
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    await owners.recordOwner("feishu", "ou_me");
    assert.equal(kernel.patches.length, 1);
    assert.deepEqual(kernel.config.commands?.ownerAllowFrom, ["feishu:ou_me"]);
    assert.equal(await owners.isConfirmedOwner("feishu", "ou_me"), true);
  });
});

test("a bind code binds the sender once and is then consumed", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    const issued = owners.createBindCode("wecom");
    assert.match(issued.code, /^\d{6}$/);
    assert.ok(issued.expiresAt > Date.now());

    const wrongCode = issued.code === "000000" ? "111111" : "000000";
    const wrong = await owners.bindWithCode("wecom", "u1", wrongCode);
    assert.equal(wrong.ok, false);
    assert.match(wrong.error ?? "", /绑定码不正确/);
    assert.equal(await owners.isConfirmedOwner("wecom", "u1"), false);

    const bound = await owners.bindWithCode("wecom", "u1", issued.code);
    assert.deepEqual(bound, { ok: true });
    assert.equal(await owners.isConfirmedOwner("wecom", "u1"), true);
    assert.deepEqual(kernel.config.commands?.ownerAllowFrom, ["wecom:u1"]);

    // The same code cannot bind a second account.
    const replay = await owners.bindWithCode("wecom", "u2", issued.code);
    assert.equal(replay.ok, false);
    assert.match(replay.error ?? "", /已过期/);
    assert.equal(await owners.isConfirmedOwner("wecom", "u2"), false);
  });
});

test("bind codes expire after ten minutes and after too many wrong guesses", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });

    const expired = owners.createBindCode("feishu");
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 11 * 60_000;
      const late = await owners.bindWithCode("feishu", "ou_1", expired.code);
      assert.equal(late.ok, false);
      assert.match(late.error ?? "", /已过期/);
    } finally {
      Date.now = realNow;
    }

    const guessed = owners.createBindCode("feishu");
    const wrong = guessed.code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await owners.bindWithCode("feishu", "ou_2", wrong);
      assert.equal(result.ok, false);
      assert.match(result.error ?? "", /不正确/);
    }
    const locked = await owners.bindWithCode("feishu", "ou_2", wrong);
    assert.match(locked.error ?? "", /错误次数过多/);
    // Even the right code no longer works after the guess limit.
    const afterLock = await owners.bindWithCode("feishu", "ou_2", guessed.code);
    assert.equal(afterLock.ok, false);
    assert.equal(await owners.isConfirmedOwner("feishu", "ou_2"), false);
  });
});

test("local channels and missing accounts are ignored", async () => {
  await withDataRoot(async (dataRoot) => {
    const kernel = new FakeKernel();
    const owners = new ChannelOwners({ service: fakeService(kernel), dataRoot });
    for (const channel of ["webchat", "desktop", "local", ""]) {
      assert.equal(await owners.recordOwner(channel, "u1"), false);
      assert.equal(await owners.ownerInfo(channel), undefined);
      assert.throws(() => owners.createBindCode(channel));
    }
    assert.equal(await owners.recordOwner("feishu", "  "), false);
    const unknownSender = await owners.bindWithCode("feishu", "", "123456");
    assert.equal(unknownSender.ok, false);
    assert.match(unknownSender.error ?? "", /无法识别/);
    const noCode = await owners.bindWithCode("feishu", "ou_1", "123456");
    assert.match(noCode.error ?? "", /已过期/);
  });
});
