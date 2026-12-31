// @vitest-environment jsdom

import type { Bot } from "@livingbot/contracts";
import { toast } from "@livingbot/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WarehousePage } from "../WarehousePage";
import { AddSourceDialog } from "./AddSourceDialog";
import { FeishuConnectGuide } from "./FeishuConnectGuide";
import { InsideDrawer } from "./InsideDrawer";
import { type CardCallbacks, SourceCard, SourceMenu } from "./SourceCard";
import type { WarehouseSource } from "./types";
import { writeWarehouseViewMode } from "./view-mode";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  listSources: vi.fn(),
  addSource: vi.fn(),
  updateSource: vi.fn(),
  removeSource: vi.fn(),
  refreshSource: vi.fn(),
  relocateSource: vi.fn(),
  sourceAction: vi.fn(),
  sourceMap: vi.fn(),
  runSource: vi.fn(),
  stopSource: vi.fn(),
  inspectFolder: vi.fn(),
  readIntegrations: vi.fn(),
  saveFeishuCredentials: vi.fn(),
  selectFeishuBot: vi.fn(),
  startFeishuOAuth: vi.fn(),
  disconnectFeishu: vi.fn(),
  organizeSource: vi.fn(),
  confirmOrganize: vi.fn(),
  editOrganize: vi.fn(),
  saveNote: vi.fn(),
  exploreSource: vi.fn(),
  cancelExplore: vi.fn(),
  retryExplore: vi.fn(),
  adoptExplore: vi.fn(),
  discardExplore: vi.fn(),
  resolveExploreQuestion: vi.fn(),
  readWarehouseSettings: vi.fn(),
  saveWarehouseSettings: vi.fn(),
  warehouseRequest: vi.fn(),
}));
vi.mock("./api", () => api);

vi.mock("@livingbot/ui-web", () => {
  const Button = ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  );
  const Input = (props: ComponentProps<"input">) => <input {...props} />;
  const BotAvatar = () => <span data-testid="bot-avatar" />;
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  return { Button, Input, BotAvatar, toast };
});

const bots = [
  { id: "b1", name: "飞书经理", color: "#dbeafe" },
  { id: "b2", name: "开发助手", color: "#dcfce7" },
] as unknown as Bot[];

const noopActions: CardCallbacks = {
  onPrimary: () => {},
  onMenu: () => {},
  onWho: () => {},
  onOpen: () => {},
  onRun: () => {},
  onStop: () => {},
  onAction: () => {},
  onRefresh: () => {},
  onInside: () => {},
  onRemove: () => {},
  onRelocate: () => {},
  onOrganize: () => {},
  onConfirm: () => {},
  onTag: () => {},
  onExplore: () => {},
  onCancelExplore: () => {},
  onRetryExplore: () => {},
  onAdoptExplore: () => {},
  onDiscardExplore: () => {},
  onAnswerExplore: () => {},
  onSkipExplore: () => {},
  onConnectFeishu: () => {},
};

/** Integration payload with the new user-identity fields filled in. */
function feishuIntegration(overrides: Record<string, unknown> = {}) {
  return {
    configured: true,
    source: "manual" as const,
    connected: [],
    user: { connected: false, status: "none" as const },
    canAuthorize: true,
    identity: "app" as const,
    ...overrides,
  };
}

function source(overrides: Partial<WarehouseSource> = {}): WarehouseSource {
  return {
    id: "s1",
    name: "合同",
    kind: "local_dir",
    locator: "/tmp/合同",
    botIds: ["b1"],
    status: "ok",
    missed: 0,
    stats: { folders: 2, files: 10 },
    meta: {},
    createdAt: "2026-12-20T00:00:00.000Z",
    lastScannedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function cardView(overrides: Partial<WarehouseSource>, actions: Partial<CardCallbacks> = {}) {
  return render(
    <SourceCard
      source={source(overrides)}
      bots={bots}
      menuOpen={false}
      whoOpen={false}
      actions={{ ...noopActions, ...actions }}
    />,
  );
}

function drawerView(
  overrides: Partial<WarehouseSource>,
  actions: Partial<CardCallbacks> = {},
  extras: { onChanged?: () => void } = {},
) {
  return render(
    <InsideDrawer
      source={source(overrides)}
      bots={bots}
      curatorName="超级管理员"
      actions={{ ...noopActions, ...actions }}
      onClose={() => {}}
      onChanged={extras.onChanged}
    />,
  );
}

const mounted: { root: Root; container: HTMLElement; client: QueryClient }[] = [];

function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  const entry = { root, container, client };
  mounted.push(entry);
  return entry;
}

async function unmount(entry: { root: Root; container: HTMLElement; client: QueryClient }) {
  await act(async () => entry.root.unmount());
  entry.container.remove();
  entry.client.clear();
  const index = mounted.indexOf(entry);
  if (index >= 0) mounted.splice(index, 1);
}

async function flush(times = 3) {
  for (let index = 0; index < times; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function changeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function paste(element: HTMLInputElement, text: string) {
  await act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    element.dispatchEvent(event);
  });
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const needle = text.replace(/\s+/g, "");
  const found = [...container.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").replace(/\s+/g, "").includes(needle),
  );
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found as HTMLButtonElement;
}

/** The centered editor dialog (portaled to body; the drawer itself is also role="dialog"). */
function editorDialog(_container: HTMLElement): HTMLElement | null {
  return (
    document.querySelector('input[aria-label="一句话定位"]')?.closest('[role="dialog"]') ?? null
  );
}

beforeEach(() => {
  window.localStorage.clear();
  api.listSources.mockReset().mockResolvedValue([]);
  api.addSource.mockReset();
  api.updateSource.mockReset();
  api.removeSource.mockReset().mockResolvedValue({ ok: true });
  api.refreshSource.mockReset();
  api.relocateSource.mockReset();
  api.sourceAction.mockReset();
  api.sourceMap.mockReset().mockResolvedValue({
    sourceId: "s1",
    nodes: [],
    total: 0,
    truncated: false,
  });
  api.runSource.mockReset();
  api.stopSource.mockReset();
  api.inspectFolder.mockReset().mockResolvedValue({ project: false, markers: [] });
  api.readIntegrations.mockReset().mockResolvedValue({
    feishu: feishuIntegration(),
  });
  api.saveFeishuCredentials.mockReset();
  api.selectFeishuBot.mockReset();
  api.startFeishuOAuth.mockReset();
  api.disconnectFeishu.mockReset();
  api.organizeSource.mockReset();
  api.confirmOrganize.mockReset();
  api.editOrganize.mockReset();
  api.saveNote.mockReset();
  api.exploreSource.mockReset();
  api.cancelExplore.mockReset().mockResolvedValue({});
  api.retryExplore.mockReset();
  api.adoptExplore.mockReset().mockResolvedValue({});
  api.discardExplore.mockReset().mockResolvedValue({});
  api.resolveExploreQuestion.mockReset().mockResolvedValue({});
  api.readWarehouseSettings.mockReset().mockResolvedValue({ curatorBotId: "b1", bots: [] });
  api.saveWarehouseSettings.mockReset();
  vi.stubGlobal("open", vi.fn());
  delete (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop;
});

afterEach(async () => {
  for (const entry of [...mounted]) await unmount(entry);
});

describe("卡片状态词", () => {
  it("扫描中只显示正在建立目录，不叠着找不到原件或刷新缺失", async () => {
    const view = cardView({ status: "scanning", error: "旧错误", missed: 4 });
    await flush(1);
    const text = (view.container.textContent ?? "").replace(/\s+/g, "");
    expect(text).toContain("正在建立目录");
    expect(text).not.toContain("找不到原件");
    expect(text).not.toContain("刷新时");
  });

  it("缺失时卡片显示找不到原件，不再铺开操作", async () => {
    const view = cardView({ status: "missing" });
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("找不到原件");
    expect(text).not.toContain("正在建立目录");
    expect(text).not.toContain("重新定位");
  });

  it("整理与探索有待办时给出对应状态词", async () => {
    const review = cardView({
      organize: {
        sourceId: "s1",
        status: "review",
        proposal: { pitch: "新定位", guide: "#", highlights: [], botIds: [] },
      },
    });
    await flush(1);
    expect(review.container.textContent).toContain("待确认");
    await unmount(review);

    const organizing = cardView({
      organize: { sourceId: "s1", status: "organizing" },
    });
    await flush(1);
    expect(organizing.container.textContent).toContain("整理中");
    await unmount(organizing);

    const waiting = cardView({
      organize: {
        sourceId: "s1",
        status: "ok",
        explore: {
          status: "waiting",
          pendingQuestion: { id: "question:q1", taskId: "task-1", questions: [] },
        },
      },
    });
    await flush(1);
    expect(waiting.container.textContent).toContain("等你回答");
    await unmount(waiting);

    const exploreReview = cardView({
      organize: {
        sourceId: "s1",
        status: "ok",
        explore: {
          status: "review",
          proposal: { pitch: "新定位", guide: "新说明" },
        },
      },
    });
    await flush(1);
    expect(exploreReview.container.textContent).toContain("探索待采用");
  });

  it("飞书来源没读全时卡片显示飞书要处理一下，具体入口在等你处理里", async () => {
    for (const code of [
      "feishu_not_connected",
      "feishu_no_permission",
      "feishu_token_expired",
      "feishu_unavailable",
    ]) {
      const view = cardView({
        kind: "feishu_bitable",
        status: "partial",
        missed: 1,
        meta: { feishuError: code },
      });
      await flush(1);
      expect(view.container.textContent).toContain("飞书要处理一下");
      await unmount(view);
    }
  });
});

describe("WarehousePage", () => {
  it("飞书账号收在工具栏的账号入口里，点开才显示状态与重新连接 / 断开", async () => {
    api.listSources.mockResolvedValue([
      source({
        id: "f1",
        name: "财务分析",
        kind: "feishu_bitable",
        locator: "https://acme.feishu.cn/base/abc",
        status: "partial",
        missed: 1,
        error: "飞书登录已过期，请重新连接我的飞书后再试",
        meta: { feishuError: "feishu_token_expired" },
      }),
    ]);
    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({
        user: { connected: true, name: "张三", status: "ok" },
        identity: "user",
      }),
    });
    const view = render(<WarehousePage bots={bots} />);
    await flush(3);
    let text = (view.container.textContent ?? "").replace(/\s+/g, "");
    expect(text).not.toContain("以你的飞书身份读取");
    expect(text).not.toContain("飞书：已连接为张三（只读）");
    expect(text).toContain("飞书·张三");
    // 卡片上仍是就近的提示
    expect(text).toContain("飞书登录已过期");
    await click(buttonByText(view.container, "飞书·张三"));
    text = (view.container.textContent ?? "").replace(/\s+/g, "");
    expect(text).toContain("已连接为张三（只读）");
    expect(text).toContain("重新连接");
    expect(text).toContain("断开");
  });

  it("卡片都正常、还没连接飞书时，工具栏仍有常驻连接入口", async () => {
    api.listSources.mockResolvedValue([
      source({
        id: "f1",
        name: "财务分析",
        kind: "feishu_bitable",
        locator: "https://acme.feishu.cn/base/abc",
        status: "ok",
        meta: {},
      }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush(3);
    const text = (view.container.textContent ?? "").replace(/\s+/g, "");
    expect(text).toContain("连接飞书");
    await click(buttonByText(view.container, "连接飞书"));
    expect(view.container.textContent).toContain("连接我的飞书（只读）");
    await click(buttonByText(view.container, "连接我的飞书（只读）"));
    expect(view.container.textContent).toContain("打开飞书开放平台");
    expect(view.container.textContent).toContain("我已完成配置，去授权");
    expect(api.startFeishuOAuth).not.toHaveBeenCalled();
  });

  it("「等你处理」里的飞书提醒会先弹出引导窗，而不是直接跳浏览器", async () => {
    api.listSources.mockResolvedValue([
      source({
        id: "f1",
        name: "财务分析",
        kind: "feishu_bitable",
        locator: "https://acme.feishu.cn/base/abc",
        status: "partial",
        missed: 1,
        meta: { feishuError: "feishu_not_connected" },
      }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush(3);
    await click(buttonByText(view.container, "还没连接飞书"));
    expect(view.container.textContent).toContain("打开飞书开放平台");
    expect(view.container.textContent).toContain("重定向 URL");
    expect(api.startFeishuOAuth).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it("没有来源时只有一句说明和唯一的添加按钮", async () => {
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    const text = view.container.textContent ?? "";
    expect(view.container.querySelectorAll("button").length).toBe(1);
    expect(buttonByText(view.container, "添加资料")).toBeTruthy();
    expect(text).not.toContain("个来源");
    expect(text).not.toContain("只看项目");
    expect(text).not.toContain("精简");
  });

  it("显示方式来自共享的 localStorage 设置，变化时列表实时切换详细/精简", async () => {
    api.listSources.mockResolvedValue([
      source({
        organize: {
          sourceId: "s1",
          status: "ok",
          active: {
            pitch: "团队合同与模板都在这里",
            guide: "说明",
            highlights: [],
            botIds: [],
          },
        },
      }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(1);
    expect(view.container.textContent).toContain("团队合同与模板都在这里");

    await act(async () => {
      writeWarehouseViewMode("compact");
    });
    expect(window.localStorage.getItem("lb-warehouse-view")).toBe("compact");
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(1);
    expect(view.container.textContent).not.toContain("团队合同与模板都在这里");

    await unmount(view);
    const reopened = render(<WarehousePage bots={bots} />);
    await flush();
    expect(reopened.container.textContent).not.toContain("团队合同与模板都在这里");
    await act(async () => {
      writeWarehouseViewMode("detail");
    });
    expect(window.localStorage.getItem("lb-warehouse-view")).toBe("detail");
    expect(reopened.container.textContent).toContain("团队合同与模板都在这里");
  });

  it("按分类筛选：顶部下拉按来源类型过滤，并可切回全部", async () => {
    api.listSources.mockResolvedValue([
      source(),
      source({
        id: "p1",
        name: "demo",
        kind: "project",
        locator: "/code/demo",
        meta: { branch: "main", dirtyCount: 0, startCommand: "pnpm dev", markers: [".git"] },
      }),
      source({
        id: "m1",
        name: "hon-flex.feishuapp.cn",
        kind: "miaoda",
        locator: "https://hon-flex.feishuapp.cn/app/app_17",
        stats: {},
      }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    expect(view.container.textContent).not.toContain("只看项目");
    const trigger = view.container.querySelector(
      'button[aria-label="按分类筛选"]',
    ) as HTMLButtonElement;
    expect(trigger.textContent).toContain("全部分类");

    await click(trigger);
    const menu = view.container.querySelector('[role="dialog"][aria-label="按分类筛选"]');
    expect(menu).toBeTruthy();
    const options = [...(menu?.querySelectorAll('[role="menuitemradio"]') ?? [])].map((item) =>
      (item.textContent ?? "").replace(/\s+/g, ""),
    );
    expect(options).toContain("妙搭应用1");
    expect(options).toContain("本机项目1");
    expect(options).toContain("本地文件夹1");

    const projectOption = [...(menu?.querySelectorAll('[role="menuitemradio"]') ?? [])].find(
      (item) => (item.textContent ?? "").includes("本机项目"),
    );
    await click(projectOption!);
    const cards = view.container.querySelectorAll("[data-source-id]");
    expect(cards.length).toBe(1);
    expect(cards[0]!.getAttribute("data-source-id")).toBe("p1");
    expect(view.container.textContent).not.toContain("个来源");

    await click(view.container.querySelector('button[aria-label="按分类筛选"]')!);
    const allOption = [...view.container.querySelectorAll('[role="menuitemradio"]')].find((item) =>
      (item.textContent ?? "").includes("全部分类"),
    );
    await click(allOption!);
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(3);
    expect(view.container.textContent).not.toContain("个来源");
  });

  it("顶部不再放自动扫描与显示方式开关；有待确认的来源时在「等你处理」里直达", async () => {
    api.listSources.mockResolvedValue([
      source({
        organize: {
          sourceId: "s1",
          status: "review",
          proposal: {
            title: "合同模板库",
            pitch: "合同归档与模板",
            guide: "# 内容\n- 合同",
            highlights: [],
            botIds: [],
          },
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    expect(view.container.querySelector('input[aria-label="自动扫描"]')).toBeNull();
    expect(view.container.textContent).not.toContain("精简");
    expect(view.container.textContent).not.toContain("详细");
    const text = view.container.textContent ?? "";
    expect(text).toContain("等你处理");
    expect(text).toContain("整理好了，等你确认");

    await click(buttonByText(view.container, "整理好了，等你确认"));
    await flush();
    expect(view.container.querySelector('[role="dialog"][aria-label="资料详情"]')).toBeTruthy();
    expect(view.container.textContent).toContain("合同模板库");
    expect(view.container.textContent).toContain("对，就这样");
    expect(view.container.textContent).toContain("深度探索");
  });

  it("顶部搜索匹配标题、标签、一句话定位、网址、文件名和说明书正文", async () => {
    api.listSources.mockResolvedValue([
      source({
        id: "m1",
        name: "hon-flex.feishuapp.cn",
        kind: "miaoda",
        locator: "https://hon-flex.feishuapp.cn/app/app_17ky",
        stats: {},
        organize: {
          sourceId: "m1",
          status: "ok",
          active: {
            title: "燧弘存货看板",
            tags: ["财务", "库存"],
            pitch: "按用途、分类、工厂看账面数量",
            guide: "# 口径\n月末结账后为准",
            highlights: [],
            botIds: [],
          },
        },
      }),
      source({ id: "s2", name: "合同", locator: "/tmp/合同" }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    const search = view.container.querySelector('input[aria-label="搜索资料"]') as HTMLInputElement;
    expect(search).toBeTruthy();
    const ids = () =>
      [...view.container.querySelectorAll("[data-source-id]")].map((node) =>
        node.getAttribute("data-source-id"),
      );

    await changeValue(search, "燧弘");
    expect(ids()).toEqual(["m1"]);
    await changeValue(search, "库存");
    expect(ids()).toEqual(["m1"]);
    await changeValue(search, "账面数量");
    expect(ids()).toEqual(["m1"]);
    await changeValue(search, "feishuapp");
    expect(ids()).toEqual(["m1"]);
    await changeValue(search, "结账后");
    expect(ids()).toEqual(["m1"]);
    await changeValue(search, "合同");
    expect(ids()).toEqual(["s2"]);
    await changeValue(search, "查无此资料");
    expect(ids()).toEqual([]);
    expect(view.container.textContent).toContain("没有匹配的资料");

    await click(buttonByText(view.container, "清除筛选"));
    expect(ids()).toEqual(["m1", "s2"]);
  });
});

describe("添加资料弹窗", () => {
  it("点拖拽区选文件夹进入小表单，可改名、选 Bot 并提交", async () => {
    const chooseDirectory = vi.fn().mockResolvedValue("/Users/me/2026 新合同");
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      dialog: { chooseDirectory },
    };
    api.addSource.mockResolvedValue(source({ id: "new", name: "2026 新合同" }));
    const onClose = vi.fn();
    const onAdded = vi.fn();
    const view = render(<AddSourceDialog bots={bots} onClose={onClose} onAdded={onAdded} />);

    const pickLabels = [...view.container.querySelectorAll("button")].map((button) =>
      (button.textContent ?? "").replace(/\s+/g, ""),
    );
    expect(pickLabels).not.toContain("选文件夹");
    expect(pickLabels).not.toContain("选文件");
    expect(pickLabels).not.toContain("识别");
    expect(pickLabels.some((label) => label.includes("扫代码目录"))).toBe(false);
    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    expect(chooseDirectory).toHaveBeenCalled();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("2026 新合同");
    expect(view.container.textContent).toContain("本地文件夹");

    const botPill = view.container.querySelector(
      'button[aria-label="飞书经理"]',
    ) as HTMLButtonElement;
    expect(botPill.getAttribute("aria-pressed")).toBe("false");
    await click(botPill);
    expect(botPill.getAttribute("aria-pressed")).toBe("true");

    await click(buttonByText(view.container, "添加"));
    await flush();
    expect(api.addSource).toHaveBeenCalledWith({
      kind: "local_dir",
      locator: "/Users/me/2026 新合同",
      name: "2026 新合同",
      botIds: ["b1"],
    });
    expect(onAdded).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("本地/内网链接被拒并给中文原因；粘贴飞书链接直接就进确认页", async () => {
    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({ configured: false, source: "none", canAuthorize: false }),
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;

    await paste(linkInput, "http://127.0.0.1:8080");
    expect(view.container.textContent).toContain("这个地址是本机或内网地址，收不进来");
    expect(view.container.querySelector('input[aria-label="名称"]')).toBeNull();
    expect(linkInput.value).toBe("http://127.0.0.1:8080");

    await paste(linkInput, "https://acme.feishu.cn/base/abc123");
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("新多维表格");
    expect(view.container.textContent).toContain("飞书表格");
    expect(view.container.textContent).toContain("连接我的飞书（只读）");
    expect(view.container.textContent).toContain("以你的飞书身份读取");
    expect(view.container.textContent).toContain("还没有可用的飞书应用");
    // 应用身份配置默认折叠在「高级」里。
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeNull();
    await click(buttonByText(view.container, "高级 · 用应用身份访问"));
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeTruthy();
    expect(view.container.querySelector('input[aria-label="App Secret"]')).toBeTruthy();
  });

  it("连接飞书先弹开放平台配置引导；配完再去打开授权链接并进入等待状态", async () => {
    api.startFeishuOAuth.mockResolvedValue({
      authorizeUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=abc",
    });
    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({ appId: "cli_aa1c" }),
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://acme.feishu.cn/base/abc123");
    await flush();

    await click(buttonByText(view.container, "连接我的飞书（只读）"));
    await flush();
    // 第一步是引导去飞书开放平台配置应用，而不是直接打开授权页。
    const text = view.container.textContent ?? "";
    expect(text).toContain("打开飞书开放平台");
    expect(text).toContain("重定向 URL");
    expect(text).toContain("http://127.0.0.1:17890/callback");
    expect(text).toContain("docx:document:readonly");
    expect(text).toContain("offline_access");
    expect(text).toContain("版本管理与发布");
    expect(text).toContain("cli_aa1c");
    expect(text).toContain("我已完成配置，去授权");
    expect(api.startFeishuOAuth).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();

    // 「打开飞书开放平台」按钮会打开官方开放平台
    await click(buttonByText(view.container, "打开飞书开放平台"));
    expect(window.open).toHaveBeenCalledWith(
      "https://open.feishu.cn/app",
      "_blank",
      "noopener,noreferrer",
    );
    vi.mocked(window.open).mockClear();

    await click(buttonByText(view.container, "我已完成配置，去授权"));
    await flush();
    expect(api.startFeishuOAuth).toHaveBeenCalledTimes(1);
    expect(window.open).toHaveBeenCalledWith(
      "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=abc",
      "_blank",
      "noopener,noreferrer",
    );
    expect(view.container.textContent).toContain("等待你在飞书页面点");
    // 授权期间飞书报错时，可以回到配置步骤
    await click(buttonByText(view.container, "飞书页面报错了"));
    expect(view.container.textContent).toContain("打开飞书开放平台");

    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({
        user: { connected: true, name: "张三", status: "ok" },
        identity: "user",
      }),
    });
    api.disconnectFeishu.mockResolvedValue({
      feishu: feishuIntegration({ user: { connected: false, status: "none" } }),
    });
    const second = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const secondLink = second.container.querySelector(
      'input[aria-label="链接"]',
    ) as HTMLInputElement;
    await paste(secondLink, "https://acme.feishu.cn/base/abc123");
    await flush();
    expect(second.container.textContent).toContain("飞书：已连接为 张三（只读）");
    await click(buttonByText(second.container, "断开"));
    await flush();
    expect(api.disconnectFeishu).toHaveBeenCalledTimes(1);
  });

  it("授权完成后自动发现已连接，刷新页面数据并关闭弹窗", async () => {
    api.startFeishuOAuth.mockResolvedValue({
      authorizeUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=abc",
    });
    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({
        user: { connected: true, name: "张三", status: "ok" },
        identity: "user",
      }),
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const view = render(
      <FeishuConnectGuide onClose={onClose} onChanged={onChanged} canAuthorize />,
    );
    await click(buttonByText(view.container, "我已完成配置，去授权"));
    await flush();
    expect(view.container.textContent).toContain("等待你在飞书页面点");
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2200));
    });
    await flush();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("登录过期时直接进授权确认页，并能切去查看开放平台配置步骤", async () => {
    api.readIntegrations.mockResolvedValue({
      feishu: feishuIntegration({
        user: { connected: true, name: "张三", status: "expired" },
        identity: "user",
      }),
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://acme.feishu.cn/base/abc123");
    await flush();

    await click(buttonByText(view.container, "重新连接"));
    expect(view.container.textContent).toContain("打开飞书授权页");
    expect(view.container.textContent).not.toContain("版本管理与发布");
    await click(buttonByText(view.container, "应用配置不对"));
    expect(view.container.textContent).toContain("版本管理与发布");
    expect(view.container.textContent).toContain("http://127.0.0.1:17890/callback");
  });

  it("飞书没配凭证时可展开高级，选用已连接飞书的 Bot 应用，手填凭证折叠起来", async () => {
    api.readIntegrations.mockResolvedValueOnce({
      feishu: feishuIntegration({
        configured: false,
        source: "none",
        connected: [{ botId: "b1", botName: "飞书经理", appId: "cli_aa1c" }],
      }),
    });
    api.selectFeishuBot.mockResolvedValue({
      feishu: feishuIntegration({
        configured: true,
        source: "connected",
        botId: "b1",
        connected: [{ botId: "b1", botName: "飞书经理", appId: "cli_aa1c" }],
      }),
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://acme.feishu.cn/base/abc123");
    await flush();

    expect(view.container.textContent).toContain("连接我的飞书（只读）");
    expect(view.container.textContent).not.toContain("用这个");
    await click(buttonByText(view.container, "高级 · 用应用身份访问"));
    expect(view.container.textContent).toContain("用这个");
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeNull();
    await click(buttonByText(view.container, "手动填写"));
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeTruthy();
    expect(view.container.querySelector('input[aria-label="App Secret"]')).toBeTruthy();

    await click(buttonByText(view.container, "用这个"));
    await flush();
    expect(api.selectFeishuBot).toHaveBeenCalledWith("b1");
  });

  it("网页链接粘贴即识别为网页来源", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://www.example.com/guide");
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("example.com");
    expect(view.container.textContent).toContain("网页");
    expect(view.container.textContent).not.toContain("连接我的飞书（只读）");
  });

  it("夹在分享文字里的链接粘贴也能认出来", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "看看这个 https://www.example.com/guide 挺有用");
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("example.com");
  });

  it("确认页可以返回重新贴链接", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://www.example.com/guide");
    await flush();
    await click(buttonByText(view.container, "返回"));
    const again = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    expect(again.value).toBe("https://www.example.com/guide");
  });

  it("妙搭链接粘贴即识别为妙搭应用，并提示需要登录飞书", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector('input[aria-label="链接"]') as HTMLInputElement;
    await paste(linkInput, "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm");
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("hon-flex.feishuapp.com");
    const text = view.container.textContent ?? "";
    expect(text).toContain("妙搭应用");
    expect(text).toContain("需要登录飞书才能打开");
    expect(text).not.toContain("连接我的飞书（只读）");
  });

  it("带 .git 的文件夹默认建议按本机项目收，也能在确认页切回文件夹", async () => {
    const chooseDirectory = vi.fn().mockResolvedValue("/Users/me/demo-app");
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      dialog: { chooseDirectory },
    };
    api.inspectFolder.mockResolvedValue({ project: true, markers: [".git", "package.json"] });
    api.addSource.mockResolvedValue(source({ id: "new", name: "demo-app", kind: "local_dir" }));
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);

    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    expect(api.inspectFolder).toHaveBeenCalledWith("/Users/me/demo-app");
    expect(view.container.textContent).toContain("认出 .git、package.json");
    expect(buttonByText(view.container, "本机项目").getAttribute("aria-pressed")).toBe("true");

    await click(buttonByText(view.container, "本地文件夹"));
    expect(buttonByText(view.container, "本地文件夹").getAttribute("aria-pressed")).toBe("true");
    expect(view.container.textContent).toContain("想启动就切到「本机项目」");

    await click(buttonByText(view.container, "添加"));
    await flush();
    expect(api.addSource).toHaveBeenCalledWith({
      kind: "local_dir",
      locator: "/Users/me/demo-app",
      name: "demo-app",
      botIds: [],
    });
  });

  it("确认页切成项目后按本机项目提交", async () => {
    const chooseDirectory = vi.fn().mockResolvedValue("/Users/me/资料");
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      dialog: { chooseDirectory },
    };
    api.addSource.mockResolvedValue(source({ id: "new", name: "资料", kind: "project" }));
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    expect(buttonByText(view.container, "本地文件夹").getAttribute("aria-pressed")).toBe("true");
    await click(buttonByText(view.container, "本机项目"));
    expect(view.container.textContent).toContain("可能认不出启动命令");
    await click(buttonByText(view.container, "添加"));
    await flush();
    expect(api.addSource).toHaveBeenCalledWith({
      kind: "project",
      locator: "/Users/me/资料",
      name: "资料",
      botIds: [],
    });
  });
});

describe("Bot 整理", () => {
  const organizeBase = {
    sourceId: "s1",
    status: "ok" as const,
    active: {
      pitch: "团队合同与模板都在这里",
      tags: ["合同", "模板"],
      guide: "# 内容\n- 合同模板\n- 已签合同",
      highlights: [],
      botIds: [],
    },
    updatedAt: "2026-12-26T00:00:00.000Z",
  };

  it("卡片只显示类型、一句话定位和标签；点整张卡片打开资料详情", async () => {
    const onInside = vi.fn();
    const view = cardView({ organize: organizeBase }, { onInside });
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("本地文件夹");
    expect(text).toContain("团队合同与模板都在这里");
    expect(text).toContain("#合同");
    expect(text).not.toContain("里面有什么");
    expect(text).not.toContain("重点");
    expect(api.sourceMap).not.toHaveBeenCalled();

    await click(buttonByText(view.container, "#合同"));
    expect(onInside).not.toHaveBeenCalled();
    await click(
      view.container.querySelector('button[aria-label="查看 合同 的资料详情"]') as Element,
    );
    expect(onInside).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));
  });

  it("项目卡片的要点（分支/启动命令/最近提交/目录）收进资料详情，卡片上不再撑高", async () => {
    const project = source({
      kind: "project",
      name: "QuickEst",
      stats: { files: 829 },
      meta: {
        branch: "main",
        dirtyCount: 28,
        startCommand: "",
        lastCommit: { subject: "数据范围改为按角色判定", at: "2026-12-18T00:00:00.000Z" },
        dirs: ["quickest", "workers"],
      },
      organize: organizeBase,
    } as Partial<WarehouseSource>);
    const card = cardView(project);
    await flush(1);
    const cardText = card.container.textContent ?? "";
    expect(cardText).toContain("团队合同与模板都在这里");
    expect(cardText).not.toContain("处未提交");
    expect(cardText).not.toContain("没找到启动命令");
    expect(cardText).not.toContain("数据范围改为按角色判定");
    await unmount(card);

    const drawer = drawerView(project);
    await flush(2);
    const drawerText = drawer.container.textContent ?? "";
    expect(drawerText).toContain("项目状态");
    expect(drawerText).toContain("main");
    expect(drawerText).toContain("28 处未提交");
    expect(drawerText).toContain("没找到启动命令");
    expect(drawerText).toContain("数据范围改为按角色判定");
    expect(drawerText).toContain("829 个文件");
  });

  it("妙搭应用卡片只显示类型与定位；还没整理时在抽屉里提供整理入口", async () => {
    const base = source({
      kind: "miaoda",
      name: "hon-flex.feishuapp.com",
      locator: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
      stats: {},
      organize: organizeBase,
    });
    const view = cardView(base);
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("妙搭应用");
    expect(text).toContain("团队合同与模板都在这里");
    expect(text).not.toContain("读不到它的目录");
    await unmount(view);

    const bare = drawerView({ ...base, organize: undefined });
    await flush(1);
    const bareText = bare.container.textContent ?? "";
    expect(bareText).toContain("需要登录飞书才能打开");
    expect(bareText).toContain("还没整理");
    expect(bareText).toContain("让超级管理员整理");
  });

  it("菜单入口叫查看资料详情，抽屉里整理结果与原始目录分块显示", async () => {
    const menu = render(
      <SourceMenu
        source={source()}
        anchor={new DOMRect(0, 0, 10, 10)}
        actions={noopActions}
        onClose={() => {}}
      />,
    );
    await flush(1);
    expect(menu.container.textContent).toContain("查看资料详情");
    expect(menu.container.textContent).not.toContain("里面有什么");

    const drawer = drawerView({ organize: organizeBase });
    await flush(2);
    const text = drawer.container.textContent ?? "";
    expect(drawer.container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "资料详情",
    );
    expect(text).toContain("整理结果");
    expect(text).toContain("一句话定位");
    expect(text).toContain("说明书");
    expect(text).toContain("原始目录");
    expect(text).not.toContain("里面有什么");
  });

  it("顶部不再有整理人下拉；超级管理员不出现在授权候选里", async () => {
    const allBots = [
      { id: "sa", name: "超级管理员", color: "#e5e7eb" },
      { id: "b1", name: "飞书经理", color: "#dbeafe" },
    ] as unknown as Bot[];
    api.readWarehouseSettings.mockResolvedValue({
      curatorBotId: "sa",
      bots: [{ id: "b1", name: "飞书经理" }],
      superAdminBotId: "sa",
    });
    api.listSources.mockResolvedValue([source({ botIds: [] })]);
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      dialog: { chooseDirectory: vi.fn().mockResolvedValue("/tmp/资料") },
    };
    const view = render(<WarehousePage bots={allBots} />);
    await flush();
    expect(view.container.querySelector('button[aria-label="负责整理仓库的 Bot"]')).toBeNull();
    expect(view.container.textContent).not.toContain("整理：");
    await click(
      view.container.querySelector('button[aria-label="查看 合同 的资料详情"]') as Element,
    );
    await flush();
    expect(view.container.textContent).toContain("让超级管理员整理");

    await click(buttonByText(view.container, "添加资料"));
    await flush();
    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    expect(view.container.textContent).toContain("谁能用");
    expect(view.container.querySelector('button[aria-label="超级管理员"]')).toBeNull();
    expect(view.container.querySelector('button[aria-label="飞书经理"]')).toBeTruthy();
  });

  it("整理生效后卡片显示新标题和可点的标签，左下角不再显示时间", async () => {
    const onTag = vi.fn();
    const view = cardView(
      {
        kind: "miaoda",
        name: "hon-flex.feishuapp.cn",
        locator: "https://hon-flex.feishuapp.cn/app/app_17",
        stats: {},
        organize: {
          sourceId: "s1",
          status: "ok",
          active: {
            title: "燧弘存货看板",
            tags: ["财务", "看板"],
            pitch: "按工厂看账面库存与涨跌",
            guide: "# 用法\n按页签查看",
            highlights: [],
            botIds: [],
          },
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      { onTag },
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("燧弘存货看板");
    expect(text).not.toContain("hon-flex.feishuapp.cn");
    expect(text).toContain("#财务");
    expect(text).toContain("#看板");
    expect(text).not.toContain("更新");
    expect(
      view.container.querySelector('button[aria-label="查看 燧弘存货看板 的资料详情"]'),
    ).toBeTruthy();

    await click(buttonByText(view.container, "#财务"));
    expect(onTag).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "财务");
  });

  it("待确认时卡片只显示待确认；点开抽屉可确认，改一下可编辑后确认", async () => {
    const confirm = vi.fn();
    const onInside = vi.fn();
    const proposal = {
      title: "合同模板库",
      tags: ["法务"],
      pitch: "合同归档与模板",
      guide: "# 内容\n- 合同",
      highlights: [],
      botIds: [],
    };
    const cad = cardView(
      {
        organize: {
          sourceId: "s1",
          status: "review",
          proposal,
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      { onInside },
    );
    await flush(1);
    const cardText = cad.container.textContent ?? "";
    expect(cardText).toContain("待确认");
    expect(cardText).toContain("合同");
    expect(cardText).not.toContain("合同模板库");
    expect(cardText).not.toContain("合同归档与模板");
    await click(
      cad.container.querySelector('button[aria-label="查看 合同 的资料详情"]') as Element,
    );
    expect(onInside).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));
    await unmount(cad);

    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "review",
          proposal,
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      { onConfirm: confirm },
    );
    await flush(1);
    expect(view.container.textContent).toContain("合同模板库");
    expect(view.container.textContent).toContain("合同归档与模板");
    expect(view.container.textContent).toContain("#法务");

    await click(buttonByText(view.container, "对，就这样"));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));

    await click(buttonByText(view.container, "改一下"));
    const dialog = editorDialog(view.container) as HTMLElement;
    expect(dialog?.textContent).toContain("改一下 · 合同模板库");
    expect(dialog?.textContent).not.toContain("给这些 Bot 用");
    const titleInput = dialog.querySelector('input[aria-label="标题"]') as HTMLInputElement;
    const tagsInput = dialog.querySelector('input[aria-label="标签"]') as HTMLInputElement;
    expect(titleInput?.value).toBe("合同模板库");
    expect(tagsInput?.value).toBe("法务");
    await changeValue(titleInput, "合同与模板");
    await changeValue(tagsInput, "法务 模板");
    const pitchInput = dialog.querySelector('input[aria-label="一句话定位"]') as HTMLInputElement;
    expect(pitchInput?.value).toBe("合同归档与模板");
    await changeValue(pitchInput, "合同和模板都在这");
    await click(buttonByText(dialog, "保存并确认"));
    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({
        title: "合同与模板",
        tags: ["法务", "模板"],
        pitch: "合同和模板都在这",
        guide: "# 内容\n- 合同",
      }),
    );
    expect(editorDialog(view.container)).toBeNull();
  });

  it("待确认时抽屉里能读完整说明书，并可直接确认或改了再确认", async () => {
    const confirm = vi.fn();
    const proposal = {
      title: "合同模板库",
      tags: ["法务", "模板"],
      pitch: "合同归档与模板",
      guide: "# 详细说明\n- 第一条约定",
      highlights: [{ path: "docs/", note: "正式文档" }],
      botIds: ["b1", "b2"],
    };
    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "review",
          proposal,
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      { onConfirm: confirm },
    );
    await flush(2);
    const text = view.container.textContent ?? "";
    expect(text).toContain("整理结果");
    expect(text).toContain("待确认");
    expect(text).toContain("合同模板库");
    expect(text).toContain("#法务");
    expect(text).toContain("合同归档与模板");
    expect(text).toContain("详细说明");
    expect(text).toContain("第一条约定");
    expect(text).toContain("docs/");
    expect(text).toContain("确认后给这些 Bot 用：飞书经理、开发助手");

    await click(buttonByText(view.container, "对，就这样"));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));

    await click(buttonByText(view.container, "改一下"));
    const dialog = editorDialog(view.container) as HTMLElement;
    expect(dialog?.textContent).toContain("改一下 · 合同模板库");
    expect(dialog?.textContent).toContain("给这些 Bot 用");
    expect(dialog?.textContent).not.toContain("确认后会替换现在生效的版本");
    const titleInput = dialog.querySelector('input[aria-label="标题"]') as HTMLInputElement;
    const tagsInput = dialog.querySelector('input[aria-label="标签"]') as HTMLInputElement;
    expect(titleInput?.value).toBe("合同模板库");
    expect(tagsInput?.value).toBe("法务 模板");
    const pitchInput = dialog.querySelector('input[aria-label="一句话定位"]') as HTMLInputElement;
    expect(pitchInput?.value).toBe("合同归档与模板");
    await changeValue(pitchInput, "改过的定位");
    await click(buttonByText(dialog, "保存并确认"));
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ id: "s1" }), {
      title: "合同模板库",
      tags: ["法务", "模板"],
      pitch: "改过的定位",
      guide: "# 详细说明\n- 第一条约定",
      botIds: ["b1", "b2"],
    });
    expect(editorDialog(view.container)).toBeNull();
  });

  it("已生效时抽屉里点编辑弹居中大窗，保存后写回标题、标签和说明书", async () => {
    api.editOrganize.mockReset().mockResolvedValue({});
    const onChanged = vi.fn();
    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "ok",
          active: {
            title: "合同管理",
            tags: ["法务", "模板"],
            pitch: "团队合同与模板都在这里",
            guide: "# 内容\n- 合同模板\n- 已签合同",
            highlights: [],
            botIds: [],
          },
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      {},
      { onChanged },
    );
    await flush(2);
    expect(view.container.textContent).toContain("合同管理");
    await click(buttonByText(view.container, "编辑"));
    const dialog = editorDialog(view.container) as HTMLElement;
    expect(dialog?.textContent).toContain("编辑说明书 · 合同管理");
    expect(dialog?.textContent).not.toContain("给这些 Bot 用");
    const titleInput = dialog.querySelector('input[aria-label="标题"]') as HTMLInputElement;
    const tagsInput = dialog.querySelector('input[aria-label="标签"]') as HTMLInputElement;
    expect(titleInput?.value).toBe("合同管理");
    expect(tagsInput?.value).toBe("法务 模板");
    await changeValue(titleInput, "合同台账");
    await changeValue(tagsInput, "法务 模板 归档");
    const pitchInput = dialog.querySelector('input[aria-label="一句话定位"]') as HTMLInputElement;
    expect(pitchInput?.value).toBe("团队合同与模板都在这里");
    await changeValue(pitchInput, "改过的定位");
    await click(buttonByText(dialog, "保存"));
    await flush(2);
    expect(api.editOrganize).toHaveBeenCalledWith("s1", {
      title: "合同台账",
      tags: ["法务", "模板", "归档"],
      pitch: "改过的定位",
      guide: "# 内容\n- 合同模板\n- 已签合同",
      baseUpdatedAt: "2026-12-26T00:00:00.000Z",
    });
    expect(onChanged).toHaveBeenCalled();
    expect(editorDialog(view.container)).toBeNull();
  });

  it("重整理待确认时抽屉先显示新版本，并提示会替换当前版本", async () => {
    const view = drawerView({
      organize: {
        sourceId: "s1",
        status: "review",
        active: { pitch: "旧定位", guide: "# 旧说明", highlights: [], botIds: [] },
        proposal: { pitch: "新定位", guide: "# 新说明", highlights: [], botIds: [] },
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
    });
    await flush(2);
    const text = view.container.textContent ?? "";
    expect(text).toContain("新定位");
    expect(text).toContain("新说明");
    expect(text).toContain("确认后会替换当前生效的版本（旧定位）");
  });

  it("妙搭应用的读不到目录说明只出现在抽屉的空状态里", async () => {
    const withGuide = drawerView({ kind: "miaoda", stats: {}, organize: organizeBase });
    await flush(2);
    expect(withGuide.container.textContent).toContain("团队合同与模板都在这里");
    expect(withGuide.container.textContent).not.toContain("读不到它的目录");
    await unmount(withGuide);

    const empty = drawerView({ kind: "miaoda", stats: {}, organize: undefined });
    await flush(2);
    const text = empty.container.textContent ?? "";
    expect(text).toContain("需要登录飞书才能打开");
    expect(text).toContain("读不到它的目录");
  });

  it("整理中卡片显示整理中，抽屉里说明整理人正在翻看", async () => {
    const organizing = {
      organize: {
        sourceId: "s1",
        status: "organizing" as const,
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
    };
    const cad = cardView(organizing);
    await flush(1);
    const cardText = cad.container.textContent ?? "";
    expect(cardText).toContain("整理中");
    expect(cardText).not.toContain("正在翻看");
    await unmount(cad);

    const drawer = drawerView(organizing);
    await flush(1);
    expect(drawer.container.textContent).toContain("超级管理员正在翻看这份资料");
  });

  it("重整理失败时仍可在抽屉里确认原提案，并把断连报错说成人话", async () => {
    const confirm = vi.fn();
    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "failed",
          error: "gateway not connected",
          proposal: {
            pitch: "合同归档与模板",
            guide: "# 内容\n- 合同",
            highlights: [],
            botIds: [],
          },
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
      { onConfirm: confirm },
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("合同归档与模板");
    expect(text).toContain("暂时没连上");
    expect(text).not.toContain("gateway not connected");
    await click(buttonByText(view.container, "对，就这样"));
    expect(confirm).toHaveBeenCalled();
  });

  it("确认抽屉写明授权范围与将替换的生效版本", async () => {
    const view = drawerView({
      botIds: ["b1"],
      organize: {
        sourceId: "s1",
        status: "review",
        active: {
          pitch: "旧版本",
          guide: "# 旧",
          highlights: [],
          botIds: ["b1"],
        },
        proposal: {
          pitch: "合同归档与模板",
          guide: "# 内容\n- 合同",
          highlights: [{ path: "docs/", note: "正式文档" }],
          botIds: ["b1", "b2"],
        },
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
    });
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("确认后给这些 Bot 用：飞书经理、开发助手（新授权）");
    expect(text).toContain("确认后会替换当前生效的版本（旧版本）");
  });
});

describe("备注与深度探索", () => {
  it("添加资料时可以写备注；空白备注不传给后端", async () => {
    const chooseDirectory = vi.fn().mockResolvedValue("/Users/me/合同");
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      dialog: { chooseDirectory },
    };
    api.addSource.mockResolvedValue(source({ id: "new", name: "合同" }));
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    const note = view.container.querySelector(
      'textarea[aria-label="备注（可选）"]',
    ) as HTMLTextAreaElement;
    expect(note).toBeTruthy();
    await changeValue(note, "  2026 年法务部版，优先用它  ");
    await click(buttonByText(view.container, "添加"));
    await flush();
    expect(api.addSource).toHaveBeenLastCalledWith(
      expect.objectContaining({ note: "2026 年法务部版，优先用它" }),
    );
    await unmount(view);

    const second = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    await click(buttonByText(second.container, "把文件夹或文件拖到这里"));
    await flush();
    const blank = second.container.querySelector(
      'textarea[aria-label="备注（可选）"]',
    ) as HTMLTextAreaElement;
    await changeValue(blank, "   ");
    await click(buttonByText(second.container, "添加"));
    await flush();
    const sent = api.addSource.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(sent.note).toBeUndefined();
  });

  it("只写了备注的卡片显示你的备注；抽屉里提供整理入口", async () => {
    const organize = {
      sourceId: "s1",
      status: "idle" as const,
      active: {
        pitch: "",
        guide: "这是用户写的备注：2026 年法务部版",
        highlights: [],
        botIds: [],
        guideOnly: true,
      },
    };
    const view = cardView({ organize });
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("你的备注");
    expect(text).toContain("2026 年法务部版");
    expect(view.container.querySelector('button[aria-label="查看 合同 的资料详情"]')).toBeTruthy();
    await unmount(view);

    const drawer = drawerView({ organize });
    await flush(2);
    expect(drawer.container.textContent).toContain("备注还没整理成说明书");
    expect(drawer.container.textContent).toContain("让超级管理员整理");
  });

  it("抽屉里的深度探索入口在整理中禁用，可用时通知打开说明", async () => {
    const explore = vi.fn();
    const actions: Partial<CardCallbacks> = { onExplore: explore };
    const busy = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "organizing",
          updatedAt: "2026-12-28T00:00:00.000Z",
        },
      },
      actions,
    );
    await flush(1);
    const disabled = buttonByText(busy.container, "深度探索") as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    expect(busy.container.textContent).toContain("正在整理这份资料，等它完成再探索");
    await click(disabled);
    expect(explore).not.toHaveBeenCalled();
    await unmount(busy);

    const ready = drawerView({}, actions);
    await flush(1);
    await click(buttonByText(ready.container, "深度探索"));
    expect(explore).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));
  });

  it("探索运行中可取消，结束时显示新旧对照并可采用或放弃", async () => {
    const cancel = vi.fn();
    const adopt = vi.fn();
    const discard = vi.fn();
    const actions: Partial<CardCallbacks> = {
      onCancelExplore: cancel,
      onAdoptExplore: adopt,
      onDiscardExplore: discard,
    };
    const running = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "ok",
          explore: {
            status: "running",
            requestedAt: "2026-12-28T00:00:00.000Z",
            updatedAt: "2026-12-28T00:00:00.000Z",
          },
        },
      },
      actions,
    );
    await flush(1);
    expect(running.container.textContent).toContain("正在把这份资料整个读透");
    await click(buttonByText(running.container, "取消"));
    expect(cancel).toHaveBeenCalled();
    await unmount(running);

    const review = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "ok",
          active: {
            pitch: "旧定位",
            guide: "旧说明",
            highlights: [],
            botIds: ["b1"],
          },
          explore: {
            status: "review",
            baseGuide: "旧说明",
            proposal: { title: "新标题", pitch: "新定位", guide: "新的说明书全文" },
            compare: [{ id: "s2", title: "报价单" }],
            updatedAt: "2026-12-28T00:00:00.000Z",
          },
        },
      },
      actions,
    );
    await flush(1);
    const text = review.container.textContent ?? "";
    expect(text).toContain("旧定位");
    expect(text).toContain("新定位");
    expect(text).toContain("新的说明书全文");
    expect(text).toContain("已对照 1 份资料");
    await click(buttonByText(review.container, "采用新说明书"));
    expect(adopt).toHaveBeenCalled();
    await click(buttonByText(review.container, "放弃"));
    expect(discard).not.toHaveBeenCalled();
    await click(buttonByText(review.container, "确认放弃"));
    expect(discard).toHaveBeenCalled();
  });

  it("探索等回答时展示问题选项、自填框和跳过，提交后回传答案", async () => {
    const answer = vi.fn();
    const skip = vi.fn();
    const actions: Partial<CardCallbacks> = {
      onAnswerExplore: answer,
      onSkipExplore: skip,
    };
    const question = {
      id: "question:q1",
      taskId: "task-1",
      questions: [
        {
          id: "q1",
          header: "口径",
          question: "合同里哪一版金额是最新的？",
          multiSelect: false,
          allowOther: true,
          options: [
            { label: "最新版", value: "latest" },
            { label: "旧版", value: "old" },
          ],
        },
      ],
    };
    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "ok",
          explore: { status: "waiting", pendingQuestion: question },
        },
      },
      actions,
    );
    await flush(1);
    expect(view.container.textContent).toContain("合同里哪一版金额是最新的？");
    const submit = buttonByText(view.container, "提交回答") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await click(buttonByText(view.container, "最新版"));
    expect((buttonByText(view.container, "提交回答") as HTMLButtonElement).disabled).toBe(false);
    await click(buttonByText(view.container, "提交回答"));
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), question, {
      q1: ["latest"],
    });
    await click(buttonByText(view.container, "跳过这题"));
    expect(skip).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), question);
  });

  it("WarehousePage 在抽屉里点深度探索先弹说明；对比默认关，打开后可选其他资料", async () => {
    api.listSources.mockResolvedValue([
      source({ id: "s1", name: "合同" }),
      source({ id: "s2", name: "报价单", locator: "/tmp/报价单" }),
    ]);
    api.exploreSource.mockResolvedValue(source());
    const view = render(<WarehousePage bots={bots} />);
    await flush(3);
    await click(
      view.container.querySelector('button[aria-label="查看 合同 的资料详情"]') as Element,
    );
    await flush();
    await click(buttonByText(view.container, "深度探索"));
    expect(api.exploreSource).not.toHaveBeenCalled();
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) =>
      (node.textContent ?? "").includes("是否和其他资料对比"),
    ) as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("是否和其他资料对比");
    expect(dialog.textContent).toContain("通常要几分钟");
    const toggle = dialog.querySelector(
      'input[aria-label="是否和其他资料对比"]',
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await click(buttonByText(dialog, "开始深度探索"));
    await flush(2);
    expect(api.exploreSource).toHaveBeenCalledWith("s1", []);
    await unmount(view);

    api.exploreSource.mockClear();
    const second = render(<WarehousePage bots={bots} />);
    await flush(3);
    await click(
      second.container.querySelector('button[aria-label="查看 合同 的资料详情"]') as Element,
    );
    await flush();
    await click(buttonByText(second.container, "深度探索"));
    const nextDialog = [...document.querySelectorAll('[role="dialog"]')].find((node) =>
      (node.textContent ?? "").includes("是否和其他资料对比"),
    ) as HTMLElement;
    await click(nextDialog.querySelector('input[aria-label="是否和其他资料对比"]') as Element);
    const compareBox = [...nextDialog.querySelectorAll("label")]
      .find((label) => (label.textContent ?? "").includes("报价单"))
      ?.querySelector("input") as HTMLInputElement;
    expect(compareBox).toBeTruthy();
    await click(compareBox);
    await click(buttonByText(nextDialog, "开始深度探索"));
    await flush(2);
    expect(api.exploreSource).toHaveBeenCalledWith("s1", ["s2"]);
  });

  it("抽屉编辑只有备注的说明书时带 guideOnly，冲突时把后端提示报出来", async () => {
    const onChanged = vi.fn();
    api.editOrganize.mockReset().mockResolvedValue({});
    const view = drawerView(
      {
        organize: {
          sourceId: "s1",
          status: "idle",
          active: {
            title: "",
            tags: [],
            pitch: "",
            guide: "用户写的备注",
            highlights: [],
            botIds: [],
            guideOnly: true,
          },
          updatedAt: "2026-12-28T00:00:00.000Z",
        },
      },
      {},
      { onChanged },
    );
    await flush(2);
    expect(view.container.textContent).toContain("还没整理出一句话定位");
    await click(buttonByText(view.container, "编辑"));
    const dialog = editorDialog(view.container) as HTMLElement;
    const guide = dialog.querySelector('textarea[aria-label="说明书"]') as HTMLTextAreaElement;
    await changeValue(guide, "用户改过的备注");
    await click(buttonByText(dialog, "保存"));
    await flush(2);
    expect(api.editOrganize).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ guide: "用户改过的备注", guideOnly: true }),
    );
    await unmount(view);

    api.editOrganize.mockRejectedValue(new Error("这份资料刚被更新过，请刷新后再试"));
    (toast.error as ReturnType<typeof vi.fn>).mockClear();
    const conflict = drawerView({
      organize: {
        sourceId: "s1",
        status: "ok",
        active: { pitch: "定位", guide: "旧说明", highlights: [], botIds: [] },
        updatedAt: "2026-12-28T00:00:00.000Z",
      },
    });
    await flush(2);
    await click(buttonByText(conflict.container, "编辑"));
    await click(buttonByText(editorDialog(conflict.container) as HTMLElement, "保存"));
    await flush(2);
    expect(toast.error).toHaveBeenCalledWith("这份资料刚被更新过，请刷新后再试");
  });
});
