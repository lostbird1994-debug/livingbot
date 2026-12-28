// @vitest-environment jsdom

import type { Bot, SearchHit, SearchMessageGroup } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
// The Lingui Babel macro rewrites <Trans> into the runtime `<Trans>` from
// @lingui/react with a `message` template and `values`; render it without an I18nProvider.
vi.mock("@lingui/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lingui/react")>();
  return {
    ...actual,
    Trans: ({
      message,
      values,
    }: {
      message?: string;
      values?: Record<string, unknown>;
      children?: ReactNode;
    }) => (
      <>
        {message
          ? message.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? ""))
          : null}
      </>
    ),
  };
});

import { cleanSnippet, SpaceSearchResults } from "./SpaceSearch";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function file(artifactId: string): SearchHit {
  return {
    kind: "file",
    botId: "bot-1",
    botName: "Scout",
    title: `${artifactId}.png`,
    snippet: "image/png, 10 bytes",
    messageId: "message-1",
    seq: 4,
    artifactId,
    conversationId: "conv-1",
    createdAt: 1_700_000_000_000,
  };
}

function messageHit(id: string, snippet: string): SearchHit {
  return {
    kind: "message",
    botId: "bot-1",
    botName: "Scout",
    title: "Scout",
    snippet,
    messageId: id,
    conversationId: "conv-1",
    createdAt: 1_700_000_000_000 + Number(id.replace(/\D/g, "")),
    role: "assistant",
  };
}

function render(
  props: Partial<Parameters<typeof SpaceSearchResults>[0]> & { query: string },
) {
  return root.render(
    <SpaceSearchResults
      conversations={[]}
      messageGroups={[]}
      files={[]}
      loading={false}
      onSelect={() => {}}
      {...props}
    />,
  );
}

it("renders every file sent in one message without duplicate-key errors", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => render({ query: "artifact", files: [file("artifact-1"), file("artifact-2")] }));
  expect(error).not.toHaveBeenCalled();
  expect(container.querySelectorAll("button")).toHaveLength(2);
  expect(container.querySelector("button")?.textContent).toContain("artifact-1.png");
});

it("highlights the keyword and expands a grouped chat history result", async () => {
  const group: SearchMessageGroup = {
    conversationId: "conv-1",
    kind: "private",
    botId: "bot-1",
    botName: "Scout",
    title: "Scout",
    total: 4,
    latestAt: 1_700_000_000_004,
    hits: [
      messageHit("m1", "关于合同的第一条"),
      messageHit("m2", "关于合同的第二条"),
      messageHit("m3", "关于合同的第三条"),
      messageHit("m4", "关于合同的第四条"),
    ],
  };
  await act(async () => render({ query: "合同", messageGroups: [group] }));
  expect(container.querySelector('[data-testid="search-section-messages"]')).not.toBeNull();
  expect(container.textContent).toContain("4 matching messages");
  expect(container.querySelectorAll("mark")).toHaveLength(3);
  expect(container.querySelector("mark")?.textContent).toBe("合同");

  const toggle = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("View all (4)"),
  );
  expect(toggle).toBeTruthy();
  await act(async () => toggle!.click());
  expect(container.querySelectorAll("mark")).toHaveLength(4);
  expect(container.textContent).toContain("Show less");
});

it("lists matching conversations above the chat-history hits", async () => {
  const conversation: SearchHit = {
    kind: "conversation",
    botId: "bot-1",
    botName: "Scout",
    title: "Scout",
    snippet: "",
    conversationId: "conv-1",
  };
  await act(async () => render({ query: "Sco", conversations: [conversation] }));
  expect(container.querySelector('[data-testid="search-section-conversations"]')).not.toBeNull();
  expect(container.querySelector("mark")?.textContent).toBe("Sco");
});

it("strips markdown noise from snippets before they are shown", () => {
  expect(cleanSnippet("## 标题\n- **重点** 内容 `code` [链接](https://example.com)")).toBe(
    "标题 重点 内容 code 链接",
  );
  expect(cleanSnippet("image ![图](x.png) <b>粗体</b>")).toBe("image 图 粗体");
});

it("renders the real bot avatar in chat-history headers and keeps dates in that row", async () => {
  const group: SearchMessageGroup = {
    conversationId: "conv-1",
    kind: "private",
    botId: "bot-1",
    botName: "Scout",
    title: "Scout",
    total: 1,
    latestAt: 1_700_000_000_000,
    hits: [messageHit("m1", "关于合同的一条")],
  };
  const bots = [{ id: "bot-1", color: "#3366ff" } as Bot];
  await act(async () => render({ query: "合同", messageGroups: [group], bots }));
  const card = container.querySelector('[data-testid="search-group-conv-1"]');
  expect(
    card?.querySelector(".livingbot-organic-avatar, .livingbot-bot-avatar, .livingbot-logo-avatar"),
  ).not.toBeNull();
  const buttons = [...(card?.querySelectorAll("button") ?? [])];
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.textContent).toBe("关于合同的一条");
});
