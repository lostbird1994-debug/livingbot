// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ find: vi.fn(), fileInfo: vi.fn() }));
vi.mock("../../lib/query", () => ({
  useSpaceQueries: () => ({
    threads: {
      find: { queryKey: ({ input }: any) => ["test-user", "test-space", "find", input] },
      fileInfo: { queryKey: ({ input }: any) => ["local", input] },
    },
    artifacts: { fileInfo: { queryKey: ({ input }: any) => ["artifact", input] } },
  }),
}));
vi.mock("../../lib/user-error", () => ({ errorText: (e: any) => e.message }));
vi.mock("../../lib/use-artifact-image", () => ({ useArtifactImage: () => null }));
vi.mock("../../components/ArtifactFileCard", () => ({
  ArtifactFileCard: ({ name, sourceAvailable }: any) => (
    <div>
      {name}
      {sourceAvailable ? <button type="button">源文件夹</button> : null}
    </div>
  ),
}));
vi.mock("../../components/DeliveryFileCard", () => ({
  DeliveryFileCard: ({ name, status }: any) => (
    <div>
      {name}
      {status}
    </div>
  ),
}));
vi.mock("../../components/ImageLightbox", () => ({ ImageLightbox: () => null }));
vi.mock("../../components/UserAvatar", () => ({
  UserAvatar: () => <span data-testid="user-avatar" />,
}));
vi.mock("../../lib/user-profile", () => ({
  useUserProfile: () => ({ name: "温卓霖", avatar: "data:image/png;base64,x", userDoc: "" }),
}));
vi.mock("../../components/FileTypeIcon", () => ({
  FileTypeIcon: () => <span />,
  fileTypeColor: () => "text-file-document",
}));
vi.mock("@livingbot/ui-web", () => ({
  BotAvatar: () => <span />,
  Button: ({ children, variant, size, ...rest }: any) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  Dialog: ({ children, open }: any) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  NativeSelect: ({ children, ...rest }: any) => <select {...rest}>{children}</select>,
  NativeSelectOption: ({ children, ...rest }: any) => <option {...rest}>{children}</option>,
  Popover: ({ children }: any) => <div>{children}</div>,
  PopoverContent: ({ children }: any) => <div>{children}</div>,
  PopoverTrigger: ({ children, render }: any) =>
    render ? <div>{children}</div> : <button type="button">{children}</button>,
  Spinner: () => <span>loading</span>,
  cn: (...values: any[]) => values.filter(Boolean).join(" "),
}));

import { ConversationFindPanel } from "./conversation-find-panel";

let cleanup: () => Promise<void> = async () => {};
afterEach(async () => {
  await cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function setup(onOpenLink?: (url: string) => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const jump = vi.fn(async () => {}),
    close = vi.fn();
  let botId = "bot-a",
    open = true;
  async function render() {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ConversationFindPanel
            key={botId}
            rpc={{ threads: api, artifacts: api } as never}
            target={{ botId }}
            title="研究助手"
            people={[{ id: "bot-a", name: "研究助手", color: "#7c8aff" }]}
            open={open}
            onClose={close}
            onJump={jump}
            onOpenLink={onOpenLink}
          />
        </QueryClientProvider>,
      ),
    );
    await act(async () => new Promise((r) => setTimeout(r, 20)));
  }
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  };
  await render();
  const click = async (text: string) => {
    const b = [...host.querySelectorAll("button")].find((b) => b.textContent === text);
    expect(b).toBeTruthy();
    await act(async () => b!.click());
    await act(async () => new Promise((r) => setTimeout(r, 20)));
  };
  return {
    host,
    jump,
    close,
    click,
    render,
    switchBot: async (id: string) => {
      botId = id;
      await render();
    },
    setOpen: async (v: boolean) => {
      open = v;
      await render();
    },
  };
}
it("names the conversation and browses its files from the real entry", async () => {
  api.find.mockResolvedValue({
    items: ["a", "b"].map((id, i) => ({
      kind: "file",
      id,
      messageId: id,
      seq: i,
      role: "bot",
      senderName: "研究助手",
      createdAt: "2026-11-10T10:00:00Z",
      artifactId: id,
      name: "same.xlsx",
      mimeType: "application/octet-stream",
      size: 10,
    })),
    nextBefore: null,
  });
  api.fileInfo.mockResolvedValue({ sourcePath: null });
  const f = await setup();
  expect(f.host.textContent).toContain("与「研究助手」的聊天记录");
  // The window opens on the record itself, not on an empty prompt.
  expect(api.find.mock.calls[0]?.[0]).toMatchObject({ mode: "messages", query: "" });
  await f.click("文件");
  expect(f.host.textContent?.match(/same.xlsx/g)).toHaveLength(2);
  expect(f.host.textContent).not.toContain("源文件夹");
  const original = [...f.host.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === "查看原消息",
  );
  await act(async () => original!.click());
  expect(f.jump).toHaveBeenCalledWith("a");
  expect(f.close).toHaveBeenCalled();
});
it("asks for each tab's own kind of record", async () => {
  api.find.mockResolvedValue({ items: [], nextBefore: null });
  const f = await setup();
  await f.click("图片与视频");
  expect(api.find.mock.calls.at(-1)?.[0]).toMatchObject({ mode: "media" });
  await f.click("链接");
  expect(api.find.mock.calls.at(-1)?.[0]).toMatchObject({ mode: "links" });
  expect(f.host.textContent).toContain("这段对话里还没有出现过链接");
});
it("opens a found link the way the conversation opens its own links", async () => {
  api.find.mockResolvedValue({
    items: [
      {
        kind: "link",
        id: "m1:0",
        messageId: "m1",
        seq: 1,
        role: "bot",
        senderName: "研究助手",
        createdAt: "2026-11-10T10:00:00Z",
        url: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
        title: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
        host: "hon-flex.feishuapp.com",
      },
    ],
    nextBefore: null,
  });
  const openLink = vi.fn();
  const f = await setup(openLink);
  await f.click("链接");
  const row = f.host.querySelector("a");
  expect(row?.getAttribute("href")).toBe("https://hon-flex.feishuapp.com/app/app_17kyfgqgunm");
  await act(async () => row!.click());
  expect(openLink).toHaveBeenCalledWith("https://hon-flex.feishuapp.com/app/app_17kyfgqgunm");
  expect(f.close).toHaveBeenCalled();
});
it("filters by a day picked in the calendar and shows that day as a chip", async () => {
  api.find.mockResolvedValue({ items: [], nextBefore: null });
  const f = await setup();
  const first = [...f.host.querySelectorAll("button")].find((b) =>
    /月1日$/.test(b.getAttribute("aria-label") ?? ""),
  );
  expect(first).toBeTruthy();
  await act(async () => first!.click());
  await f.click("确定");
  const args = api.find.mock.calls.at(-1)?.[0];
  // The day is the reader's own day, so it is compared in local time rather than UTC.
  expect(new Date(args.from).getDate()).toBe(1);
  expect(new Date(args.from).getHours()).toBe(0);
  expect(new Date(args.to).getHours()).toBe(23);
  expect(f.host.textContent).toContain("1日");
  const clear = [...f.host.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") ?? "").startsWith("取消筛选"),
  );
  await act(async () => clear!.click());
  expect(f.host.textContent).not.toContain("1日");
});
it("shows failure and retries rather than claiming there are no files", async () => {
  // The window opens on the record, so only the file tab is made to fail here.
  let failing = true;
  api.find.mockImplementation(async (input: any) =>
    failing && input.mode === "files"
      ? Promise.reject(Error("offline"))
      : { items: [], nextBefore: null },
  );
  const f = await setup();
  await f.click("文件");
  expect(f.host.textContent).toContain("查找失败");
  expect(f.host.textContent).not.toContain("还没有收发过文件");
  failing = false;
  await f.click("重试");
  expect(f.host.textContent).toContain("还没有收发过文件");
});
it("does not claim an empty end when older pages remain", async () => {
  api.find.mockResolvedValue({ items: [], nextBefore: 100 });
  const f = await setup();
  await f.click("文件");
  expect(f.host.textContent).toContain("继续查找较早记录");
  await f.click("继续查找较早记录");
  expect(api.find.mock.calls.at(-1)?.[0]).toMatchObject({ before: 100 });
});
it("groups message results by day, stamps the minute and counts what is shown", async () => {
  api.find.mockResolvedValue({
    items: [
      {
        kind: "message",
        id: "m2",
        messageId: "m2",
        seq: 2,
        role: "bot",
        senderName: "研究助手",
        createdAt: "2026-11-10T10:20:00",
        snippet: "查到了报告",
      },
      {
        kind: "message",
        id: "m1",
        messageId: "m1",
        seq: 1,
        role: "user",
        senderName: "你",
        createdAt: "2026-11-09T09:05:00",
        snippet: "无锡指标",
      },
    ],
    nextBefore: null,
  });
  const f = await setup();
  expect(f.host.textContent).toContain("11月10日 星期二");
  expect(f.host.textContent).toContain("11月9日 星期一");
  expect(f.host.textContent).toContain("10:20");
  expect(f.host.textContent).toContain("共 2 条聊天记录");
  // The user's own rows carry their picture and their profile name, never a "我" stand-in.
  expect(f.host.querySelectorAll('[data-testid="user-avatar"]')).toHaveLength(1);
  expect(f.host.textContent).toContain("温卓霖");
  expect(f.host.textContent).not.toContain("我");
  expect(f.host.textContent).not.toContain("你");
  const row = f.host.querySelector('[aria-label^="查看原消息"]');
  expect(row?.className).toContain("hover:bg-accent");
});
it("drops prior bot results when the conversation changes", async () => {
  api.find.mockResolvedValue({ items: [], nextBefore: null });
  const f = await setup();
  await f.click("文件");
  await f.switchBot("bot-b");
  expect(api.find.mock.calls.at(-1)?.[0]).toMatchObject({ botId: "bot-b", mode: "messages" });
  expect(f.host.querySelector('[aria-label="搜索聊天记录"]')).toBeTruthy();
});
