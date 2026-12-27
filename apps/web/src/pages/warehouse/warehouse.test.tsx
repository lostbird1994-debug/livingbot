// @vitest-environment jsdom

import type { Bot } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WarehousePage } from "../WarehousePage";
import { AddSourceDialog } from "./AddSourceDialog";
import { InsideDrawer } from "./InsideDrawer";
import { type CardCallbacks, SourceCard, SourceMenu } from "./SourceCard";
import type { WarehouseSource } from "./types";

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
  listRoots: vi.fn(),
  scanRoot: vi.fn(),
  readIntegrations: vi.fn(),
  saveFeishuCredentials: vi.fn(),
  selectFeishuBot: vi.fn(),
  organizeSource: vi.fn(),
  confirmOrganize: vi.fn(),
  editOrganize: vi.fn(),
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
};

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

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").replace(/\s+/g, "").includes(text),
  );
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found as HTMLButtonElement;
}

/** The centered editor dialog (portaled to body; the drawer itself is also role="dialog"). */
function editorDialog(_container: HTMLElement): HTMLElement | null {
  return document.querySelector('input[aria-label="一句话定位"]')?.closest('[role="dialog"]') ?? null;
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
  api.listRoots.mockReset().mockResolvedValue([]);
  api.scanRoot.mockReset().mockResolvedValue([]);
  api.readIntegrations.mockReset().mockResolvedValue({
    feishu: { configured: true, source: "manual", connected: [] },
  });
  api.saveFeishuCredentials.mockReset();
  api.selectFeishuBot.mockReset();
  api.organizeSource.mockReset();
  api.confirmOrganize.mockReset();
  api.editOrganize.mockReset();
  api.readWarehouseSettings.mockReset().mockResolvedValue({ curatorBotId: "b1", bots: [] });
  api.saveWarehouseSettings.mockReset();
  vi.stubGlobal("open", vi.fn());
  delete (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop;
});

afterEach(async () => {
  for (const entry of [...mounted]) await unmount(entry);
});

describe("卡片异常行", () => {
  it("扫描中只显示正在建立目录，不叠着找不到原件或刷新缺失", async () => {
    const view = render(
      <SourceCard
        source={source({ status: "scanning", error: "旧错误", missed: 4 })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const text = (view.container.textContent ?? "").replace(/\s+/g, "");
    expect(text).toContain("正在建立目录");
    expect(text).not.toContain("找不到原件");
    expect(text).not.toContain("刷新时");
  });

  it("缺失时显示找不到原件和重新定位入口", async () => {
    const view = render(
      <SourceCard
        source={source({ status: "missing" })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("找不到原件");
    expect(text).toContain("重新定位");
    expect(text).not.toContain("正在建立目录");
  });
});

describe("WarehousePage", () => {
  it("没有来源时只有一句说明和唯一的添加按钮", async () => {
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    const text = view.container.textContent ?? "";
    expect(view.container.querySelectorAll("button").length).toBe(1);
    expect(buttonByText(view.container, "添加路径")).toBeTruthy();
    expect(text).not.toContain("个来源");
    expect(text).not.toContain("只看项目");
    expect(text).not.toContain("精简");
  });

  it("详细/精简切换会写入 localStorage，并在重新打开时恢复", async () => {
    api.listSources.mockResolvedValue([
      source(),
      source({ id: "s2", name: "官网", kind: "web", locator: "https://example.com" }),
    ]);
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    expect(view.container.textContent).not.toContain("个来源");
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(2);

    await click(buttonByText(view.container, "精简"));
    expect(window.localStorage.getItem("lb-warehouse-view")).toBe("compact");
    expect(buttonByText(view.container, "精简").getAttribute("aria-pressed")).toBe("true");
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(2);

    await unmount(view);
    const reopened = render(<WarehousePage bots={bots} />);
    await flush();
    expect(buttonByText(reopened.container, "精简").getAttribute("aria-pressed")).toBe("true");

    await click(buttonByText(reopened.container, "详细"));
    expect(window.localStorage.getItem("lb-warehouse-view")).toBe("detail");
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
    const allOption = [...view.container.querySelectorAll('[role="menuitemradio"]')].find(
      (item) => (item.textContent ?? "").includes("全部分类"),
    );
    await click(allOption!);
    expect(view.container.querySelectorAll("[data-source-id]").length).toBe(3);
    expect(view.container.textContent).not.toContain("个来源");
  });

  it("自动扫描是勾选框，点击后保存设置", async () => {
    api.listSources.mockResolvedValue([source()]);
    api.saveWarehouseSettings.mockResolvedValue({
      curatorBotId: "b1",
      bots: [],
      autoScanOnAdd: false,
    });
    const view = render(<WarehousePage bots={bots} />);
    await flush();
    const checkbox = view.container.querySelector(
      'input[type="checkbox"][aria-label="自动扫描"]',
    ) as HTMLInputElement | null;
    expect(checkbox).toBeTruthy();
    expect(checkbox?.checked).toBe(true);
    expect(view.container.textContent).not.toContain("加入后自动建档");

    await click(checkbox!);
    await flush();
    expect(api.saveWarehouseSettings).toHaveBeenCalledWith({ autoScanOnAdd: false });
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

describe("添加路径弹窗", () => {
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

  it("本地/内网链接被拒并给中文原因；飞书链接没配凭证时就地出现 App ID/App Secret", async () => {
    api.readIntegrations.mockResolvedValue({
      feishu: { configured: false, source: "none", connected: [] },
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector(
      'input[aria-label="飞书链接"]',
    ) as HTMLInputElement;

    await changeValue(linkInput, "http://127.0.0.1:8080");
    await click(buttonByText(view.container, "识别"));
    expect(view.container.textContent).toContain("这个地址是本机或内网地址，收不进来");
    expect(view.container.querySelector('input[aria-label="名称"]')).toBeNull();

    await changeValue(linkInput, "https://acme.feishu.cn/base/abc123");
    await click(buttonByText(view.container, "识别"));
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("新多维表格");
    expect(view.container.textContent).toContain("飞书表格");
    expect(view.container.textContent).toContain("还没配置飞书应用凭证");
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeTruthy();
    expect(view.container.querySelector('input[aria-label="App Secret"]')).toBeTruthy();
  });

  it("飞书没配凭证时可选用已连接飞书的 Bot 应用，手填凭证折叠起来", async () => {
    api.readIntegrations.mockResolvedValueOnce({
      feishu: {
        configured: false,
        source: "none",
        connected: [{ botId: "b1", botName: "飞书经理", appId: "cli_aa1c" }],
      },
    });
    api.selectFeishuBot.mockResolvedValue({
      feishu: {
        configured: true,
        source: "connected",
        botId: "b1",
        connected: [{ botId: "b1", botName: "飞书经理", appId: "cli_aa1c" }],
      },
    });
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector(
      'input[aria-label="飞书链接"]',
    ) as HTMLInputElement;
    await changeValue(linkInput, "https://acme.feishu.cn/base/abc123");
    await click(buttonByText(view.container, "识别"));
    await flush();

    // The connected Bot is the primary choice; manual credentials stay folded away.
    expect(view.container.textContent).toContain("还没配置飞书应用凭证");
    expect(view.container.textContent).toContain("用这个");
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeNull();
    await click(buttonByText(view.container, "手动填写"));
    expect(view.container.querySelector('input[aria-label="App ID"]')).toBeTruthy();
    expect(view.container.querySelector('input[aria-label="App Secret"]')).toBeTruthy();

    await click(buttonByText(view.container, "用这个"));
    await flush();
    expect(api.selectFeishuBot).toHaveBeenCalledWith("b1");
    expect(view.container.textContent).not.toContain("还没配置飞书应用凭证");
  });

  it("网页链接识别为网页来源", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector(
      'input[aria-label="飞书链接"]',
    ) as HTMLInputElement;
    await changeValue(linkInput, "https://www.example.com/guide");
    await click(buttonByText(view.container, "识别"));
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("example.com");
    expect(view.container.textContent).toContain("网页");
    expect(view.container.textContent).not.toContain("还没配置飞书应用凭证");
  });

  it("妙搭链接识别为妙搭应用，并提示需要登录飞书", async () => {
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    const linkInput = view.container.querySelector(
      'input[aria-label="飞书链接"]',
    ) as HTMLInputElement;
    await changeValue(linkInput, "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm");
    await click(buttonByText(view.container, "识别"));
    await flush();
    const nameInput = view.container.querySelector(
      'input[aria-label="名称"]',
    ) as HTMLInputElement | null;
    expect(nameInput?.value).toBe("hon-flex.feishuapp.com");
    const text = view.container.textContent ?? "";
    expect(text).toContain("妙搭应用");
    expect(text).toContain("需要登录飞书才能打开");
    expect(text).not.toContain("还没配置飞书应用凭证");
  });

  it("扫代码目录进入扫描本机项目步骤并列出候选", async () => {
    api.listRoots.mockResolvedValue([
      { id: "r1", path: "/Users/me/code", addedAt: "2026-12-20T00:00:00.000Z" },
    ]);
    api.scanRoot.mockResolvedValue([
      {
        path: "/Users/me/code/demo",
        name: "demo",
        markers: [".git", "package.json"],
        branch: "main",
        dirtyCount: 0,
        startCommand: "pnpm dev",
      },
    ]);
    const view = render(<AddSourceDialog bots={bots} onClose={vi.fn()} onAdded={vi.fn()} />);
    await click(buttonByText(view.container, "扫代码目录"));
    await flush(6);
    expect(view.container.querySelector("h2")?.textContent).toBe("扫描本机项目");
    expect(api.scanRoot).toHaveBeenCalledWith({ rootId: "r1" });
    expect(view.container.textContent).toContain("找到 1 个候选项目");
    const row = view.container.querySelector('[role="checkbox"]') as HTMLButtonElement;
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(buttonByText(view.container, "收进来").textContent).toContain("收进来（1）");
    await click(row);
    expect(row.getAttribute("aria-checked")).toBe("false");
    expect(buttonByText(view.container, "收进来").textContent).toContain("收进来（0）");
  });
});

describe("Bot 整理", () => {
  const organizeBase = {
    sourceId: "s1",
    status: "ok" as const,
    active: {
      pitch: "团队合同与模板都在这里",
      guide: "# 内容\n- 合同模板\n- 已签合同",
      highlights: [],
      botIds: [],
    },
    updatedAt: "2026-12-26T00:00:00.000Z",
  };

  it("卡片正文只显示一句话定位，不再拉取原始目录", async () => {
    const onInside = vi.fn();
    const view = render(
      <SourceCard
        source={source({ organize: organizeBase })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={{ ...noopActions, onInside }}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("团队合同与模板都在这里");
    expect(text).toContain("重点 0 处");
    expect(text).not.toContain("里面有什么");
    expect(api.sourceMap).not.toHaveBeenCalled();

    await click(buttonByText(view.container, "资料详情"));
    expect(onInside).toHaveBeenCalled();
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
    const card = render(
      <SourceCard
        source={project}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const cardText = card.container.textContent ?? "";
    expect(cardText).toContain("团队合同与模板都在这里");
    expect(cardText).not.toContain("处未提交");
    expect(cardText).not.toContain("没找到启动命令");
    expect(cardText).not.toContain("数据范围改为按角色判定");
    await unmount(card);

    const drawer = render(
      <InsideDrawer source={project} curatorName="超级管理员" onClose={() => {}} />,
    );
    await flush(2);
    const drawerText = drawer.container.textContent ?? "";
    expect(drawerText).toContain("项目状态");
    expect(drawerText).toContain("main");
    expect(drawerText).toContain("28 处未提交");
    expect(drawerText).toContain("没找到启动命令");
    expect(drawerText).toContain("数据范围改为按角色判定");
    expect(drawerText).toContain("829 个文件");
  });

  it("妙搭应用卡片不写说明文字，和别的来源一样显示整理区", async () => {
    const base = source({
      kind: "miaoda",
      name: "hon-flex.feishuapp.com",
      locator: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
      stats: {},
      organize: organizeBase,
    });
    const view = render(
      <SourceCard
        source={base}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("妙搭应用");
    expect(text).toContain("团队合同与模板都在这里");
    expect(text).not.toContain("读不到它的目录");
    await unmount(view);

    const bare = render(
      <SourceCard
        source={{ ...base, organize: undefined }}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const bareText = bare.container.textContent ?? "";
    expect(bareText).toContain("妙搭应用");
    expect(bareText).toContain("还没整理");
    expect(bareText).toContain("让超级管理员整理");
    expect(bareText).not.toContain("读不到它的目录");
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

    const drawer = render(
      <InsideDrawer
        source={source({ organize: organizeBase })}
        curatorName="超级管理员"
        onClose={() => {}}
      />,
    );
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
    expect(view.container.textContent).toContain("让超级管理员整理");

    await click(buttonByText(view.container, "添加路径"));
    await flush();
    await click(buttonByText(view.container, "把文件夹或文件拖到这里"));
    await flush();
    expect(view.container.textContent).toContain("谁能用");
    expect(view.container.querySelector('button[aria-label="超级管理员"]')).toBeNull();
    expect(view.container.querySelector('button[aria-label="飞书经理"]')).toBeTruthy();
  });

  it("整理生效后卡片显示新标题和可点的标签，左下角不再显示时间", async () => {
    const onTag = vi.fn();
    const view = render(
      <SourceCard
        source={source({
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
        })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={{ ...noopActions, onTag }}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("燧弘存货看板");
    expect(text).not.toContain("hon-flex.feishuapp.cn");
    expect(text).toContain("#财务");
    expect(text).toContain("#看板");
    expect(text).not.toContain("更新");
    expect(view.container.querySelector('button[aria-label="打开 燧弘存货看板"]')).toBeTruthy();

    await click(buttonByText(view.container, "#财务"));
    expect(onTag).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "财务");
  });

  it("待确认时卡片内联确认，改一下可编辑标题、标签和一句话再确认", async () => {
    const confirm = vi.fn();
    const onInside = vi.fn();
    const actions: CardCallbacks = { ...noopActions, onConfirm: confirm, onInside };
    const proposal = {
      title: "合同模板库",
      tags: ["法务"],
      pitch: "合同归档与模板",
      guide: "# 内容\n- 合同",
      highlights: [],
      botIds: [],
    };
    const view = render(
      <SourceCard
        source={source({
          organize: {
            sourceId: "s1",
            status: "review",
            proposal,
            updatedAt: "2026-12-26T00:00:00.000Z",
          },
        })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={actions}
      />,
    );
    await flush(1);
    expect(view.container.textContent).toContain("超级管理员整理好了，等你确认");
    expect(view.container.textContent).toContain("合同模板库");
    expect(view.container.textContent).toContain("合同归档与模板");
    expect(view.container.textContent).toContain("#法务");
    // 确认前卡片标题仍是原名，确认后才换成新标题
    expect(view.container.textContent).toContain("合同");

    await click(buttonByText(view.container, "查看说明书"));
    expect(onInside).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));

    await click(buttonByText(view.container, "对，就这样"));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), undefined);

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
    const view = render(
      <InsideDrawer
        source={source({
          organize: {
            sourceId: "s1",
            status: "review",
            proposal,
            updatedAt: "2026-12-26T00:00:00.000Z",
          },
        })}
        bots={bots}
        curatorName="超级管理员"
        onClose={() => {}}
        onConfirm={confirm}
      />,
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
    expect(confirm).toHaveBeenCalledWith();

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
    expect(confirm).toHaveBeenLastCalledWith({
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
    const view = render(
      <InsideDrawer
        source={source({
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
        })}
        bots={bots}
        curatorName="超级管理员"
        onClose={() => {}}
        onChanged={onChanged}
      />,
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
    });
    expect(onChanged).toHaveBeenCalled();
    expect(editorDialog(view.container)).toBeNull();
  });

  it("重整理待确认时抽屉先显示新版本，并提示会替换当前版本", async () => {
    const view = render(
      <InsideDrawer
        source={source({
          organize: {
            sourceId: "s1",
            status: "review",
            active: { pitch: "旧定位", guide: "# 旧说明", highlights: [], botIds: [] },
            proposal: { pitch: "新定位", guide: "# 新说明", highlights: [], botIds: [] },
            updatedAt: "2026-12-26T00:00:00.000Z",
          },
        })}
        bots={bots}
        curatorName="超级管理员"
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    await flush(2);
    const text = view.container.textContent ?? "";
    expect(text).toContain("新定位");
    expect(text).toContain("新说明");
    expect(text).toContain("确认后会替换当前生效的版本（旧定位）");
  });

  it("妙搭应用的读不到目录说明只出现在抽屉的空状态里", async () => {
    const withGuide = render(
      <InsideDrawer
        source={source({ kind: "miaoda", stats: {}, organize: organizeBase })}
        bots={bots}
        curatorName="超级管理员"
        onClose={() => {}}
      />,
    );
    await flush(2);
    expect(withGuide.container.textContent).toContain("团队合同与模板都在这里");
    expect(withGuide.container.textContent).not.toContain("读不到它的目录");
    await unmount(withGuide);

    const empty = render(
      <InsideDrawer
        source={source({ kind: "miaoda", stats: {}, organize: undefined })}
        bots={bots}
        curatorName="超级管理员"
        onClose={() => {}}
      />,
    );
    await flush(2);
    const text = empty.container.textContent ?? "";
    expect(text).toContain("需要登录飞书才能打开");
    expect(text).toContain("读不到它的目录");
  });

  it("整理中在卡片上显示整理人正在翻看", async () => {
    const view = render(
      <SourceCard
        source={source({
          organize: {
            sourceId: "s1",
            status: "organizing",
            updatedAt: "2026-12-26T00:00:00.000Z",
          },
        })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    expect(view.container.textContent).toContain("超级管理员正在翻看这份资料");
  });

  it("重整理失败时仍可确认原提案，并把断连报错说成人话", async () => {
    const confirm = vi.fn();
    const actions: CardCallbacks = { ...noopActions, onConfirm: confirm };
    const view = render(
      <SourceCard
        source={source({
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
        })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={actions}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("合同归档与模板");
    expect(text).toContain("暂时没连上");
    expect(text).not.toContain("gateway not connected");
    await click(buttonByText(view.container, "对，就这样"));
    expect(confirm).toHaveBeenCalled();
  });

  it("确认卡片写明授权范围与将替换的生效版本", async () => {
    const view = render(
      <SourceCard
        source={source({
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
        })}
        bots={bots}
        curatorName="超级管理员"
        menuOpen={false}
        whoOpen={false}
        actions={noopActions}
      />,
    );
    await flush(1);
    const text = view.container.textContent ?? "";
    expect(text).toContain("给 2 个 Bot 用（新增：开发助手）");
    expect(text).toContain("确认后会替换现在生效的版本");
  });
});
