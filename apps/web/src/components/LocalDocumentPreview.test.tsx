// @vitest-environment jsdom
import type { ThreadMessage } from "@livingbot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalDocumentPreview } from "./LocalDocumentPreview";

const state = vi.hoisted(() => ({
  pinned: false,
  request: vi.fn(async () => ({ html: "<h1>widget</h1>" })),
}));

vi.mock("../lib/board-presence", () => ({
  requestOpenBoard: vi.fn(),
  useBoardHasWidget: () => state.pinned,
}));
vi.mock("../lib/local-workbench", () => ({
  localPreviewClient: { origin: "http://127.0.0.1", request: state.request, send: vi.fn() },
}));
vi.mock("../lib/widget-prompt", () => ({
  readWidgetPrompt: () => undefined,
  saveWidgetPrompt: vi.fn(),
}));
vi.mock("@livingbot/ui-web/native-preview", () => ({ NativePreviewFrame: () => null }));

let container: HTMLDivElement;
let root: Root;
const message: ThreadMessage = {
  id: "message-1",
  threadId: "thread-1",
  seq: 1,
  role: "bot",
  botId: "bot-1",
  createdAt: "2027-01-02T00:00:00.000Z",
  blocks: [],
};

beforeEach(() => {
  state.pinned = false;
  state.request.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("does not fetch or render the large chat preview after the widget is pinned", async () => {
  state.pinned = true;
  await act(async () => {
    root.render(
      <LocalDocumentPreview
        preview={{ blockId: "widget-1", title: "每日帖子" }}
        message={message}
      />,
    );
  });

  expect(container.textContent).toContain("已固定到看板");
  expect(container.textContent).not.toContain("正在载入预览");
  expect(state.request).not.toHaveBeenCalled();
  expect(container.querySelector("iframe")).toBeNull();
});

it("keeps the preview available before the widget is pinned", async () => {
  await act(async () => {
    root.render(
      <LocalDocumentPreview
        preview={{ blockId: "widget-1", title: "每日帖子" }}
        message={message}
      />,
    );
  });
  expect(state.request).toHaveBeenCalledWith("/api/messages/message-1/widgets/widget-1");
});
