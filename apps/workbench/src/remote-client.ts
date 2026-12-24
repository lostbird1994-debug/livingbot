import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  RemoteCachedMessage,
  RemoteGroupRecord,
  RemoteOutboxRecord,
} from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { DeviceIdentity } from "./remote-groups.ts";
import { signedRequestMessage } from "./remote-groups.ts";

export const REMOTE_BACKOFF_MIN_MS = 1000;
export const REMOTE_BACKOFF_MAX_MS = 30_000;
/** Reconnect delays for a dropped event stream (1s → 2s → 5s → 10s → 30s). */
export const REMOTE_STREAM_BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000] as const;
/** A stream with no frame (not even a keep-alive ping) for this long is treated as dead. */
export const REMOTE_STREAM_IDLE_MS = 45_000;
/** Messages fetched on first join and refreshed after each reconnect. */
export const REMOTE_TAIL_SIZE = 50;
/** Page size while catching up missed messages after a reconnect. */
export const REMOTE_SYNC_PAGE_SIZE = 200;
/** Page size when the reader scrolls back through older history. */
export const REMOTE_OLDER_PAGE_SIZE = 50;

export type RemoteGroupInfo = {
  id: string;
  title: string;
  createdAt?: number;
  members: {
    id: string;
    displayName: string;
    role: "owner" | "member";
    status: "active" | "removed";
    online: boolean;
    invitedBy?: string;
    invitedByName?: string;
    lastSeenAt?: number;
  }[];
  bots: { id: string; name: string; avatarSet?: string; color?: string }[];
};

export type RemoteClientErrorInfo = { status: number; code: string; message: string };

export class RemoteClientError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type RemoteClientOptions = {
  store: WorkbenchStore;
  root: string;
  identity: DeviceIdentity;
  /** Accepted for older callers; the background poll timer no longer exists. */
  pollMs?: number;
  /** Disable the background timers (tests drive syncAll() directly). */
  autoStart?: boolean;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type StoredRemoteMessage = RemoteCachedMessage & { id: string };

function messageRecordId(groupRecordId: string, hostMessageId: string): string {
  return `${groupRecordId}:${hostMessageId}`;
}

/** Full-name @-mention check shared with the member UI's unread badges. */
function textMentionsName(text: string, displayName: string): boolean {
  if (!text.includes("@")) return false;
  const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const name = displayName.trim();
  if (!name) return text.includes("@所有人");
  return (
    new RegExp(`@${escaped("所有人")}(?![\\p{L}\\p{N}_])`, "u").test(text) ||
    new RegExp(`@${escaped(name)}(?![\\p{L}\\p{N}_])`, "u").test(text)
  );
}

/** Order-independent JSON so two copies of the same message compare equal. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sameMessageBody(a: RemoteCachedMessage, b: RemoteCachedMessage): boolean {
  const { id: _a, ...bodyA } = a;
  const { id: _b, ...bodyB } = b;
  return stableJson(bodyA) === stableJson(bodyB);
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned.slice(0, 160) : "download";
}

/** Parse an invite text or a bare address into a base origin plus optional invite code. */
export function parseInviteInput(input: { address: string; code?: string }): {
  origin: string;
  code: string;
} {
  const raw = input.address.trim();
  if (!raw) throw new Error("请填写群主地址");
  let code = (input.code ?? "").trim().toUpperCase();
  // An invite text paste may carry both the address and the code.
  const codeMatch = raw.match(/(?:邀请码|code)[：:\s]*([A-Za-z2-9]{8})\b/i);
  if (!code && codeMatch) code = codeMatch[1]!.toUpperCase();
  // Prefer an explicit URL anywhere in pasted text, then a host:port token.
  const urlMatch = raw.match(/https?:\/\/[^\s，。；、）)】」]+/i);
  const parts = raw
    .split(/\s+/)
    .map((part) => part.replace(/^[（(【「]+|[，。；、,.)）】」]+$/g, ""))
    .filter((part) => part && !/^[A-Za-z2-9]{8}$/.test(part));
  const originLike = (part: string) =>
    /^(https?:\/\/)?[A-Za-z0-9._-]+(:\d+)?(\/.*)?$/.test(part);
  const candidate = urlMatch?.[0]
    ?? parts.find((part) => /^(?:[A-Za-z0-9-]+\.)*[A-Za-z0-9-]+:\d{1,5}$/.test(part))
    ?? parts.find((part) => originLike(part) && part.includes("."))
    ?? parts.find(originLike)
    ?? raw;
  let originSource = candidate;
  if (!/^https?:\/\//i.test(originSource)) originSource = `http://${originSource}`;
  let url: URL;
  try {
    url = new URL(originSource);
  } catch {
    throw new Error("群主地址格式不正确，应类似 100.64.0.1:47800");
  }
  if (!url.hostname) throw new Error("群主地址格式不正确");
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口号无效");
  }
  return { origin: url.origin, code };
}

export class RemoteClient {
  readonly store: WorkbenchStore;
  readonly root: string;
  readonly identity: DeviceIdentity;
  private readonly log: (line: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private started = false;
  private readonly inFlight = new Set<string>();
  private readonly streams = new Map<string, AbortController>();
  private readonly streamTimers = new Map<string, NodeJS.Timeout>();
  private readonly streamBackoff = new Map<string, number>();
  private readonly nextAttemptAt = new Map<string, number>();
  private readonly backoffMs = new Map<string, number>();
  private stopped = false;

  constructor(options: RemoteClientOptions) {
    this.store = options.store;
    this.root = options.root;
    this.identity = options.identity;
    this.log = options.log ?? (() => undefined);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    for (const group of this.store.list<RemoteGroupRecord>("remoteGroups", -1)) {
      if ((group.state ?? "active") !== "active") continue;
      this.openStream(group.id);
      void this.syncGroup(group.id).catch(() => undefined);
    }
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    for (const id of [...this.streams.keys(), ...this.streamTimers.keys()]) this.closeStream(id);
  }

  /** Live message stream: the only thing running while a group is idle. */
  private closeStream(id: string): void {
    const controller = this.streams.get(id);
    this.streams.delete(id);
    controller?.abort();
    const timer = this.streamTimers.get(id);
    if (timer) clearTimeout(timer);
    this.streamTimers.delete(id);
  }

  private openStream(id: string): void {
    if (this.stopped || !this.started || this.streams.has(id)) return;
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record || (record.state && record.state !== "active")) return;
    const controller = new AbortController();
    this.streams.set(id, controller);
    void this.runStream(id, record, controller).finally(() => {
      if (this.streams.get(id) !== controller) return;
      this.streams.delete(id);
      this.scheduleStreamRetry(id);
    });
  }

  private scheduleStreamRetry(id: string): void {
    if (this.stopped || !this.started) return;
    const fresh = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!fresh || (fresh.state && fresh.state !== "active")) return;
    if (this.streams.has(id) || this.streamTimers.has(id)) return;
    const attempt = this.streamBackoff.get(id) ?? 0;
    const delay =
      REMOTE_STREAM_BACKOFF_MS[Math.min(attempt, REMOTE_STREAM_BACKOFF_MS.length - 1)]!;
    this.streamBackoff.set(id, attempt + 1);
    const timer = setTimeout(() => {
      this.streamTimers.delete(id);
      this.openStream(id);
    }, delay);
    timer.unref?.();
    this.streamTimers.set(id, timer);
  }

  private async runStream(
    id: string,
    record: RemoteGroupRecord,
    controller: AbortController,
  ): Promise<void> {
    const groupPath = `/remote/groups/${encodeURIComponent(record.groupId)}`;
    // A device that has never synced this group starts from the newest page.
    if (record.cursor === undefined) {
      try {
        const boot = await this.request<{
          messages: RemoteCachedMessage[];
          cursor: number;
          hasOlder?: boolean;
        }>(record, "GET", `${groupPath}/messages?tail=${REMOTE_TAIL_SIZE}`);
        this.mergeMessages(record, boot.messages ?? [], {
          ...(typeof boot.cursor === "number" ? { cursor: boot.cursor } : {}),
          ...(typeof boot.hasOlder === "boolean" ? { hasOlder: boot.hasOlder } : {}),
        });
      } catch (error) {
        if (error instanceof RemoteClientError && error.status >= 400 && error.status < 500)
          this.handleSyncError(record, error);
        return;
      }
    }
    const latest = this.store.get<RemoteGroupRecord>("remoteGroups", id) ?? record;
    const since = latest.cursor ?? 0;
    const pathWithQuery = `${groupPath}/events?since=${since}`;
    const timestamp = String(this.now());
    const signature = this.identity.sign(signedRequestMessage("GET", pathWithQuery, timestamp, ""));
    let response: Response;
    try {
      response = await this.fetchImpl(`${record.hostOrigin}${pathWithQuery}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${record.memberToken}`,
          "x-device-key": this.identity.publicKey,
          "x-timestamp": timestamp,
          "x-signature": signature,
          accept: "text/event-stream",
        },
        signal: controller.signal,
        redirect: "error",
      });
    } catch {
      return;
    }
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let lastFrameAt = this.now();
    const watchdog = setInterval(() => {
      if (this.now() - lastFrameAt > REMOTE_STREAM_IDLE_MS) controller.abort();
    }, 5_000);
    watchdog.unref?.();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        lastFrameAt = this.now();
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          lastFrameAt = this.now();
          this.handleStreamBlock(id, block);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Network drop, idle abort or explicit close: openStream reconnects with backoff.
    } finally {
      clearInterval(watchdog);
    }
  }

  private handleStreamBlock(id: string, block: string): void {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    let payload: unknown;
    try {
      payload = JSON.parse(data.join("\n"));
    } catch {
      return;
    }
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record) return;
    if (event === "message") {
      this.mergeMessages(record, [payload as RemoteCachedMessage], {});
      return;
    }
    if (event === "snapshot") {
      const snapshot = payload as {
        messages?: RemoteCachedMessage[];
        cursor?: number;
        hasOlder?: boolean;
      };
      if (Array.isArray(snapshot.messages))
        this.mergeMessages(record, snapshot.messages, {
          ...(typeof snapshot.cursor === "number" ? { cursor: snapshot.cursor } : {}),
          ...(typeof snapshot.hasOlder === "boolean" ? { hasOlder: snapshot.hasOlder } : {}),
        });
      return;
    }
    if (event === "sync") {
      const sync = payload as {
        messages?: RemoteCachedMessage[];
        cursor?: number;
        hasMore?: boolean;
      };
      this.mergeMessages(record, sync.messages ?? [], {
        ...(typeof sync.cursor === "number" ? { cursor: sync.cursor } : {}),
      });
      void this.finishStreamSync(id, sync).catch((error: unknown) => {
        if (error instanceof RemoteClientError) this.handleSyncError(record, error);
      });
      return;
    }
    if (event === "hello" || event === "group") {
      const info = (payload as { group?: RemoteGroupInfo }).group;
      if (!info) return;
      const latest = this.store.get<RemoteGroupRecord>("remoteGroups", id) ?? record;
      this.store.put("remoteGroups", {
        ...this.applyGroupInfo(latest, info),
        online: true,
        lastError: undefined,
        lastSyncedAt: this.now(),
        updatedAt: this.now(),
      });
      if (event === "hello") {
        this.streamBackoff.delete(id);
        // Reconnecting flushes anything queued while the stream was down.
        if (this.outbox(id).length) void this.flushOutboxOnly(id);
      }
      return;
    }
    if (event === "closed") {
      const disbanded = (payload as { reason?: string }).reason === "disbanded";
      this.closeStream(id);
      this.store.put("remoteGroups", {
        ...record,
        state: disbanded ? "disbanded" : "removed",
        online: false,
        lastError: disbanded ? "群主已解散该群" : "你已被移出该群",
        updatedAt: this.now(),
      });
    }
  }

  /** Continue a reconnect catch-up after a `sync` frame: page through the rest, refresh tail. */
  private async finishStreamSync(
    id: string,
    payload: { messages?: RemoteCachedMessage[]; cursor?: number; hasMore?: boolean },
  ): Promise<void> {
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record) return;
    const groupPath = `/remote/groups/${encodeURIComponent(record.groupId)}`;
    let cursor = record.cursor ?? payload.cursor ?? 0;
    let hasMore = payload.hasMore === true;
    while (hasMore) {
      const page = await this.request<{
        messages: RemoteCachedMessage[];
        cursor: number;
        hasMore: boolean;
      }>(
        record,
        "GET",
        `${groupPath}/messages?after=${cursor}&limit=${REMOTE_SYNC_PAGE_SIZE}`,
      );
      this.mergeMessages(record, page.messages ?? [], {
        ...(typeof page.cursor === "number" ? { cursor: page.cursor } : {}),
      });
      const nextCursor = Math.max(cursor, page.cursor ?? cursor);
      const progressed = nextCursor > cursor || (page.messages?.length ?? 0) > 0;
      cursor = nextCursor;
      hasMore = page.hasMore === true && progressed;
    }
    // Refresh the newest page so a reply that streamed while offline becomes complete.
    const tail = await this.request<{
      messages: RemoteCachedMessage[];
      cursor: number;
      hasOlder?: boolean;
    }>(record, "GET", `${groupPath}/messages?tail=${REMOTE_TAIL_SIZE}`);
    this.mergeMessages(record, tail.messages ?? [], {});
  }

  private async flushOutboxOnly(id: string): Promise<void> {
    if (this.inFlight.has(id)) return;
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record || (record.state && record.state !== "active")) return;
    this.inFlight.add(id);
    try {
      await this.flushOutbox(record);
    } catch (error) {
      this.handleSyncError(record, error);
    } finally {
      this.inFlight.delete(id);
    }
  }

  list(): (RemoteGroupRecord & {
    pendingCount: number;
    lastMessage?: RemoteCachedMessage;
    unreadCount: number;
    mentioned: boolean;
  })[] {
    const groups = this.store
      .list<RemoteGroupRecord>("remoteGroups", -1)
      .sort((a, b) => b.joinedAt - a.joinedAt);
    return groups.map((group) => {
      const pendingCount = this.outbox(group.id).length;
      const cached = this.cachedMessages(group.id);
      const floor = group.lastReadSeq ?? 0;
      let unreadCount = 0;
      let mentioned = false;
      for (const message of cached) {
        if ((message.seq ?? 0) <= floor) continue;
        if (message.role === "system" || message.author?.kind === "system") continue;
        if (message.author?.kind !== "bot" && message.author?.memberId === group.memberId) continue;
        unreadCount += 1;
        if (!mentioned && textMentionsName(message.text ?? "", group.displayName)) mentioned = true;
      }
      return {
        ...group,
        pendingCount,
        unreadCount,
        mentioned,
        ...(cached.length ? { lastMessage: cached[cached.length - 1] } : {}),
      };
    });
  }

  get(id: string): RemoteGroupRecord {
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record) throw new RemoteClientError(404, "remote-group-missing", "远程群不存在");
    return record;
  }

  outbox(groupId: string): RemoteOutboxRecord[] {
    return this.store
      .find<RemoteOutboxRecord>("remoteOutbox", "groupId", groupId)
      .filter((item) => item.status === "pending")
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  /** Outbox rows that still need to show up in the thread (pending + failed). */
  private queuedOutbox(groupId: string): RemoteOutboxRecord[] {
    return this.store
      .find<RemoteOutboxRecord>("remoteOutbox", "groupId", groupId)
      .filter((item) => item.status === "pending" || item.status === "failed")
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  private cachedMessages(groupId: string): RemoteCachedMessage[] {
    return this.store
      .find<StoredRemoteMessage>("remoteMessages", "groupId", groupId)
      .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  /** Cached messages with locally queued (not yet delivered) messages appended. */
  messages(groupId: string): RemoteCachedMessage[] {
    const record = this.get(groupId);
    const cached = this.cachedMessages(groupId);
    const delivered = new Set(
      cached.map((message) => message.clientMsgId).filter((value): value is string => Boolean(value)),
    );
    const pending = this.queuedOutbox(groupId)
      .filter((item) => !delivered.has(item.clientMsgId))
      .map<RemoteCachedMessage>((item) => ({
        id: `outbox:${item.id}`,
        groupId: record.id,
        hostMessageId: "",
        seq: Number.MAX_SAFE_INTEGER,
        role: "user",
        author: {
          kind: record.members?.find((member) => member.id === record.memberId)?.role === "owner"
            ? "owner"
            : "member",
          memberId: record.memberId,
          name: record.displayName,
        },
        text: item.text,
        blocks: [{ id: "text", kind: "text", text: item.text }],
        createdAt: item.createdAt,
        final: true,
        clientMsgId: item.clientMsgId,
        pending: item.status === "pending",
        outboxStatus: item.status === "failed" ? "failed" : "pending",
        outboxId: item.id,
      }));
    return [...cached, ...pending];
  }

  // ---- signed remote requests -------------------------------------------

  private async request<T>(
    record: Pick<RemoteGroupRecord, "hostOrigin" | "memberToken">,
    method: "GET" | "POST",
    pathWithQuery: string,
    payload?: unknown,
    timeoutMs = 10_000,
  ): Promise<T> {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = String(this.now());
    const signature = this.identity.sign(
      signedRequestMessage(method, pathWithQuery, timestamp, body),
    );
    let response: Response;
    try {
      response = await this.fetchImpl(`${record.hostOrigin}${pathWithQuery}`, {
        method,
        headers: {
          authorization: `Bearer ${record.memberToken}`,
          "x-device-key": this.identity.publicKey,
          "x-timestamp": timestamp,
          "x-signature": signature,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      throw new RemoteClientError(0, "network", `无法连接到群主：${String(error)}`);
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const info = parsed as { error?: string; code?: string };
      throw new RemoteClientError(
        response.status,
        info.code ?? "error",
        info.error ?? `请求失败（${response.status}）`,
      );
    }
    return parsed as T;
  }

  // ---- join / leave ------------------------------------------------------

  async join(input: {
    address: string;
    code: string;
    displayName: string;
  }): Promise<RemoteGroupRecord> {
    const displayName = input.displayName.trim().slice(0, 40);
    if (!displayName) throw new Error("请填写你的显示名");
    const { origin, code } = parseInviteInput({ address: input.address, code: input.code });
    if (!/^[A-Z2-9]{8}$/.test(code)) throw new Error("请填写 8 位邀请码");
    let response: Response;
    try {
      response = await this.fetchImpl(`${origin}/remote/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          devicePubKey: this.identity.publicKey,
          displayName,
        }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
    } catch (error) {
      throw new Error(`无法连接到群主的电脑（${origin}）：请确认已连接 Tailscale 且群主在线`);
    }
    const text = await response.text();
    let result: {
      error?: string;
      code?: string;
      groupInfo?: RemoteGroupInfo;
      memberToken?: string;
      hostDeviceId?: string;
      memberId?: string;
      hostOrigin?: string;
    };
    try {
      result = JSON.parse(text) as typeof result;
    } catch {
      throw new Error("群主返回了无法识别的响应");
    }
    if (!response.ok) {
      throw new RemoteClientError(
        response.status,
        result.code ?? "error",
        result.error ?? `加入失败（${response.status}）`,
      );
    }
    if (!result.groupInfo || !result.memberToken || !result.memberId) {
      throw new Error(result.error ?? `加入失败（${response.status}）`);
    }
    const groupInfo = result.groupInfo;
    const existing = this.store
      .list<RemoteGroupRecord>("remoteGroups", -1)
      .find((entry) => entry.groupId === groupInfo.id && entry.hostOrigin === (result.hostOrigin ?? origin));
    const now = this.now();
    const record: RemoteGroupRecord = {
      id: existing?.id ?? randomUUID(),
      hostOrigin: result.hostOrigin ?? origin,
      hostDeviceId: result.hostDeviceId ?? "",
      groupId: groupInfo.id,
      groupTitle: groupInfo.title,
      memberId: result.memberId,
      displayName,
      memberToken: result.memberToken,
      joinedAt: existing?.joinedAt ?? now,
      lastSyncedAt: now,
      state: "active",
      online: true,
      members: groupInfo.members,
      bots: groupInfo.bots,
      updatedAt: now,
      ...(existing ? { cursor: existing.cursor } : {}),
    };
    this.store.put("remoteGroups", record);
    this.backoffMs.delete(record.id);
    this.nextAttemptAt.delete(record.id);
    this.streamBackoff.delete(record.id);
    if (this.started) this.openStream(record.id);
    return record;
  }

  async leave(id: string): Promise<void> {
    const record = this.get(id);
    await this.request(
      record,
      "POST",
      `/remote/groups/${encodeURIComponent(record.groupId)}/leave`,
      {},
    ).catch(() => undefined);
    this.store.put("remoteGroups", {
      ...record,
      state: "left",
      updatedAt: this.now(),
    } satisfies RemoteGroupRecord);
    this.streamBackoff.delete(id);
    this.closeStream(id);
  }

  async rename(id: string, displayName: string): Promise<RemoteGroupRecord> {
    const name = displayName.trim().slice(0, 40);
    if (!name) throw new Error("显示名不能为空");
    const record = this.get(id);
    await this.request(record, "POST", `/remote/groups/${encodeURIComponent(record.groupId)}/profile`, {
      displayName: name,
    });
    const next: RemoteGroupRecord = {
      ...record,
      displayName: name,
      members: (record.members ?? []).map((member) =>
        member.id === record.memberId ? { ...member, displayName: name } : member,
      ),
      updatedAt: this.now(),
    };
    return this.store.put("remoteGroups", next);
  }

  async createInvite(
    id: string,
    expiresInDays: number = 0,
  ): Promise<{ code: string; expiresAt: number; address: string; text: string }> {
    const record = this.get(id);
    const result = await this.request<{
      invite: { id: string; code: string; expiresAt: number };
    }>(record, "POST", `/remote/groups/${encodeURIComponent(record.groupId)}/invites`, {
      expiresInDays,
    });
    const address = record.hostOrigin.replace(/^https?:\/\//, "");
    const expiresAt = result.invite.expiresAt;
    const expiry =
      expiresAt === 0
        ? "长期有效"
        : `有效期至 ${new Date(expiresAt).toLocaleString("zh-CN", {
            hour12: false,
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}`;
    return {
      code: result.invite.code,
      expiresAt,
      address,
      text: `加入 LivingBot 群「${record.groupTitle}」\n地址：${address}\n邀请码：${result.invite.code}\n（在 LivingBot 打开「远程群 → 加入群」，粘贴整条消息即可，${expiry}）`,
    };
  }

  /** Ask the host to extend an expired invite (no access is granted here). */
  async requestRenewal(input: {
    address: string;
    code: string;
    displayName: string;
  }): Promise<{ requested: boolean }> {
    const displayName = input.displayName.trim().slice(0, 40);
    const { origin, code } = parseInviteInput({ address: input.address, code: input.code });
    if (!displayName || !/^[A-Z2-9]{8}$/.test(code)) return { requested: false };
    let response: Response;
    try {
      response = await this.fetchImpl(`${origin}/remote/pair/renewal-request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, devicePubKey: this.identity.publicKey, displayName }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
    } catch {
      throw new RemoteClientError(
        0,
        "network",
        `无法连接到群主的电脑（${origin}）：请确认已连接 Tailscale 且群主在线`,
      );
    }
    if (!response.ok) return { requested: false };
    const result = (await response.json().catch(() => ({}))) as { requested?: boolean };
    return { requested: result.requested === true };
  }

  /** Drop a finished group from this device's list (and its cached transcript). */
  forget(id: string): void {
    const record = this.get(id);
    this.store.transaction(() => {
      for (const message of this.store.find<StoredRemoteMessage>("remoteMessages", "groupId", id)) {
        this.store.remove("remoteMessages", message.id);
      }
      for (const item of this.store.find<RemoteOutboxRecord>("remoteOutbox", "groupId", id)) {
        this.store.remove("remoteOutbox", item.id);
      }
      this.store.remove("remoteGroups", record.id);
    });
    this.nextAttemptAt.delete(id);
    this.backoffMs.delete(id);
    this.streamBackoff.delete(id);
    this.closeStream(id);
  }

  // ---- messages + outbox -------------------------------------------------

  send(id: string, input: { text: string; clientMsgId?: string }): RemoteOutboxRecord {
    const record = this.get(id);
    if (record.state && record.state !== "active") throw new Error("这个群已不可用");
    const text = input.text.trim();
    if (!text) throw new Error("消息不能为空");
    if (text.length > 20_000) throw new Error("消息过长");
    const clientMsgId =
      input.clientMsgId && /^[a-zA-Z0-9_-]{8,100}$/.test(input.clientMsgId)
        ? input.clientMsgId
        : randomBytes(12).toString("hex");
    const pendingBefore = this.store.find<RemoteOutboxRecord>("remoteOutbox", "groupId", id);
    const latest = Math.max(
      0,
      ...this.cachedMessages(id).map((message) => message.createdAt + 1),
      ...pendingBefore.map((item) => item.createdAt + 1),
    );
    const outbox: RemoteOutboxRecord = {
      id: randomUUID(),
      groupId: id,
      clientMsgId,
      text,
      createdAt: Math.max(this.now(), latest),
      status: "pending",
    };
    this.store.put("remoteOutbox", outbox);
    // Try to deliver right away; the background loop retries while offline.
    this.nextAttemptAt.delete(id);
    if (!this.stopped) {
      void this.syncGroup(id).catch(() => undefined);
    }
    return outbox;
  }

  // ---- sync --------------------------------------------------------------

  async syncAll(): Promise<void> {
    if (this.stopped) return;
    const now = this.now();
    const groups = this.store
      .list<RemoteGroupRecord>("remoteGroups", -1)
      .filter((group) => (group.state ?? "active") === "active");
    await Promise.all(
      groups.map(async (group) => {
        if (this.inFlight.has(group.id)) return;
        if ((this.nextAttemptAt.get(group.id) ?? 0) > now) return;
        await this.syncGroup(group.id).catch(() => undefined);
      }),
    );
  }

  async syncGroup(id: string): Promise<void> {
    if (this.inFlight.has(id)) return;
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record || (record.state && record.state !== "active")) return;
    this.inFlight.add(id);
    try {
      const groupPath = `/remote/groups/${encodeURIComponent(record.groupId)}`;
      const info = await this.request<{ group: RemoteGroupInfo; cursor: number }>(
        record,
        "GET",
        groupPath,
      );
      this.store.put("remoteGroups", this.applyGroupInfo(record, info.group));
      // First sync on this device starts from the newest page.
      if (record.cursor === undefined) {
        const boot = await this.request<{
          messages: RemoteCachedMessage[];
          cursor: number;
          hasOlder?: boolean;
        }>(record, "GET", `${groupPath}/messages?tail=${REMOTE_TAIL_SIZE}`);
        this.mergeMessages(record, boot.messages ?? [], {
          ...(typeof boot.cursor === "number" ? { cursor: boot.cursor } : {}),
          ...(typeof boot.hasOlder === "boolean" ? { hasOlder: boot.hasOlder } : {}),
        });
      }
      // Catch up everything missed since the last cursor, page by page.
      for (;;) {
        const fresh = this.store.get<RemoteGroupRecord>("remoteGroups", id) ?? record;
        const cursor = fresh.cursor ?? 0;
        const page = await this.request<{
          messages: RemoteCachedMessage[];
          cursor: number;
          hasMore: boolean;
        }>(record, "GET", `${groupPath}/messages?after=${cursor}&limit=${REMOTE_SYNC_PAGE_SIZE}`);
        this.mergeMessages(record, page.messages ?? [], {
          ...(typeof page.cursor === "number" ? { cursor: page.cursor } : {}),
        });
        const next = Math.max(cursor, page.cursor ?? cursor);
        const progressed = next > cursor || (page.messages?.length ?? 0) > 0;
        if (page.hasMore !== true || !progressed) break;
      }
      // Refresh the newest page so a reply that streamed while offline becomes complete.
      const tail = await this.request<{
        messages: RemoteCachedMessage[];
        cursor: number;
        hasOlder?: boolean;
      }>(record, "GET", `${groupPath}/messages?tail=${REMOTE_TAIL_SIZE}`);
      this.mergeMessages(record, tail.messages ?? [], {});
      let latest = this.store.get<RemoteGroupRecord>("remoteGroups", id) ?? record;
      latest = await this.flushOutbox(latest);
      this.store.put("remoteGroups", {
        ...latest,
        state: "active",
        online: true,
        lastError: undefined,
        lastSyncedAt: this.now(),
        updatedAt: this.now(),
      });
      this.backoffMs.delete(id);
      this.nextAttemptAt.delete(id);
      this.streamBackoff.delete(id);
    } catch (error) {
      this.handleSyncError(record, error);
    } finally {
      this.inFlight.delete(id);
    }
  }

  private applyGroupInfo(record: RemoteGroupRecord, info: RemoteGroupInfo): RemoteGroupRecord {
    return {
      ...record,
      groupTitle: info.title,
      members: info.members,
      bots: info.bots,
    };
  }

  /**
   * Merge server messages into the local cache. Messages are only ever added or updated
   * in place; nothing is deleted, so history stays readable on this device even if the
   * host clears its side later.
   */
  private mergeMessages(
    record: RemoteGroupRecord,
    incoming: RemoteCachedMessage[],
    updates: { cursor?: number; hasOlder?: boolean },
  ): void {
    if (incoming.length) {
      const existing = new Map(
        this.store
          .find<StoredRemoteMessage>("remoteMessages", "groupId", record.id)
          .map((message) => [message.hostMessageId, message]),
      );
      this.store.transaction(() => {
        for (const message of incoming) {
          if (!message || !message.hostMessageId) continue;
          const id = messageRecordId(record.id, message.hostMessageId);
          const prior = existing.get(message.hostMessageId);
          const clean: RemoteCachedMessage = { ...message };
          delete clean.pending;
          delete clean.outboxStatus;
          delete clean.outboxId;
          delete clean.notice;
          const seq = Math.max(message.seq ?? 0, prior?.seq ?? 0);
          const next: StoredRemoteMessage = {
            ...clean,
            id,
            groupId: record.id,
            seq,
            ...(prior?.notice ? { notice: prior.notice } : {}),
          };
          if (prior && sameMessageBody(prior, next)) continue;
          this.store.put("remoteMessages", next);
          existing.set(message.hostMessageId, next);
        }
      });
    }
    const current = this.store.get<RemoteGroupRecord>("remoteGroups", record.id) ?? record;
    let localMax = 0;
    for (const message of this.store.find<StoredRemoteMessage>("remoteMessages", "groupId", record.id)) {
      if (typeof message.seq === "number" && message.seq > localMax) localMax = message.seq;
    }
    const cursor = Math.max(current.cursor ?? 0, updates.cursor ?? 0, localMax);
    const nextRecord: RemoteGroupRecord = {
      ...current,
      cursor,
      online: true,
      lastError: undefined,
      lastSyncedAt: this.now(),
      updatedAt: this.now(),
    };
    if (updates.hasOlder !== undefined) nextRecord.hasOlder = updates.hasOlder;
    this.store.put("remoteGroups", nextRecord);
  }

  /** Fetch the page right before the oldest cached message. */
  async loadOlder(id: string): Promise<{ messages: RemoteCachedMessage[]; hasOlder: boolean }> {
    const record = this.get(id);
    const cached = this.cachedMessages(id);
    if (record.hasOlder === false) return { messages: [], hasOlder: false };
    if (!cached.length) return { messages: [], hasOlder: record.hasOlder === true };
    const oldest = cached[0]!.seq;
    const groupPath = `/remote/groups/${encodeURIComponent(record.groupId)}`;
    const page = await this.request<{ messages: RemoteCachedMessage[]; hasMore: boolean }>(
      record,
      "GET",
      `${groupPath}/messages?before=${oldest}&limit=${REMOTE_OLDER_PAGE_SIZE}`,
    );
    const hasOlder = page.hasMore === true;
    this.mergeMessages(record, page.messages ?? [], { hasOlder });
    return { messages: page.messages ?? [], hasOlder };
  }

  /** Mark everything up to `seq` as read on this device (never reported to the host). */
  markRead(id: string, seq: number): RemoteGroupRecord {
    const record = this.get(id);
    const nextSeq = Math.max(0, Math.trunc(seq));
    if ((record.lastReadSeq ?? 0) >= nextSeq) return record;
    return this.store.put("remoteGroups", {
      ...record,
      lastReadSeq: nextSeq,
      updatedAt: this.now(),
    });
  }

  /** Retry a failed outbox message (moves it back to pending and tries right away). */
  async retryOutbox(id: string, itemId: string): Promise<void> {
    const record = this.get(id);
    if (record.state && record.state !== "active")
      throw new RemoteClientError(400, "group-inactive", "这个群已不可用");
    const item = this.store.get<RemoteOutboxRecord>("remoteOutbox", itemId);
    if (!item || item.groupId !== id)
      throw new RemoteClientError(404, "outbox-missing", "消息不存在");
    if (item.status !== "failed")
      throw new RemoteClientError(400, "outbox-pending", "消息正在发送");
    this.store.put(
      "remoteOutbox",
      { ...item, status: "pending" } satisfies RemoteOutboxRecord,
      "remoteOutbox.changed",
    );
    this.backoffMs.delete(id);
    this.nextAttemptAt.delete(id);
    await this.flushOutboxOnly(id);
  }

  /** Drop a failed outbox message from this device. */
  deleteOutbox(id: string, itemId: string): void {
    this.get(id);
    const item = this.store.get<RemoteOutboxRecord>("remoteOutbox", itemId);
    if (!item || item.groupId !== id)
      throw new RemoteClientError(404, "outbox-missing", "消息不存在");
    if (item.status === "pending")
      throw new RemoteClientError(400, "outbox-pending", "消息正在发送，暂时不能删除");
    this.store.remove("remoteOutbox", item.id);
  }

  private async flushOutbox(record: RemoteGroupRecord): Promise<RemoteGroupRecord> {
    const pending = this.outbox(record.id);
    if (!pending.length) return record;
    const groupPath = `/remote/groups/${encodeURIComponent(record.groupId)}`;
    for (const item of pending) {
      try {
        const result = await this.request<{
          message: RemoteCachedMessage;
          notice?: string;
        }>(record, "POST", `${groupPath}/messages`, {
          clientMsgId: item.clientMsgId,
          text: item.text,
        });
        if (result.message) {
          const stored: StoredRemoteMessage = {
            ...result.message,
            id: messageRecordId(record.id, result.message.hostMessageId),
            groupId: record.id,
            ...(result.notice ? { notice: result.notice } : {}),
          };
          this.store.put("remoteMessages", stored);
        }
        this.store.remove("remoteOutbox", item.id);
      } catch (error) {
        if (error instanceof RemoteClientError && error.status >= 400 && error.status < 500) {
          // Permanently refused (too long, no longer a member, ...): keep it visible as failed.
          this.store.put("remoteOutbox", { ...item, status: "failed" } satisfies RemoteOutboxRecord, "remoteOutbox.changed");
          if (error.code === "member-removed" || error.code === "group-disbanded" || error.status === 401)
            throw error;
          continue;
        }
        throw error;
      }
    }
    return record;
  }

  private handleSyncError(record: RemoteGroupRecord, error: unknown): void {
    const now = this.now();
    const current = this.store.get<RemoteGroupRecord>("remoteGroups", record.id) ?? record;
    if (error instanceof RemoteClientError) {
      if (error.code === "member-removed" || (error.status === 401 && error.code === "member-removed")) {
        this.closeStream(record.id);
        this.store.put("remoteGroups", {
          ...current,
          state: "removed",
          online: false,
          lastError: "你已被移出该群",
          updatedAt: now,
        });
        return;
      }
      if (error.code === "group-disbanded" || error.status === 404) {
        this.closeStream(record.id);
        this.store.put("remoteGroups", {
          ...current,
          state: "disbanded",
          online: false,
          lastError: error.code === "group-disbanded" ? "群主已解散该群" : error.message,
          updatedAt: now,
        });
        return;
      }
      if (error.status === 401) {
        this.store.put("remoteGroups", {
          ...current,
          online: false,
          lastError: "身份验证失败，请重新加入该群",
          updatedAt: now,
        });
        this.scheduleBackoff(record.id);
        return;
      }
      if (error.status === 0) {
        this.store.put("remoteGroups", {
          ...current,
          online: false,
          lastError: "群主当前离线，你的消息会在对方上线后补发",
          updatedAt: now,
        });
        this.scheduleBackoff(record.id);
        return;
      }
      this.store.put("remoteGroups", {
        ...current,
        online: false,
        lastError: error.message,
        updatedAt: now,
      });
      this.scheduleBackoff(record.id);
      return;
    }
    this.store.put("remoteGroups", {
      ...current,
      online: false,
      lastError: "群主当前离线，你的消息会在对方上线后补发",
      updatedAt: now,
    });
    this.scheduleBackoff(record.id);
  }

  private scheduleBackoff(id: string): void {
    const previous = this.backoffMs.get(id) ?? REMOTE_BACKOFF_MIN_MS / 2;
    const delay = Math.min(REMOTE_BACKOFF_MAX_MS, Math.max(REMOTE_BACKOFF_MIN_MS, previous * 2));
    this.backoffMs.set(id, delay);
    this.nextAttemptAt.set(id, this.now() + delay);
  }

  // ---- files -------------------------------------------------------------

  async downloadFile(id: string, fileId: string): Promise<{ path: string; name: string; mediaType: string }> {
    const record = this.get(id);
    const pathWithQuery = `/remote/groups/${encodeURIComponent(record.groupId)}/files/${encodeURIComponent(fileId)}`;
    const timestamp = String(this.now());
    const signature = this.identity.sign(signedRequestMessage("GET", pathWithQuery, timestamp, ""));
    let response: Response;
    try {
      response = await this.fetchImpl(`${record.hostOrigin}${pathWithQuery}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${record.memberToken}`,
          "x-device-key": this.identity.publicKey,
          "x-timestamp": timestamp,
          "x-signature": signature,
        },
        signal: AbortSignal.timeout(60_000),
        redirect: "error",
      });
    } catch (error) {
      throw new RemoteClientError(0, "network", `无法连接到群主：${String(error)}`);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = `文件下载失败（${response.status}）`;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? message;
      } catch {
        // keep default message
      }
      throw new RemoteClientError(response.status, "file", message);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const name = safeFileName(match ? decodeURIComponent(match[1]!) : `${fileId}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    const dir = join(this.root, "remote-files", record.id, fileId);
    await mkdir(dir, { recursive: true });
    const target = join(dir, name);
    await writeFile(target, bytes, { mode: 0o600 });
    const mediaType = response.headers.get("content-type") ?? "application/octet-stream";
    return { path: target, name, mediaType: `${mediaType};sha256=${digest}` };
  }
}
