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

export const REMOTE_POLL_INTERVAL_MS = 2000;
export const REMOTE_BACKOFF_MIN_MS = 1000;
export const REMOTE_BACKOFF_MAX_MS = 30_000;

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
  pollMs?: number;
  /** Disable the background timer (tests drive syncAll() directly). */
  autoStart?: boolean;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type StoredRemoteMessage = RemoteCachedMessage & { id: string };

function messageRecordId(groupRecordId: string, hostMessageId: string): string {
  return `${groupRecordId}:${hostMessageId}`;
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
  private readonly pollMs: number;
  private readonly log: (line: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Set<string>();
  private readonly streams = new Map<string, AbortController>();
  private readonly streamTimers = new Map<string, NodeJS.Timeout>();
  private readonly nextAttemptAt = new Map<string, number>();
  private readonly backoffMs = new Map<string, number>();
  private stopped = false;

  constructor(options: RemoteClientOptions) {
    this.store = options.store;
    this.root = options.root;
    this.identity = options.identity;
    this.pollMs = options.pollMs ?? REMOTE_POLL_INTERVAL_MS;
    this.log = options.log ?? (() => undefined);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.syncAll().catch((error: unknown) => this.log(`remote sync failed: ${String(error)}`));
    }, this.pollMs);
    this.timer.unref?.();
    for (const group of this.store.list<RemoteGroupRecord>("remoteGroups", -1)) {
      if ((group.state ?? "active") === "active") this.openStream(group.id);
    }
    void this.syncAll().catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const id of [...this.streams.keys(), ...this.streamTimers.keys()]) this.closeStream(id);
  }

  /** Live message stream so a host reply shows up without waiting for the next poll. */
  private closeStream(id: string): void {
    const controller = this.streams.get(id);
    this.streams.delete(id);
    controller?.abort();
    const timer = this.streamTimers.get(id);
    if (timer) clearTimeout(timer);
    this.streamTimers.delete(id);
  }

  private openStream(id: string): void {
    if (this.stopped || !this.timer || this.streams.has(id)) return;
    const record = this.store.get<RemoteGroupRecord>("remoteGroups", id);
    if (!record || (record.state && record.state !== "active")) return;
    const controller = new AbortController();
    this.streams.set(id, controller);
    void this.runStream(id, record, controller).finally(() => {
      if (this.streams.get(id) !== controller) return;
      this.streams.delete(id);
      if (this.stopped || controller.signal.aborted) return;
      const fresh = this.store.get<RemoteGroupRecord>("remoteGroups", id);
      if (!fresh || (fresh.state && fresh.state !== "active")) return;
      const timer = setTimeout(() => {
        this.streamTimers.delete(id);
        this.openStream(id);
      }, 1000);
      timer.unref?.();
      this.streamTimers.set(id, timer);
    });
  }

  private async runStream(
    id: string,
    record: RemoteGroupRecord,
    controller: AbortController,
  ): Promise<void> {
    const pathWithQuery = `/remote/groups/${encodeURIComponent(record.groupId)}/events`;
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
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          this.handleStreamBlock(id, block);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Network drop or abort: openStream's finally reconnects while the group is active.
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
      this.upsertMessage(record, payload as RemoteCachedMessage);
      return;
    }
    if (event === "snapshot") {
      const messages = (payload as { messages?: RemoteCachedMessage[] }).messages;
      if (Array.isArray(messages)) void this.applySnapshot(record, messages);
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

  private upsertMessage(record: RemoteGroupRecord, message: RemoteCachedMessage): void {
    const id = messageRecordId(record.id, message.hostMessageId);
    const prior = this.store.get<StoredRemoteMessage>("remoteMessages", id);
    this.store.put("remoteMessages", {
      ...message,
      id,
      groupId: record.id,
      ...(prior?.notice ? { notice: prior.notice } : {}),
    });
  }

  list(): (RemoteGroupRecord & { pendingCount: number; lastMessage?: RemoteCachedMessage })[] {
    const groups = this.store
      .list<RemoteGroupRecord>("remoteGroups", -1)
      .sort((a, b) => b.joinedAt - a.joinedAt);
    return groups.map((group) => {
      const pendingCount = this.outbox(group.id).length;
      const cached = this.cachedMessages(group.id);
      return {
        ...group,
        pendingCount,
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
    const pending = this.outbox(groupId)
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
        pending: true,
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
    if (this.timer) this.openStream(record.id);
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
      const source = await this.request<{ messages: RemoteCachedMessage[]; cursor: number }>(
        record,
        "GET",
        `${groupPath}/messages?tail=200`,
      );
      const info = await this.request<{ group: RemoteGroupInfo; cursor: number }>(
        record,
        "GET",
        groupPath,
      );
      await this.applySnapshot(record, source.messages ?? []);
      let latest = this.applyGroupInfo(
        this.store.get<RemoteGroupRecord>("remoteGroups", id) ?? record,
        info.group,
      );
      latest = await this.flushOutbox(latest);
      this.store.put("remoteGroups", {
        ...latest,
        state: "active",
        online: true,
        lastError: undefined,
        lastSyncedAt: this.now(),
        cursor: source.cursor,
        updatedAt: this.now(),
      });
      this.backoffMs.delete(id);
      this.nextAttemptAt.delete(id);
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

  private async applySnapshot(
    record: RemoteGroupRecord,
    incoming: RemoteCachedMessage[],
  ): Promise<void> {
    const existing = this.store.find<StoredRemoteMessage>("remoteMessages", "groupId", record.id);
    const existingById = new Map(existing.map((message) => [message.hostMessageId, message]));
    const incomingIds = new Set<string>();
    this.store.transaction(() => {
      for (const message of incoming) {
        incomingIds.add(message.hostMessageId);
        const id = messageRecordId(record.id, message.hostMessageId);
        const prior = existingById.get(message.hostMessageId);
        const next: StoredRemoteMessage = {
          ...message,
          id,
          groupId: record.id,
          ...(prior?.notice ? { notice: prior.notice } : {}),
        };
        if (!prior || JSON.stringify({ ...prior, id: undefined }) !== JSON.stringify({ ...next, id: undefined })) {
          this.store.put("remoteMessages", next);
        }
      }
      for (const prior of existing) {
        if (!incomingIds.has(prior.hostMessageId)) this.store.remove("remoteMessages", prior.id);
      }
    });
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
