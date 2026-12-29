// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelCard } from "../lib/local-bot-channels";

const api = vi.hoisted(() => ({
  cards: vi.fn(),
  loginStart: vi.fn(),
  loginWait: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  retry: vi.fn(),
  ownerCode: vi.fn(),
  ownerStatus: vi.fn(),
}));

vi.mock("../lib/local-workbench", () => ({
  localConnected: () => true,
  localConnection: async () => ({ origin: "http://127.0.0.1:1", token: "token" }),
}));

vi.mock("../lib/local-bot-channels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/local-bot-channels")>();
  return { ...actual, botChannelsApi: api };
});

vi.mock("@livingbot/ui-web", () => ({
  Button: ({ variant: _variant, size: _size, ...props }: ComponentProps<"button"> & {
    variant?: string;
    size?: string;
  }) => <button type="button" {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Spinner: (props: ComponentProps<"span">) => <span {...props} />,
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children, className: _className }: { children?: ReactNode; className?: string }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
}));

import { BotChannelsSection } from "./BotChannelsSection";

const allDisconnected: ChannelCard[] = [
  { channel: "feishu", status: "disconnected" },
  { channel: "wecom", status: "disconnected" },
  { channel: "openclaw-weixin", status: "disconnected" },
  { channel: "qqbot", status: "disconnected" },
];

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.cards.mockReset();
  api.loginStart.mockReset();
  api.loginWait.mockReset();
  api.connect.mockReset();
  api.disconnect.mockReset();
  api.retry.mockReset();
  api.ownerCode.mockReset();
  api.ownerStatus.mockReset();
  api.ownerStatus.mockResolvedValue({ confirmed: false });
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

async function waitFor(check: () => boolean, timeout = 2500) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (check()) return;
    await flush(25);
  }
  throw new Error("condition not met in time");
}

async function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client!}>
        <BotChannelsSection botId="bot-1" />
      </QueryClientProvider>,
    );
  });
  await flush(30);
  return container;
}

const q = (selector: string) => container!.querySelector(selector);
const all = (selector: string) => [...container!.querySelectorAll(selector)];

describe("BotChannelsSection", () => {
  it("shows four channel cards in fixed order with status lines", async () => {
    api.cards.mockResolvedValue({ cards: allDisconnected });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-feishu"]')));
    const ids = all('[data-testid^="channel-card-"]').map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(ids).toEqual([
      "channel-card-feishu",
      "channel-card-wecom",
      "channel-card-openclaw-weixin",
      "channel-card-qqbot",
    ]);
    expect(q('[data-testid="channel-status-feishu"]')?.textContent).toContain("未连接");
    expect(q('[data-testid="channel-card-openclaw-weixin"]')?.textContent).toContain("仅私聊");
    expect(all('[data-testid^="channel-card-"] button').map((b) => b.textContent)).toEqual([
      "连接",
      "连接",
      "连接",
      "连接",
    ]);
  });

  it("renders online, offline and error states with the right actions", async () => {
    const now = Date.now();
    api.cards.mockResolvedValue({
      cards: [
        { channel: "feishu", status: "connected", running: true, lastActivityAt: now - 3 * 60_000 },
        { channel: "wecom", status: "connected", running: false },
        { channel: "openclaw-weixin", status: "error", error: "登录已失效" },
        { channel: "qqbot", status: "connected", running: true },
      ],
    });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-feishu"]')));
    expect(q('[data-testid="channel-status-feishu"]')?.textContent).toContain(
      "已连接 · 在线 · 最近活跃 3 分钟前",
    );
    expect(q('[data-testid="channel-status-wecom"]')?.textContent).toContain("已连接 · 离线");
    expect(q('[data-testid="channel-status-wecom"]')?.textContent).not.toContain("最近活跃");
    expect(q('[data-testid="channel-status-openclaw-weixin"]')?.textContent).toContain(
      "连接异常：登录已失效",
    );
    expect(q('[data-testid="channel-status-qqbot"]')?.textContent).toBe("已连接 · 在线");
    const weixinButtons = all('[data-testid="channel-card-openclaw-weixin"] button').map(
      (b) => b.textContent,
    );
    expect(weixinButtons).toEqual(["确认是我", "断开", "重试"]);
  });

  it("disconnects from a card and refreshes the list", async () => {
    api.cards
      .mockResolvedValueOnce({
        cards: [{ channel: "feishu", status: "connected", running: true }, ...allDisconnected.slice(1)],
      })
      .mockResolvedValue({ cards: allDisconnected });
    api.disconnect.mockResolvedValue({ ok: true });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-feishu"] button')));
    const disconnect = all('[data-testid="channel-card-feishu"] button').find(
      (b) => b.textContent === "断开",
    ) as HTMLButtonElement;
    expect(disconnect).toBeTruthy();
    await act(async () => disconnect.click());
    await flush(30);
    expect(api.disconnect).toHaveBeenCalledWith("bot-1", "feishu");
    await waitFor(() => q('[data-testid="channel-status-feishu"]')?.textContent?.includes("未连接") ?? false);
  });

  it("runs the QR flow: start, poll done, close and refresh", async () => {
    api.cards
      .mockResolvedValueOnce({ cards: allDisconnected })
      .mockResolvedValue({
        cards: [{ channel: "feishu", status: "connected", running: true }, ...allDisconnected.slice(1)],
      });
    api.loginStart.mockResolvedValue({ qrDataUrl: "data:image/png;base64,AAA", expiresAt: Date.now() + 60000 });
    api.loginWait.mockResolvedValue({ status: "done" });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-feishu"] button')));
    await act(async () => {
      (q('[data-testid="channel-card-feishu"] button') as HTMLButtonElement).click();
    });
    await flush(30);
    expect(api.loginStart).toHaveBeenCalledWith("bot-1", "feishu");
    expect(q('[data-testid="channel-qr"]')?.getAttribute("src")).toBe("data:image/png;base64,AAA");
    await waitFor(() => !q('[data-testid="channel-dialog"]'), 3000);
    expect(api.loginWait).toHaveBeenCalledWith("bot-1", "feishu", undefined);
    await waitFor(() => q('[data-testid="channel-status-feishu"]')?.textContent?.includes("在线") ?? false);
  });

  it("shows expired state and refreshes the QR code", async () => {
    api.cards.mockResolvedValue({ cards: allDisconnected });
    api.loginStart
      .mockResolvedValueOnce({ qrDataUrl: "data:image/png;base64,FIRST", expiresAt: Date.now() + 60000 })
      .mockResolvedValueOnce({ qrDataUrl: "data:image/png;base64,SECOND", expiresAt: Date.now() + 60000 });
    api.loginWait.mockResolvedValue({ status: "expired", error: "二维码已过期，请刷新后重试" });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-qqbot"] button')));
    await act(async () => {
      (q('[data-testid="channel-card-qqbot"] button') as HTMLButtonElement).click();
    });
    await waitFor(() => q('[data-testid="channel-qr"]')?.getAttribute("src") === "data:image/png;base64,FIRST");
    await waitFor(() => Boolean(q('[role="alert"]')), 3000);
    expect(q('[role="alert"]')?.textContent).toContain("二维码已过期");
    const refresh = all("button").find((b) => b.textContent === "刷新二维码") as HTMLButtonElement;
    expect(refresh).toBeTruthy();
    await act(async () => refresh.click());
    await waitFor(() => q('[data-testid="channel-qr"]')?.getAttribute("src") === "data:image/png;base64,SECOND");
    expect(api.loginStart).toHaveBeenCalledTimes(2);
  });

  it("connects Feishu with manual credentials and shows server errors inline", async () => {
    api.cards.mockResolvedValue({ cards: allDisconnected });
    api.loginStart.mockResolvedValue({ qrDataUrl: "data:image/png;base64,AAA", expiresAt: Date.now() + 60000 });
    api.loginWait.mockResolvedValue({ status: "pending" });
    api.connect
      .mockRejectedValueOnce(new Error("App ID 或 App Secret 不正确，请检查后重试"))
      .mockResolvedValueOnce({ ok: true });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-feishu"] button')));
    await act(async () => {
      (q('[data-testid="channel-card-feishu"] button') as HTMLButtonElement).click();
    });
    await waitFor(() => Boolean(q('[data-testid="channel-manual-toggle"]')));
    await act(async () => {
      (q('[data-testid="channel-manual-toggle"]') as HTMLButtonElement).click();
    });
    const appId = q('input[name="appId"]') as HTMLInputElement;
    const appSecret = q('input[name="appSecret"]') as HTMLInputElement;
    const setInput = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await setInput(appId, "cli_123");
    await setInput(appSecret, "secret_456");
    const form = q('[data-testid="channel-manual-form"]') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush(30);
    expect(api.connect).toHaveBeenCalledWith("bot-1", "feishu", {
      appId: "cli_123",
      appSecret: "secret_456",
    });
    expect(q('[role="alert"]')?.textContent).toContain("App ID 或 App Secret 不正确");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await waitFor(() => !q('[data-testid="channel-dialog"]'));
    expect(api.connect).toHaveBeenCalledTimes(2);
  });

  it("opens WeCom as a credential form without a QR step", async () => {
    api.cards.mockResolvedValue({ cards: allDisconnected });
    api.connect.mockResolvedValue({ ok: true });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-wecom"] button')));
    await act(async () => {
      (q('[data-testid="channel-card-wecom"] button') as HTMLButtonElement).click();
    });
    await flush(20);
    expect(api.loginStart).not.toHaveBeenCalled();
    expect(q('[data-testid="channel-manual-form"]')).not.toBeNull();
    expect(q('[data-testid="channel-qr"]')).toBeNull();
    expect(q('input[name="botId"]')).not.toBeNull();
    expect(q('input[name="secret"]')).not.toBeNull();
  });

  it("shows the owner state and a one-time confirm command for a channel", async () => {
    api.cards.mockResolvedValue({
      cards: [
        { channel: "openclaw-weixin", status: "connected", running: true, owner: { confirmed: false } },
        { channel: "feishu", status: "connected", running: true, owner: { confirmed: true, how: "scan" } },
        { channel: "wecom", status: "disconnected" },
        { channel: "qqbot", status: "disconnected" },
      ],
    });
    api.ownerCode.mockResolvedValue({ code: "482913", expiresAt: Date.now() + 600_000 });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-bind-openclaw-weixin"]')));
    expect(q('[data-testid="channel-owner-openclaw-weixin"]')?.textContent).toContain(
      "主人：未确认",
    );
    expect(q('[data-testid="channel-owner-feishu"]')?.textContent).toBe("主人：已确认");
    expect(q('[data-testid="channel-bind-feishu"]')?.textContent).toBe("换绑");
    expect(q('[data-testid="channel-bind-openclaw-weixin"]')?.textContent).toBe("确认是我");
    expect(q('[data-testid="channel-bind-wecom"]')).toBeNull();
    await act(async () => {
      (q('[data-testid="channel-bind-openclaw-weixin"]') as HTMLButtonElement).click();
    });
    await waitFor(() => Boolean(q('[data-testid="channel-bind-command"]')));
    expect(api.ownerCode).toHaveBeenCalledWith("bot-1", "openclaw-weixin");
    expect(q('[data-testid="channel-bind-command"]')?.textContent).toBe("/bindowner 482913");
    expect(q('[data-testid="channel-bind-dialog"]')?.textContent).toContain("个人微信");
    expect(q('[data-testid="channel-bind-dialog"]')?.textContent).toContain("让 Bot 认出你");
  });

  it("updates the settings page by itself once the owner sends the command", async () => {
    let ownerBound = false;
    const connectedCards = (confirmed: boolean) => ({
      cards: [
        {
          channel: "feishu" as const,
          status: "connected" as const,
          running: true,
          owner: confirmed ? { confirmed: true, how: "code" as const } : { confirmed: false },
        },
        ...allDisconnected.slice(1),
      ],
    });
    api.cards
      .mockResolvedValueOnce(connectedCards(false))
      .mockResolvedValue(connectedCards(true));
    api.ownerCode.mockResolvedValue({ code: "482913", expiresAt: Date.now() + 600_000 });
    api.ownerStatus.mockImplementation(async () =>
      ownerBound ? { confirmed: true, decidedAt: Date.now(), how: "code" } : { confirmed: false },
    );
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-bind-feishu"]')));
    await act(async () => {
      (q('[data-testid="channel-bind-feishu"]') as HTMLButtonElement).click();
    });
    await waitFor(() => Boolean(q('[data-testid="channel-bind-command"]')));
    // The owner sends /bindowner in the chat; the dialog notices and the card flips.
    ownerBound = true;
    await waitFor(() => Boolean(q('[data-testid="channel-bind-success"]')), 4000);
    expect(q('[data-testid="channel-bind-success"]')?.textContent).toContain("已确认");
    await waitFor(() => q('[data-testid="channel-owner-feishu"]')?.textContent === "主人：已确认", 3000);
    expect(api.cards.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("retries an error card", async () => {
    api.cards.mockResolvedValue({
      cards: [{ channel: "wecom", status: "error", error: "缺少绑定" }, ...allDisconnected.filter((c) => c.channel !== "wecom")],
    });
    api.retry.mockResolvedValue({ ok: true });
    await mount();
    await waitFor(() => Boolean(q('[data-testid="channel-card-wecom"] button')));
    const retry = all('[data-testid="channel-card-wecom"] button').find((b) => b.textContent === "重试") as HTMLButtonElement;
    await act(async () => retry.click());
    await flush(30);
    expect(api.retry).toHaveBeenCalledWith("bot-1", "wecom");
  });
});
