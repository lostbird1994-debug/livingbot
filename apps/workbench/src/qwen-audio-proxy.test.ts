import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { QWEN_AUDIO_MOUNT, createQwenAudioProxy } from "./qwen-audio-proxy.ts";

/** A fake Gateway that records the headers it receives and echoes the path. */
async function fakeGateway() {
  const seen: { headers: Record<string, string | string[] | undefined>; path: string }[] = [];
  const server = createServer((request, response) => {
    seen.push({ headers: request.headers, path: request.url ?? "" });
    if (request.headers.upgrade?.toLowerCase() === "websocket") {
      response.writeHead(101, { upgrade: "websocket", connection: "Upgrade" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ path: request.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, origin, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("forwards same-origin requests to the Gateway without the browser Origin", async () => {
  const gateway = await fakeGateway();
  const proxy = createQwenAudioProxy(() => gateway.origin);
  const front = createServer((request, response) => proxy.forwardHttp(request, response));
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${origin}${QWEN_AUDIO_MOUNT}/api/health`, {
      headers: { origin, authorization: "Bearer token-abc" },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { path: "/api/health" });
    assert.equal(gateway.seen.length, 1);
    assert.equal(gateway.seen[0]?.headers.origin, undefined, "Origin must be stripped");
    assert.equal(gateway.seen[0]?.headers.host, new URL(gateway.origin).host);
    assert.equal(gateway.seen[0]?.headers.authorization, "Bearer token-abc");
  } finally {
    await new Promise<void>((resolve) => front.close(() => resolve()));
    await gateway.close();
  }
});

test("answers 503 while the Gateway has not started", async () => {
  const proxy = createQwenAudioProxy(() => undefined);
  const front = createServer((request, response) => proxy.forwardHttp(request, response));
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${origin}${QWEN_AUDIO_MOUNT}/api/health`);
    assert.equal(response.status, 503);
  } finally {
    await new Promise<void>((resolve) => front.close(() => resolve()));
  }
});
