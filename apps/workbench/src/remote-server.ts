import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Message } from "../../../packages/workbench/src/contracts.ts";
import { RemoteGroupError } from "./remote-groups.ts";
import type { RemoteGroups, RemoteAuth } from "./remote-groups.ts";

const run = promisify(execFile);

export const REMOTE_SERVICE_NAME = "livingbot-remote";
export const REMOTE_PROTOCOL_VERSION = 1;

export type TailscaleState = "checking" | "not-installed" | "not-connected" | "ready";

export type RemoteStatus = {
  enabled: boolean;
  address?: string;
  port: number;
  origin?: string;
  error?: string;
  /** Where Tailscale stands; `ready` means the remote listener can bind. */
  tailscaleState: TailscaleState;
  hostname: string;
  deviceId: string;
  devicePubKey: string;
};

export type RemoteConfig = {
  port?: number;
  /** Bind a specific address instead of the detected Tailscale IPv4. */
  address?: string;
  disabled?: boolean;
};

export function readRemoteConfig(root: string): RemoteConfig {
  const path = join(root, "remote-config.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      ...(typeof parsed.port === "number" && Number.isInteger(parsed.port) ? { port: parsed.port } : {}),
      ...(typeof parsed.address === "string" && parsed.address ? { address: parsed.address } : {}),
      ...(parsed.disabled === true ? { disabled: true } : {}),
    };
  } catch {
    return {};
  }
}

export type TailscaleProbe = {
  state: Exclude<TailscaleState, "checking">;
  installed: boolean;
  address?: string;
};

const TAILSCALE_APP = "/Applications/Tailscale.app";
const TAILSCALE_BINARIES = [
  "tailscale",
  "/usr/local/bin/tailscale",
  "/opt/homebrew/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

/**
 * Tell apart "not installed" from "installed but not connected" from "ready".
 * `tailscale ip` reports the last known address even while the daemon is stopped,
 * so only accept an address that actually sits on a local network interface.
 */
export async function probeTailscale(): Promise<TailscaleProbe> {
  const local = new Set<string>();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === "IPv4") local.add(entry.address);
  }
  let installed = existsSync(TAILSCALE_APP);
  for (const bin of TAILSCALE_BINARIES) {
    if (bin.startsWith("/") && !bin.startsWith(TAILSCALE_APP) && !existsSync(bin)) continue;
    try {
      const { stdout } = await run(bin, ["ip", "-4"], { timeout: 4000 });
      installed = true;
      const address = stdout
        .split(/\s+/)
        .map((line) => line.trim())
        .find((line) => /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(line));
      if (address && local.has(address)) return { state: "ready", installed: true, address };
    } catch (error) {
      // Missing binary (ENOENT) means this candidate is absent; any other failure means it exists.
      if ((error as { code?: unknown }).code !== "ENOENT") installed = true;
    }
  }
  return { state: installed ? "not-connected" : "not-installed", installed };
}

/** The Tailscale IPv4 of this machine, or undefined when Tailscale is not connected. */
export async function detectTailscaleAddress(): Promise<string | undefined> {
  const probe = await probeTailscale();
  return probe.state === "ready" ? probe.address : undefined;
}

/** Open the Tailscale app on this Mac when it is installed. */
export async function openTailscaleApp(): Promise<{ ok: boolean; error?: string }> {
  if (!existsSync(TAILSCALE_APP)) return { ok: false, error: "没有找到 Tailscale，请先安装" };
  try {
    await run("open", ["-a", "Tailscale"], { timeout: 4000 });
    return { ok: true };
  } catch {
    return { ok: false, error: "没有找到 Tailscale，请先安装" };
  }
}

function isLoopback(address: string): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "localhost";
}

export type RemoteServerOptions = {
  remoteGroups: RemoteGroups;
  address: string;
  port: number;
  version?: string;
  log?: (line: string) => void;
  /** Extra addresses accepted for diagnostics. */
  hostname?: string;
};

export type RemoteServerHandle = {
  address: string;
  port: number;
  origin: string;
  close(): Promise<void>;
};

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_TEXT_BYTES = 128 * 1024;

class RemoteHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, message: string, code = "error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(payload.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(payload);
}

async function readRawBody(request: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RemoteHttpError(413, "请求内容过大", "too-large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("not-object");
    return value as Record<string, unknown>;
  } catch {
    throw new RemoteHttpError(400, "请求格式错误", "bad-json");
  }
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

function remoteErrorStatus(error: unknown): { status: number; message: string; code: string } {
  if (error instanceof RemoteGroupError)
    return { status: error.status, message: error.message, code: error.code };
  if (error instanceof RemoteHttpError)
    return { status: error.status, message: error.message, code: error.code };
  return { status: 500, message: "服务暂时不可用", code: "internal" };
}

/**
 * The remote-access listener. It binds only the Tailscale address and exposes
 * the `/remote/*` contract; the local `/api/*` workbench surface is never reachable here.
 */
export async function startRemoteServer(options: RemoteServerOptions): Promise<RemoteServerHandle> {
  const { remoteGroups } = options;
  const log = options.log ?? (() => undefined);
  const version = options.version ?? "1.0.0";
  const hostLabel = options.hostname ?? hostname();
  const connections = new Set<ServerResponse>();
  const heartbeats = new Set<NodeJS.Timeout>();

  let boundOrigin = `http://${options.address}:${options.port}`;

  const authenticate = (
    request: IncomingMessage,
    pathWithQuery: string,
    method: string,
    rawBody: string,
  ): RemoteAuth => {
    const authorization = headerValue(request, "authorization");
    const devicePubKey = headerValue(request, "x-device-key");
    const timestamp = headerValue(request, "x-timestamp");
    const signature = headerValue(request, "x-signature");
    // Fail closed before touching state when the device binding headers are missing.
    if (!authorization || !devicePubKey || !timestamp || !signature)
      throw new RemoteGroupError(401, "需要设备认证", "auth");
    return remoteGroups.authenticate({
      authorization,
      devicePubKey,
      timestamp,
      signature,
      method,
      path: pathWithQuery,
      body: rawBody,
    });
  };

  const handleSse = (
    request: IncomingMessage,
    response: ServerResponse,
    auth: RemoteAuth,
    url: URL,
  ): void => {
    const group = remoteGroups.getGroup(auth.group.id);
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const onEvent = (event: { type: string; data: unknown }) => {
      if (response.writableEnded) return;
      try {
        if (event.type === "messages.changed") {
          const message = event.data as Message;
          if (message.conversationId !== group.conversationId) return;
          const current = remoteGroups.getGroup(group.id);
          const view = remoteGroups.messageView(current, message.id);
          if (view) response.write(`event: message\ndata: ${JSON.stringify(view)}\n\n`);
          return;
        }
        if (
          event.type === "groupMembers.changed" ||
          event.type === "groupInvites.changed" ||
          event.type === "sharedGroups.changed"
        ) {
          const data = event.data as { groupId?: string; id?: string };
          if (data.groupId !== group.id && data.id !== group.id) return;
          const current = remoteGroups.store.get<{ disbandedAt?: number }>("sharedGroups", group.id);
          if (!current || current.disbandedAt) {
            response.write(`event: closed\ndata: ${JSON.stringify({ reason: "disbanded" })}\n\n`);
            return;
          }
          response.write(
            `event: group\ndata: ${JSON.stringify({ group: remoteGroups.groupInfo(remoteGroups.getGroup(group.id)) })}\n\n`,
          );
        }
      } catch {
        // A group removed while a stream is open simply ends the stream next tick.
      }
    };
    // Subscribe before the opening frames so nothing that lands mid-query is missed.
    remoteGroups.store.on("event", onEvent);
    response.write(`event: hello\ndata: ${JSON.stringify({ group: remoteGroups.groupInfo(group) })}\n\n`);
    const sinceParam = url.searchParams.get("since");
    const sinceValue = sinceParam === null || sinceParam.trim() === "" ? NaN : Number(sinceParam);
    if (Number.isFinite(sinceValue)) {
      // Incremental reconnect: replay everything newer than the member's cursor.
      const delta = remoteGroups.messagesAfter(group, Math.max(0, Math.trunc(sinceValue)), 200);
      response.write(`event: sync\ndata: ${JSON.stringify(delta)}\n\n`);
    } else {
      // First connection or an older member build: keep the snapshot contract.
      const initial = remoteGroups.messagesTail(group, 100);
      response.write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);
    }
    connections.add(response);
    const release = remoteGroups.addPresence(group.id, auth.member.id);
    const heartbeat = setInterval(() => {
      if (response.writableEnded) return;
      response.write(": ping\n\n");
    }, 15_000);
    heartbeats.add(heartbeat);
    const cleanup = () => {
      clearInterval(heartbeat);
      heartbeats.delete(heartbeat);
      connections.delete(response);
      release();
      remoteGroups.store.off("event", onEvent);
    };
    request.on("close", cleanup);
    response.on("close", cleanup);
    // A member removed or a group disbanded while connected stops the stream soon.
    const guard = setInterval(() => {
      if (response.writableEnded) return;
      const member = remoteGroups.store.get<{ status?: string }>("groupMembers", auth.member.id);
      const current = remoteGroups.store.get<{ disbandedAt?: number }>("sharedGroups", group.id);
      if (!member || member.status !== "active" || !current || current.disbandedAt) {
        response.write(`event: closed\ndata: ${JSON.stringify({ reason: "removed" })}\n\n`);
        response.end();
      }
    }, 5000);
    heartbeats.add(guard);
    request.on("close", () => clearInterval(guard));
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? "GET";
    const hostHeader = request.headers.host ?? "";
    const url = new URL(request.url ?? "/", `http://${hostHeader || "localhost"}`);
    const pathWithQuery = `${url.pathname}${url.search}`;
    const segments = url.pathname.split("/").filter(Boolean);

    // Only the /remote surface is served here; nothing else is proxied.
    if (segments[0] !== "remote") throw new RemoteHttpError(404, "未知接口", "not-found");
    if (method !== "GET" && method !== "POST") throw new RemoteHttpError(405, "不支持的请求", "method");

    if (url.pathname === "/remote/health" && method === "GET") {
      sendJson(response, 200, {
        ok: true,
        service: REMOTE_SERVICE_NAME,
        protocol: REMOTE_PROTOCOL_VERSION,
        version,
        hostname: hostLabel,
        deviceId: remoteGroups.identity.deviceId,
        time: Date.now(),
      });
      return;
    }

    if (url.pathname === "/remote/pair" && method === "POST") {
      const raw = await readRawBody(request, MAX_JSON_BYTES);
      const input = parseJsonObject(raw);
      const ip = request.socket.remoteAddress ?? "unknown";
      const result = remoteGroups.pair({
        code: typeof input.code === "string" ? input.code : "",
        devicePubKey: typeof input.devicePubKey === "string" ? input.devicePubKey : "",
        displayName: typeof input.displayName === "string" ? input.displayName : "",
        ip,
      });
      sendJson(response, 200, { ...result, hostOrigin: boundOrigin });
      return;
    }

    if (url.pathname === "/remote/pair/renewal-request" && method === "POST") {
      const raw = await readRawBody(request, MAX_JSON_BYTES);
      const input = parseJsonObject(raw);
      const ip = request.socket.remoteAddress ?? "unknown";
      const result = remoteGroups.requestRenewal({
        code: typeof input.code === "string" ? input.code : "",
        devicePubKey: typeof input.devicePubKey === "string" ? input.devicePubKey : "",
        displayName: typeof input.displayName === "string" ? input.displayName : "",
        ip,
      });
      sendJson(response, 200, result);
      return;
    }

    // Everything below requires a paired member device over a signed request.
    const raw = method === "POST" ? await readRawBody(request, MAX_JSON_BYTES) : "";
    const auth = authenticate(request, pathWithQuery, method, raw);
    const input = method === "POST" ? parseJsonObject(raw) : {};
    if (segments[1] !== "groups" || !segments[2])
      throw new RemoteHttpError(404, "未知接口", "not-found");
    const groupId = decodeURIComponent(segments[2]);
    const group = remoteGroups.getGroup(groupId);
    if (group.id !== auth.group.id)
      throw new RemoteGroupError(403, "无权访问该群", "group-forbidden");

    if (segments.length === 3 && method === "GET") {
      sendJson(response, 200, {
        group: remoteGroups.groupInfo(group),
        cursor: remoteGroups.messageCursor(group),
      });
      return;
    }

    if (segments.length === 4 && segments[3] === "messages" && method === "GET") {
      const tail = Number(url.searchParams.get("tail") ?? "");
      if (Number.isFinite(tail) && tail > 0) {
        sendJson(response, 200, remoteGroups.messagesTail(group, Math.trunc(tail)));
        return;
      }
      if (url.searchParams.has("before")) {
        const before = Number(url.searchParams.get("before") ?? "");
        const limit = Number(url.searchParams.get("limit") ?? "50");
        sendJson(
          response,
          200,
          remoteGroups.messagesBefore(
            group,
            Number.isFinite(before) && before > 0 ? Math.trunc(before) : Number.MAX_SAFE_INTEGER,
            Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 50,
          ),
        );
        return;
      }
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "200");
      sendJson(
        response,
        200,
        remoteGroups.messagesAfter(
          group,
          Number.isFinite(after) && after > 0 ? Math.trunc(after) : 0,
          Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 200,
        ),
      );
      return;
    }

    if (segments.length === 4 && segments[3] === "messages" && method === "POST") {
      const result = await remoteGroups.postMemberMessage(auth, {
        clientMsgId: typeof input.clientMsgId === "string" ? input.clientMsgId : "",
        text: typeof input.text === "string" ? input.text : "",
      });
      sendJson(response, 201, result);
      return;
    }

    if (segments.length === 4 && segments[3] === "events" && method === "GET") {
      handleSse(request, response, auth, url);
      return;
    }

    if (segments.length === 4 && segments[3] === "invites" && method === "POST") {
      const invite = remoteGroups.memberInvite(auth, {
        ...(typeof input.expiresInDays === "number" ? { expiresInDays: input.expiresInDays } : {}),
        ...(typeof input.expiresInHours === "number" ? { expiresInHours: input.expiresInHours } : {}),
      });
      sendJson(response, 201, { invite });
      return;
    }

    if (segments.length === 4 && segments[3] === "profile" && method === "POST") {
      const member = remoteGroups.updateOwnProfile(
        auth,
        typeof input.displayName === "string" ? input.displayName : "",
      );
      sendJson(response, 200, {
        member: { id: member.id, displayName: member.displayName },
      });
      return;
    }

    if (segments.length === 4 && segments[3] === "leave" && method === "POST") {
      remoteGroups.leave(auth);
      sendJson(response, 200, { ok: true });
      return;
    }

    if (segments.length === 5 && segments[3] === "files" && method === "GET") {
      const fileId = decodeURIComponent(segments[4]!);
      const { file, bytes } = await remoteGroups.readGroupFile(group.id, fileId);
      const safeName = file.name.replace(/[\r\n"]/g, "_");
      response.writeHead(200, {
        "content-type": file.mediaType || "application/octet-stream",
        "content-length": String(bytes.byteLength),
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-content-sha256": file.sha256,
      });
      response.end(bytes);
      return;
    }

    throw new RemoteHttpError(404, "未知接口", "not-found");
  };

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      const mapped = remoteErrorStatus(error);
      if (mapped.status >= 500) log(`remote request failed: ${String(error)}`);
      sendJson(response, mapped.status, { error: mapped.message, code: mapped.code });
    });
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.address, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const actualPort = (server.address() as AddressInfo).port;
  boundOrigin = `http://${options.address}:${actualPort}`;
  if (isLoopback(options.address)) {
    log("remote listener is bound to loopback; other devices cannot reach it");
  }

  return {
    address: options.address,
    port: actualPort,
    origin: boundOrigin,
    async close(): Promise<void> {
      for (const heartbeat of heartbeats) clearInterval(heartbeat);
      heartbeats.clear();
      for (const connection of connections) connection.end();
      connections.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
