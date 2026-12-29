import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { createFeishuOAuthHost, type FeishuOAuthCallback } from "./feishu-oauth-host.ts";

test("oauth host serves one callback page, then shuts itself down", async () => {
  const host = createFeishuOAuthHost({ port: 0 });
  let received: FeishuOAuthCallback | undefined;
  try {
    const { redirectUri } = await host.start({
      onCallback: async (query) => {
        received = query;
        return {
          ok: true,
          title: "连接成功",
          message: "连接成功，可以关闭此页 <script>alert(1)</script>",
        };
      },
    });
    assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal(host.active(), true);

    const other = await fetch(redirectUri.replace("/callback", "/other"));
    assert.equal(other.status, 404);
    const wrongMethod = await fetch(redirectUri, { method: "POST" });
    assert.equal(wrongMethod.status, 404);

    const response = await fetch(`${redirectUri}?code=abc&state=st1`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const html = await response.text();
    assert.match(html, /连接成功/);
    // Page content is escaped; query values are never echoed back.
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(!html.includes("abc"));
    assert.deepEqual(received, { code: "abc", state: "st1" });

    // The listener is released after the callback has been answered.
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(host.active(), false);
    await assert.rejects(() => fetch(redirectUri));
  } finally {
    host.stop();
  }
});

test("oauth host reports denial pages with 400 and survives a throwing callback", async () => {
  const host = createFeishuOAuthHost({ port: 0 });
  try {
    const { redirectUri } = await host.start({
      onCallback: async (query) => {
        if (query.error === "access_denied") {
          return {
            ok: false,
            title: "授权已取消",
            message: "你取消了授权；回到 LivingBot 可以重新连接。",
          };
        }
        throw new Error("state 不对");
      },
    });
    const denied = await fetch(`${redirectUri}?error=access_denied&state=s`);
    assert.equal(denied.status, 400);
    assert.match(await denied.text(), /授权已取消/);

    const second = createFeishuOAuthHost({ port: 0 });
    try {
      const started = await second.start({
        onCallback: async () => {
          throw new Error("state 不对");
        },
      });
      const failed = await fetch(`${started.redirectUri}?code=x&state=bad`);
      assert.equal(failed.status, 400);
      const html = await failed.text();
      assert.match(html, /连接没有完成/);
      assert.match(html, /state 不对/);
    } finally {
      second.stop();
    }
  } finally {
    host.stop();
  }
});

test("oauth host reports a busy port in plain Chinese and times out on its own", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const address = blocker.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const host = createFeishuOAuthHost({ port });
    await assert.rejects(
      () => host.start({ onCallback: async () => ({ ok: true, message: "ok" }) }),
      (error: unknown) =>
        error instanceof Error && error.message === `端口 ${port} 被占用，关闭占用它的程序后再试`,
    );
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }

  const host = createFeishuOAuthHost({ port: 0 });
  try {
    const { redirectUri } = await host.start({
      onCallback: async () => ({ ok: true, message: "ok" }),
      timeoutMs: 30,
    });
    const again = await host.start({
      onCallback: async () => ({ ok: true, message: "ok" }),
      timeoutMs: 30,
    });
    assert.equal(again.redirectUri, redirectUri);
    await new Promise((done) => setTimeout(done, 80));
    assert.equal(host.active(), false);
    await assert.rejects(() => fetch(redirectUri));
  } finally {
    host.stop();
  }
});
