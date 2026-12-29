import { randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";

/**
 * Who counts as "me" on a chat channel.
 *
 * OpenClaw only treats a channel sender as the owner when their id is listed in
 * `commands.ownerAllowFrom`. The owner is learned once per account, never by interrupting
 * strangers:
 * - a channel QR login that returns the scanner's account id (飞书) records it directly;
 * - otherwise the owner opens the channel card on this computer, gets a 6-digit bind code
 *   and sends `/bindowner <code>` from their own chat account once.
 * Everyone else stays on the external tier silently (fail closed).
 */

const LOCAL_CHANNELS = new Set(["", "webchat", "desktop", "local"]);
const BIND_CODE_TTL_MS = 10 * 60_000;
const BIND_CODE_MAX_ATTEMPTS = 5;

type OwnerHow = "scan" | "code";

type StoredOwner = {
  role: "owner";
  channel: string;
  senderId: string;
  senderName?: string;
  how?: OwnerHow;
  decidedAt: number;
};

export type ChannelOwner = {
  confirmed: true;
  /** scan = recorded from the QR login, code = sent /bindowner from the chat, config = already in the kernel list. */
  how: OwnerHow | "config";
  senderId?: string;
  senderName?: string;
  decidedAt?: number;
};

type DecisionFile = {
  decisions?: Record<string, StoredOwner>;
};

type BindCode = {
  code: string;
  expiresAt: number;
  attempts: number;
};

type KernelConfigSnapshot = {
  hash: string;
  config?: {
    commands?: { ownerAllowFrom?: unknown };
    [key: string]: unknown;
  };
};

function normalizeChannel(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function normalizeSender(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function ownerKey(channel: string, senderId: string): string {
  return `${channel}:${senderId}`;
}

export class ChannelOwners {
  private readonly service: Pick<WorkbenchService, "store" | "kernel">;
  private readonly dataRoot: string | undefined;
  private readonly bindCodes = new Map<string, BindCode>();
  private cache: Record<string, StoredOwner> | undefined;

  constructor(options: { service: Pick<WorkbenchService, "store" | "kernel">; dataRoot?: string }) {
    this.service = options.service;
    this.dataRoot = options.dataRoot;
  }

  private decisionsPath(): string | null {
    return this.dataRoot ? join(this.dataRoot, "channel-owner-decisions.json") : null;
  }

  private async loadDecisions(): Promise<Record<string, StoredOwner>> {
    if (this.cache) return this.cache;
    const path = this.decisionsPath();
    if (!path) {
      this.cache = {};
      return this.cache;
    }
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as DecisionFile;
      const decisions: Record<string, StoredOwner> = {};
      if (parsed?.decisions && typeof parsed.decisions === "object") {
        for (const [key, value] of Object.entries(parsed.decisions)) {
          if (!value || typeof value !== "object") continue;
          if (value.role !== "owner") continue;
          decisions[key] = value;
        }
      }
      this.cache = decisions;
      return decisions;
    } catch {
      this.cache = {};
      return this.cache;
    }
  }

  private async rememberOwner(
    channel: string,
    senderId: string,
    senderName: string | undefined,
    how: OwnerHow,
  ): Promise<void> {
    const decisions = await this.loadDecisions();
    // One channel has one owner: a new binding replaces whoever was there before.
    for (const [key, entry] of Object.entries(decisions)) {
      if (entry.channel === channel && key !== ownerKey(channel, senderId)) delete decisions[key];
    }
    decisions[ownerKey(channel, senderId)] = {
      role: "owner",
      channel,
      senderId,
      ...(senderName ? { senderName } : {}),
      how,
      decidedAt: Date.now(),
    };
    const path = this.decisionsPath();
    if (!path) return;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, `${JSON.stringify({ decisions }, null, 2)}\n`, { mode: 0o600 });
    } catch {
      // A failed write only means the owner may be asked to bind again after a restart.
    }
  }

  /** The owner remembered for this channel, including entries listed in the kernel config. */
  async ownerInfo(channel: string): Promise<ChannelOwner | undefined> {
    const normalizedChannel = normalizeChannel(channel);
    if (!normalizedChannel || LOCAL_CHANNELS.has(normalizedChannel)) return undefined;
    const prefix = `${normalizedChannel}:`;
    const decisions = await this.loadDecisions();
    const remembered = Object.values(decisions).find(
      (entry) => entry.channel === normalizedChannel,
    );
    if (remembered) {
      return {
        confirmed: true,
        how: remembered.how === "scan" ? "scan" : "code",
        ...(remembered.senderId ? { senderId: remembered.senderId } : {}),
        ...(remembered.senderName ? { senderName: remembered.senderName } : {}),
        decidedAt: remembered.decidedAt,
      };
    }
    const listed = (await this.ownerAllowList()).find((entry) => entry.startsWith(prefix));
    if (!listed) return undefined;
    return {
      confirmed: true,
      how: "config",
      senderId: listed.slice(prefix.length),
    };
  }

  /** Whether this sender was already confirmed as the owner at this computer. */
  async isConfirmedOwner(channel: string, senderId: string): Promise<boolean> {
    const normalizedChannel = normalizeChannel(channel);
    const normalizedSender = normalizeSender(senderId);
    if (!normalizedChannel || !normalizedSender) return false;
    const decisions = await this.loadDecisions();
    return decisions[ownerKey(normalizedChannel, normalizedSender)]?.role === "owner";
  }

  private async ownerAllowList(): Promise<string[]> {
    try {
      const snapshot = await this.service.kernel.request<KernelConfigSnapshot>("config.get", {});
      const list = snapshot?.config?.commands?.ownerAllowFrom;
      return Array.isArray(list)
        ? list.filter((entry): entry is string => typeof entry === "string")
        : [];
    } catch {
      return [];
    }
  }

  private async addToOwnerList(channel: string, senderId: string): Promise<void> {
    const entry = ownerKey(channel, senderId);
    const prefix = `${channel}:`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const snapshot = await this.service.kernel.request<KernelConfigSnapshot>("config.get", {});
        const current = Array.isArray(snapshot?.config?.commands?.ownerAllowFrom)
          ? (snapshot.config.commands.ownerAllowFrom as unknown[]).filter(
              (item): item is string => typeof item === "string",
            )
          : [];
        // One channel has one owner: drop the channel's old account before adding this one.
        const existing = current.filter((item) => item === entry || !item.startsWith(prefix));
        if (existing.length === current.length && existing.includes(entry)) return;
        const commands = {
          ...(snapshot?.config?.commands ?? {}),
          ownerAllowFrom: [...existing.filter((item) => item !== entry), entry],
        };
        await this.service.kernel.request(
          "config.patch",
          {
            baseHash: snapshot.hash,
            raw: JSON.stringify({ commands }),
            response: "summary",
          },
          { timeoutMs: 10_000 },
        );
        return;
      } catch {
        // The kernel may be rewriting its config (channel reload); retry with a fresh snapshot.
      }
    }
  }

  /**
   * Record a known owner account: keep the local decision and add it to the kernel's owner
   * list so the kernel itself treats this sender as the owner on every turn.
   */
  async recordOwner(
    channel: string,
    senderId: string,
    senderName?: string,
    how: OwnerHow = "code",
  ): Promise<boolean> {
    const normalizedChannel = normalizeChannel(channel);
    const normalizedSender = normalizeSender(senderId);
    if (!normalizedChannel || LOCAL_CHANNELS.has(normalizedChannel) || !normalizedSender)
      return false;
    await this.addToOwnerList(normalizedChannel, normalizedSender);
    await this.rememberOwner(
      normalizedChannel,
      normalizedSender,
      typeof senderName === "string" && senderName.trim() ? senderName.trim() : undefined,
      how,
    );
    return true;
  }

  /** Create (or replace) the one-time bind code the desktop shows for a channel. */
  createBindCode(channel: string): { code: string; expiresAt: number } {
    const normalizedChannel = normalizeChannel(channel);
    if (!normalizedChannel || LOCAL_CHANNELS.has(normalizedChannel))
      throw new Error("不支持的渠道");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = Date.now() + BIND_CODE_TTL_MS;
    this.bindCodes.set(normalizedChannel, { code, expiresAt, attempts: 0 });
    return { code, expiresAt };
  }

  /** Complete the one-time bind command sent from a chat account. */
  async bindWithCode(
    channel: string,
    senderId: string,
    code: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const normalizedChannel = normalizeChannel(channel);
    const normalizedSender = normalizeSender(senderId);
    const normalizedCode = typeof code === "string" ? code.trim() : "";
    if (!normalizedChannel || !normalizedSender)
      return { ok: false, error: "无法识别当前聊天账号，请在私聊里发送绑定码。" };
    const active = this.bindCodes.get(normalizedChannel);
    if (!active || active.expiresAt <= Date.now()) {
      this.bindCodes.delete(normalizedChannel);
      return { ok: false, error: "绑定码已过期，请在电脑端重新获取。" };
    }
    if (active.code !== normalizedCode) {
      active.attempts += 1;
      if (active.attempts >= BIND_CODE_MAX_ATTEMPTS) {
        this.bindCodes.delete(normalizedChannel);
        return { ok: false, error: "绑定码错误次数过多，请在电脑端重新获取。" };
      }
      return { ok: false, error: "绑定码不正确，请检查后重试。" };
    }
    this.bindCodes.delete(normalizedChannel);
    await this.recordOwner(normalizedChannel, normalizedSender, undefined, "code");
    return { ok: true };
  }
}
