import { localConnection } from "./local-workbench";

export const CHANNEL_IDS = ["feishu", "wecom", "openclaw-weixin", "qqbot"] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
export type ChannelStatus = "disconnected" | "connected" | "error";

export type ChannelCard = {
  channel: ChannelId;
  status: ChannelStatus;
  running?: boolean;
  lastActivityAt?: number;
  error?: string;
  owner?: { confirmed: boolean; how?: "scan" | "code" | "config"; senderName?: string };
};

export type ChannelLoginStart = { qrDataUrl: string; expiresAt: number };
export type ChannelLoginWait = {
  status: "pending" | "done" | "expired" | "error";
  error?: string;
  qrDataUrl?: string;
};

export const CHANNEL_LABELS: Record<ChannelId, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  "openclaw-weixin": "个人微信",
  qqbot: "QQ 机器人",
};

export const CHANNEL_DESCRIPTIONS: Record<ChannelId, string> = {
  feishu: "在飞书里私聊我，或拉我进群 @ 我",
  wecom: "在企业微信里和智能机器人对话",
  "openclaw-weixin": "在微信里私聊我（仅私聊）",
  qqbot: "在 QQ 里私聊我，或在群里 @ 我",
};

export const CHANNEL_SCAN_HINTS: Partial<Record<ChannelId, string>> = {
  feishu: "用飞书 App 扫码，按提示完成授权",
  "openclaw-weixin": "用微信扫码，按提示完成连接",
  qqbot: "用手机 QQ 扫码，按提示完成绑定",
};

export const CHANNEL_PRIVATE_ONLY: ReadonlySet<ChannelId> = new Set(["openclaw-weixin"]);

export const botChannelsQueryKey = (botId: string) => ["bot-channels", botId] as const;

type RequestInitBody = { method?: "GET" | "POST"; body?: unknown };

async function channelRequest<T>(path: string, init?: RequestInitBody): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const response = await fetch(`${connection.origin}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (!response.ok) {
    const message =
      value && typeof value === "object" && typeof (value as { error?: unknown }).error === "string"
        ? (value as { error: string }).error
        : `请求失败（${response.status}）`;
    throw new Error(message);
  }
  return value as T;
}

export const botChannelsApi = {
  cards: (botId: string) =>
    channelRequest<{ cards: ChannelCard[] }>(`/api/bot-channels?botId=${encodeURIComponent(botId)}`),
  loginStart: (botId: string, channel: ChannelId) =>
    channelRequest<ChannelLoginStart>("/api/bot-channels/login/start", {
      method: "POST",
      body: { botId, channel },
    }),
  loginWait: (botId: string, channel: ChannelId, sessionKey?: string) =>
    channelRequest<ChannelLoginWait>("/api/bot-channels/login/wait", {
      method: "POST",
      body: { botId, channel, ...(sessionKey ? { sessionKey } : {}) },
    }),
  connect: (botId: string, channel: ChannelId, fields: Record<string, string>) =>
    channelRequest<{ ok: true }>("/api/bot-channels/connect", {
      method: "POST",
      body: { botId, channel, fields },
    }),
  disconnect: (botId: string, channel: ChannelId) =>
    channelRequest<{ ok: true }>("/api/bot-channels/disconnect", {
      method: "POST",
      body: { botId, channel },
    }),
  retry: (botId: string, channel: ChannelId) =>
    channelRequest<{ ok: true }>("/api/bot-channels/retry", {
      method: "POST",
      body: { botId, channel },
    }),
  ownerCode: (botId: string, channel: ChannelId) =>
    channelRequest<{ code: string; expiresAt: number }>("/api/bot-channels/owner-code", {
      method: "POST",
      body: { botId, channel },
    }),
  ownerStatus: (botId: string, channel: ChannelId) =>
    channelRequest<{ confirmed: boolean; decidedAt?: number; how?: "scan" | "code" | "config" }>(
      `/api/bot-channels/owner-status?botId=${encodeURIComponent(botId)}&channel=${encodeURIComponent(channel)}`,
    ),
};

/** Short Chinese relative time for "最近活跃"; never guesses when the time is absent. */
export function relativeActivity(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** The one-line status text on a channel card (and its badge tooltip). */
export function channelStatusText(card: ChannelCard | undefined, now = Date.now()): string {
  if (!card || card.status === "disconnected") return "未连接";
  if (card.status === "error") return `连接异常：${card.error ?? "未知原因"}`;
  const activity = card.lastActivityAt ? ` · 最近活跃 ${relativeActivity(card.lastActivityAt, now)}` : "";
  if (card.running === true) return `已连接 · 在线${activity}`;
  if (card.running === false) return `已连接 · 离线${activity}`;
  return `已连接${activity}`;
}
