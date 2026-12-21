/**
 * Same-origin bridge between the LivingBot page and a qwen-audio-agent Gateway.
 *
 * The Gateway only accepts same-origin browsers: its Origin check answers 403
 * to any other page, so the LivingBot page cannot open the Gateway's
 * `ws://127.0.0.1:<port>/api/realtime` directly. The workbench server proxies
 * everything under `/qwen-audio/*` to the Gateway instead. The page is already
 * authenticated by the workbench server, and the browser's Origin header is
 * dropped on the way out, which the Gateway treats as a local loopback request.
 *
 * WebSocket upgrades are relayed as raw TCP after the gateway address is
 * known: the Gateway picks its subprotocol (`qwaudio.gcp.v6`) during the
 * handshake, so a relay that parsed frames would have to re-implement it.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect } from "node:net";
import { request as httpRequest } from "node:http";
import type { Duplex } from "node:stream";

export const QWEN_AUDIO_MOUNT = "/qwen-audio";

export type QwenAudioProxy = {
  readonly mountPath: string;
  forwardHttp(request: IncomingMessage, response: ServerResponse): void;
  forwardUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Open realtime call sockets: a call is on the line while this is above zero. */
  activeCalls(): number;
};

export function createQwenAudioProxy(getGatewayOrigin: () => string | undefined): QwenAudioProxy {
  // One upgraded socket is one live call page; other local companions (the desktop
  // voice capsule) read this to step aside from the microphone instead of fighting it.
  const calls = new Set<Duplex>();
  return {
    mountPath: QWEN_AUDIO_MOUNT,
    activeCalls() {
      return calls.size;
    },
    forwardHttp(request, response) {
      const origin = getGatewayOrigin();
      if (!origin) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "实时语音服务尚未启动" }));
        return;
      }
      const incoming = new URL(request.url ?? "/", "http://127.0.0.1");
      const rest = incoming.pathname.slice(QWEN_AUDIO_MOUNT.length) || "/";
      const target = new URL(`${rest}${incoming.search}`, origin);
      const headers: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (value === undefined) continue;
        const lower = name.toLowerCase();
        if (lower === "host" || lower === "origin" || lower === "connection") continue;
        headers[name] = value;
      }
      headers.host = target.host;
      const upstream = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers,
        },
        (upstreamResponse) => {
          const out: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(upstreamResponse.headers)) {
            if (value === undefined) continue;
            if (name.toLowerCase() === "transfer-encoding") continue;
            out[name] = value;
          }
          response.writeHead(upstreamResponse.statusCode ?? 502, out);
          upstreamResponse.pipe(response);
        },
      );
      upstream.on("error", () => {
        if (!response.headersSent) {
          response.writeHead(502, { "content-type": "application/json" });
        }
        response.end(JSON.stringify({ error: "实时语音服务不可用" }));
      });
      request.pipe(upstream);
    },
    forwardUpgrade(request, socket, head) {
      const origin = getGatewayOrigin();
      if (!origin) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      const target = new URL(origin);
      calls.add(socket);
      const release = () => {
        calls.delete(socket);
      };
      socket.once("close", release);
      socket.once("error", release);
      const upstream = connect(Number(target.port || 80), target.hostname, () => {
        // The Gateway picks its subprotocol from the client's header, so the
        // upgrade request is relayed verbatim with only Origin removed and the
        // Host rewritten to the Gateway's own address.
        const incoming = new URL(request.url ?? "/", "http://127.0.0.1");
        const rest = incoming.pathname.slice(QWEN_AUDIO_MOUNT.length) || "/";
        const lines = [`${request.method ?? "GET"} ${rest}${incoming.search} HTTP/1.1`];
        for (const [name, value] of Object.entries(request.headers)) {
          if (value === undefined) continue;
          const lower = name.toLowerCase();
          if (lower === "origin" || lower === "host") continue;
          const values = Array.isArray(value) ? value : [value];
          for (const item of values) lines.push(`${name}: ${item}`);
        }
        lines.push(`host: ${target.host}`);
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on("error", () => {
        calls.delete(socket);
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      });
      socket.on("error", () => upstream.destroy());
      socket.on("close", () => upstream.destroy());
    },
  };
}
