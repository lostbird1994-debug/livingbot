// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ preview: vi.fn(), skill: vi.fn() }));
vi.mock("./shell/skill-document", () => ({
  skillRequest: (...args: unknown[]) => api.skill(...args),
  SkillDocumentView: () => <p>技能全文阅读器</p>,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${index ? values[index - 1] : ""}${part}`, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    memory: {
      loadedContext: {
        queryOptions: ({ input }: { input: { botId: string } }) => ({
          queryKey: ["loaded", input.botId],
          queryFn: () => api.preview(input),
        }),
      },
    },
  }),
}));
vi.mock("./KnowledgeSection", () => ({
  KnowledgeSection: () => <div>Memory editor</div>,
  LoadedMemoryEditor: () => <button type="button">Edit full document</button>,
}));
vi.mock("./BotRoleCardEditor", () => ({ BotRoleCardEditor: () => <div>Role editor</div> }));
vi.mock("./NativeContextDocument", () => ({
  contextDocumentLabel: (name: string) => name,
  NativeContextDocument: ({ document }: { document: { excerpt: string } }) => (
    <pre>{document.excerpt}</pre>
  ),
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  SectionHeading: ({
    variant: _variant,
    ...props
  }: ComponentProps<"h3"> & { variant?: string }) => <h3 {...props} />,
  Spinner: (props: ComponentProps<"span">) => <span {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
}));

import { LoadedContextPanel } from "./LoadedContextPanel";

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("groups real skills by loading behavior and searches folded entries without claiming their full text is loaded", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.preview.mockResolvedValue({
    nativeContext: {
      engine: "openclaw",
      documents: [
        {
          path: "/synthetic/AGENTS.md",
          name: "AGENTS.md",
          scope: "bot",
          content: "Loaded document",
          excerpt: "Loaded document",
          totalChars: 50,
          shownChars: 15,
        },
      ],
      budgets: { total: 60000, document: 12000 },
      fixedContext: {
        systemPrompt: "All system rules and native environment",
        skillsPrompt: "NATIVE-SKILL-CATALOG",
        tools: JSON.stringify([{ name: "read", description: "读取文件", parameters: {} }]),
        skillCatalog: Array.from({ length: 8 }, (_, i) => ({
          name: `能力-${i}`,
          description: `能力说明-${i}`,
          location: `/skills/${i}/SKILL.md`,
        })),
        prependContext: "FIXED-PREFIX",
        appendContext: "FIXED-SUFFIX",
        alwaysLoadedChars: 40,
        toolDefinitionsChars: 35,
      },
    },
    scratchpad: "",
  });
  api.skill.mockResolvedValue([{ path: "memory/notes.md", kind: "file", bytes: 10 }]);
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <LoadedContextPanel botId="bot" />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain("当前配置预览");
    expect(container.textContent).toContain("系统提示 40 字符");
    for (const content of [
      "每轮固定",
      "随会话变化",
      "按需读取",
      "可用工具",
      "查看全部 8 项技能",
      "全文按需",
      "1 个",
      "1 份",
      "FIXED-PREFIX",
      "FIXED-SUFFIX",
    ])
      expect(container.textContent).toContain(content);
    expect(container.textContent).not.toContain("流程图与可视化规范");
    expect(container.textContent).not.toContain("能力-7");
    const click = async (id: string) => {
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-context-id="${id}"]`)!.click(),
      );
    };
    await click("system");
    expect(container.textContent).toContain("All system rules and native environment");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "返回总览")!.click(),
    );
    await click("catalog");
    expect(container.textContent).toContain("能力-0");
    expect(container.textContent).toContain("能力说明-0");
    expect(container.textContent).not.toContain("<skill>");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "返回总览")!.click(),
    );
    await click("documents");
    expect(container.textContent).toContain("15 / 50");
    await click("document:/synthetic/AGENTS.md");
    expect(container.textContent).toContain("Loaded document");
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === "工作区文档")!
        .click(),
    );
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "返回总览")!.click(),
    );
    const input = container.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "能力-7",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("能力-7");
    expect(container.textContent).not.toContain("能力-0");
    expect(container.textContent).toContain("1 项匹配");
    await click("skill:/skills/7/SKILL.md");
    expect(container.textContent).toContain("技能全文阅读器");
    // The initial load lists memory metadata only; skill documents are not eagerly fetched.
    expect(api.skill).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
it("shows actual capped excerpts and distinguishes the directory from automatically loaded text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.preview.mockResolvedValue({
    identity: "Example\nActual instructions",
    scratchpad: "An unfinished task",
    budgets: { body: 60000, shared: 10000, document: 20000, index: 4000 },
    memory: {
      body: "HEAD [omitted] TAIL",
      index: "bot:memory/workflow.md — not in context",
      context: "HEAD [omitted] TAIL\nbot:memory/workflow.md — not in context",
      documents: [
        {
          scope: "bot",
          path: "MEMORY.md",
          revision: 3,
          totalChars: 100,
          shownChars: 8,
          excerpt: "HEAD [omitted] TAIL",
        },
        {
          scope: "user",
          path: "USER.md",
          revision: 1,
          totalChars: 6,
          shownChars: 6,
          excerpt: "Shared",
        },
        {
          scope: "bot",
          path: "memory/workflow.md",
          revision: 2,
          totalChars: 500,
          shownChars: 0,
          excerpt: "",
        },
      ],
    },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <LoadedContextPanel botId="bot" spaceName="Example" />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(api.preview).toHaveBeenCalledWith({ botId: "bot" });
    expect(container.textContent).toContain("Actual instructions");
    expect(container.textContent).toContain("MEMORY.md");
    expect(container.textContent).toContain("Partial");
    expect(container.textContent).toContain("HEAD [omitted] TAIL");
    expect(container.textContent).toContain("Shared");
    expect(container.textContent).toContain("Bot private memory");
    expect(container.textContent).toContain("Workspace-shared memory");
    expect(container.textContent).toContain("Workspace “Example” · shared by your bots");
    expect(container.textContent).toContain(
      "Edits affect your bots using this document in this workspace.",
    );
    expect(container.textContent).toContain("An unfinished task");
    expect(container.textContent).toContain("not loaded in full");
    const summaries = [...container.querySelectorAll("summary")].map((row) => row.textContent);
    expect(summaries.some((row) => row?.includes("memory/workflow.md"))).toBe(false);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh loaded context"]')!
        .click();
    });
    expect(api.preview).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
