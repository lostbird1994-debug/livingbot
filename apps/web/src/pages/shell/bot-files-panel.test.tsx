// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const files = vi.hoisted(() => vi.fn());
const fileAction = vi.hoisted(() => vi.fn());
vi.mock("../../lib/rpc", () => {
  const client = { computer: { files, fileAction } };
  return { rpc: client, createSpaceRpc: () => client, rpcForSpace: () => client,
    selectedSpaceId: () => "space-a" };
});
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
import { QueryUserProvider } from "../../lib/query";
import { DocumentTabsProvider } from "../../lib/document-tabs";
import type { OpenDocument } from "../../lib/document-tabs";
import { SpaceRpcProvider } from "../../lib/space-rpc";
import { BotFilesPanel } from "./bot-files-panel";

it("previews what the panel can draw and hands the rest to macOS", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  files.mockReset();
  fileAction.mockReset();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const opened: OpenDocument[] = [];
  try {
    files.mockResolvedValueOnce([
      { path: "bots/bot-a/AGENTS.md", kind: "file", size: 10 },
      { path: "bots/bot-a/diagram.png", kind: "file", size: 20 },
      { path: "bots/bot-a/bundle.zip", kind: "file", size: 30 },
    ]);
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-a">
          <SpaceRpcProvider spaceId="space-a">
            <DocumentTabsProvider value={(document) => opened.push(document)}>
              <BotFilesPanel botId="bot-a" />
            </DocumentTabsProvider>
          </SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    ));
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
    const markdown = host.querySelector<HTMLElement>('[title="bots/bot-a/AGENTS.md"]')!;
    await act(async () => markdown.click());
    expect(opened).toEqual([{
      kind: "workspace", name: "AGENTS.md", target: { botId: "bot-a" },
      botId: "bot-a", path: "bots/bot-a/AGENTS.md",
    }]);
    expect(fileAction).not.toHaveBeenCalled();
    // A folder listing carries no MIME type; the name is all the panel has to go on.
    const image = host.querySelector<HTMLElement>('[title="bots/bot-a/diagram.png"]')!;
    await act(async () => image.click());
    expect(opened.map((document) => document.name)).toEqual(["AGENTS.md", "diagram.png"]);
    expect(fileAction).not.toHaveBeenCalled();
    const archive = host.querySelector<HTMLElement>('[title="bots/bot-a/bundle.zip"]')!;
    await act(async () => archive.click());
    expect(opened).toHaveLength(2);
    expect(fileAction).toHaveBeenCalledWith({
      botId: "bot-a", path: "bots/bot-a/bundle.zip", action: "open",
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("opens a Word file in the panel instead of handing it to macOS", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  files.mockReset();
  fileAction.mockReset();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const opened: OpenDocument[] = [];
  try {
    files.mockResolvedValueOnce([
      { path: "bots/bot-a/季度报告.docx", kind: "file", size: 30 },
    ]);
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-a">
          <SpaceRpcProvider spaceId="space-a">
            <DocumentTabsProvider value={(document) => opened.push(document)}>
              <BotFilesPanel botId="bot-a" />
            </DocumentTabsProvider>
          </SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    ));
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
    const word = host.querySelector<HTMLElement>('[title="bots/bot-a/季度报告.docx"]')!;
    await act(async () => word.click());
    expect(opened).toEqual([{
      kind: "workspace", name: "季度报告.docx", target: { botId: "bot-a" },
      botId: "bot-a", path: "bots/bot-a/季度报告.docx",
    }]);
    expect(fileAction).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("reopens cached files during refresh, retains them on failure and isolates bots and spaces", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  files.mockReset();
  const client = new QueryClient({ defaultOptions: { queries: {
    retry: false, staleTime: 0, refetchOnMount: "always",
  } } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = async (botId: string | null, spaceId = "space-a") => {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-a">
          <SpaceRpcProvider spaceId={spaceId}>
            {botId && <BotFilesPanel botId={botId} />}
          </SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    ));
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
  };
  const file = { path: "bots/bot-a/result.md", kind: "file", size: 10 };
  try {
    files.mockResolvedValueOnce([file]);
    await render("bot-a");
    expect(host.querySelectorAll('[data-testid="bot-file-reveal"]')).toHaveLength(1);
    await render(null);
    let reject!: (error: Error) => void;
    files.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
    await render("bot-a");
    expect(host.querySelectorAll('[data-testid="bot-file-reveal"]')).toHaveLength(1);
    expect(host.querySelector('[aria-label="Loading files…"]')).toBeNull();
    await act(async () => reject(Error("offline")));
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
    expect(host.querySelectorAll('[data-testid="bot-file-reveal"]')).toHaveLength(1);
    files.mockImplementation(() => new Promise(() => {}));
    await render("bot-b");
    expect(host.querySelectorAll('[data-testid="bot-file-reveal"]')).toHaveLength(0);
    await render("bot-a", "space-b");
    expect(host.querySelectorAll('[data-testid="bot-file-reveal"]')).toHaveLength(0);
    expect(files.mock.calls.map(call => call[0])).toEqual([
      { botId: "bot-a", path: "bots/bot-a" },
      { botId: "bot-a", path: "bots/bot-a" },
      { botId: "bot-b", path: "bots/bot-b" },
      { botId: "bot-a", path: "bots/bot-a" },
    ]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
