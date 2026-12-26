// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelCard } from "../../lib/local-bot-channels";

const api = vi.hoisted(() => ({ cards: vi.fn() }));

vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => true,
  localConnection: async () => ({ origin: "http://127.0.0.1:1", token: "token" }),
}));

vi.mock("../../lib/local-bot-channels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/local-bot-channels")>();
  return { ...actual, botChannelsApi: api };
});

vi.mock("../../components/IconTooltip", () => ({
  IconTooltip: ({ label, children }: { label: string; children: ReactNode }) => (
    <span data-tooltip={label}>{children}</span>
  ),
}));

import { ChannelBadges, badgeDotClass, badgeLabel } from "./channel-badges";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.cards.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  client?.clear();
  client = null;
});

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(props: { botId?: string; onOpen?: () => void }) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client!}>
        <ChannelBadges {...props} />
      </QueryClientProvider>,
    );
  });
  await flush(30);
}

const q = (selector: string) => container!.querySelector(selector);
const all = (selector: string) => [...container!.querySelectorAll(selector)];

describe("ChannelBadges", () => {
  it("renders nothing when the bot has no configured channels", async () => {
    api.cards.mockResolvedValue({
      cards: [
        { channel: "feishu", status: "disconnected" },
        { channel: "wecom", status: "disconnected" },
        { channel: "openclaw-weixin", status: "disconnected" },
        { channel: "qqbot", status: "disconnected" },
      ] satisfies ChannelCard[],
    });
    await mount({ botId: "bot-1" });
    expect(q('[data-testid="channel-badges"]')).toBeNull();
  });

  it("renders nothing without a bot id", async () => {
    await mount({});
    expect(api.cards).not.toHaveBeenCalled();
    expect(q('[data-testid="channel-badges"]')).toBeNull();
  });

  it("shows only configured channels, in fixed order, with labels and dots", async () => {
    api.cards.mockResolvedValue({
      cards: [
        { channel: "qqbot", status: "disconnected" },
        { channel: "openclaw-weixin", status: "connected", running: false },
        { channel: "wecom", status: "connected", running: true },
        { channel: "feishu", status: "connected", running: true, lastActivityAt: Date.now() },
      ] satisfies ChannelCard[],
    });
    const onOpen = vi.fn();
    await mount({ botId: "bot-1", onOpen });
    const badges = all('button[data-testid^="channel-badge-"]').map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(badges).toEqual([
      "channel-badge-feishu",
      "channel-badge-wecom",
      "channel-badge-openclaw-weixin",
    ]);
    const feishu = q('[data-testid="channel-badge-feishu"]')!;
    expect(feishu.getAttribute("aria-label")).toBe("飞书 · 在线");
    expect(feishu.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toBe("飞书 · 在线");
    expect(q('[data-testid="channel-badge-dot-feishu"]')?.className).toContain("bg-emerald-500");
    expect(q('[data-testid="channel-badge-dot-wecom"]')?.className).toContain("bg-emerald-500");
    const weixin = q('[data-testid="channel-badge-openclaw-weixin"]')!;
    expect(weixin.getAttribute("aria-label")).toBe("个人微信 · 离线（仅私聊）");
    expect(q('[data-testid="channel-badge-dot-openclaw-weixin"]')?.className).toContain("bg-amber-500");

    await act(async () => {
      (feishu as HTMLButtonElement).click();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("labels errors in red with their reason", async () => {
    api.cards.mockResolvedValue({
      cards: [
        { channel: "feishu", status: "error", error: "App Secret 不正确" },
      ] satisfies ChannelCard[],
    });
    await mount({ botId: "bot-1" });
    const feishu = q('[data-testid="channel-badge-feishu"]')!;
    expect(feishu.getAttribute("aria-label")).toBe("飞书 · 异常：App Secret 不正确");
    expect(q('[data-testid="channel-badge-dot-feishu"]')?.className).toContain("bg-red-500");
  });

  it("maps states to badge labels and dots", () => {
    expect(badgeLabel({ channel: "feishu", status: "connected", running: true })).toBe("飞书 · 在线");
    expect(badgeLabel({ channel: "openclaw-weixin", status: "connected", running: true })).toBe(
      "个人微信 · 在线（仅私聊）",
    );
    expect(badgeLabel({ channel: "qqbot", status: "connected", running: undefined })).toBe(
      "QQ 机器人 · 已连接",
    );
    expect(badgeDotClass({ channel: "qqbot", status: "connected", running: undefined })).toBe(
      "bg-amber-500",
    );
    expect(badgeDotClass({ channel: "qqbot", status: "error", error: "x" })).toBe("bg-red-500");
    expect(badgeDotClass({ channel: "qqbot", status: "connected", running: false })).toBe(
      "bg-amber-500",
    );
    expect(badgeDotClass({ channel: "qqbot", status: "connected", running: true })).toBe(
      "bg-emerald-500",
    );
  });
});
