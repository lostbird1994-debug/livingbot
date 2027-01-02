// @vitest-environment jsdom
import type { ThreadMessage } from "@livingbot/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageView } from "./message-view";

const nativePrompts = vi.hoisted(() => new Map<string, unknown>());
const desktop = vi.hoisted(() => ({ connected: false }));
vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => desktop.connected,
  localInteraction: (id: string) => nativePrompts.get(id),
  localInteractionClient: { resolveInteraction: vi.fn() },
}));

const skills = vi.hoisted(() => ({
  updateDraft: vi.fn(async () => ({})),
  save: vi.fn(async () => ({})),
  testRun: vi.fn(async () => ({ runId: "run" })),
}));
vi.mock("../../lib/rpc", () => ({ rpc: { skills } }));
vi.mock("../../lib/use-artifact-image", () => ({
  useArtifactImage: () => "data:image/png;base64,iVBORw0KGgo=",
}));

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
    i18n: { locale: "en" },
  }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  nativePrompts.clear();
  desktop.connected = false;
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("routes native credential interactions to the masked card instead of the ordinary question form", () => {
  nativePrompts.set("credential-card", { id: "credential-card", kind: "question" });
  renderView(
    "bot",
    [
      {
        kind: "ask",
        text: "Configure notes",
        input: "secret",
        secureConnection: "notes",
        approvalRequestId: "credential-card",
        loginFields: ["Client ID", "API Key"],
        status: "pending",
      },
    ],
    { canAnswer: true, canDismiss: true },
  );
  expect(container.querySelector('[data-testid="secret-ask-card"]')).not.toBeNull();
  expect(container.querySelectorAll('input[type="password"]')).toHaveLength(2);
});

type PeerBot = ComponentProps<typeof MessageView>["peerBot"];
const missingBot: PeerBot = () => undefined;
const existingBot: PeerBot = () => ({ color: "orange" });

const planner = (status: "created" | "archived" | "deleted" = "created") => ({
  kind: "child_bot" as const,
  botId: "child",
  name: "Planner",
  status,
});

function renderView(
  role: ThreadMessage["role"],
  blocks: ThreadMessage["blocks"],
  props: Partial<ComponentProps<typeof MessageView>> = {},
  messageId = "message",
) {
  const message: ThreadMessage = {
    id: messageId,
    threadId: "thread",
    seq: 1,
    role,
    createdAt: new Date().toISOString(),
    blocks,
  };
  act(() =>
    root.render(
      <MessageView
        artifactTarget={{ botId: "parent" }}
        canAnswer={false}
        canDismiss={false}
        message={message}
        onAnswer={vi.fn()}
        onOpenBot={vi.fn()}
        onOpenPeerMessages={vi.fn()}
        peerBot={existingBot}
        onRefresh={vi.fn()}
        onBotChanged={vi.fn()}
        onAddRoutine={vi.fn()}
        voiceReady={false}
        speaking={false}
        onSpeak={vi.fn()}
        onOpenComputer={vi.fn()}
        showToolActivity={false}
        onReply={vi.fn()}
        onFeedback={vi.fn()}
        {...props}
      />,
    ),
  );
}

function renderUserMessage(
  message: Partial<ThreadMessage> & { blocks: ThreadMessage["blocks"] },
  props: Partial<ComponentProps<typeof MessageView>> = {},
) {
  const full: ThreadMessage = {
    id: "message",
    threadId: "thread",
    seq: 1,
    createdAt: new Date().toISOString(),
    role: "user",
    ...message,
  };
  act(() =>
    root.render(
      <MessageView
        artifactTarget={{ botId: "parent" }}
        canAnswer={false}
        canDismiss={false}
        message={full}
        onAnswer={vi.fn()}
        onOpenBot={vi.fn()}
        onOpenPeerMessages={vi.fn()}
        peerBot={existingBot}
        onRefresh={vi.fn()}
        onBotChanged={vi.fn()}
        onAddRoutine={vi.fn()}
        voiceReady={false}
        speaking={false}
        onSpeak={vi.fn()}
        onOpenComputer={vi.fn()}
        showToolActivity={false}
        onReply={vi.fn()}
        onFeedback={vi.fn()}
        {...props}
      />,
    ),
  );
}

it("shows the warehouse sources quoted by a user message above its bubble, outside it", () => {
  renderUserMessage({
    blocks: [{ kind: "text", text: "看看这份资料" }],
    contextSources: [{ id: "src_1", title: "项目笔记", kind: "local_dir" }],
  });
  const bubble = container.querySelector('[data-testid="message-user-bubble"]');
  expect(bubble?.textContent).toContain("看看这份资料");
  const sources = container.querySelector('[data-testid="message-context-sources"]');
  expect(sources?.textContent).toContain("项目笔记");
  expect(bubble?.querySelector('[data-testid="message-context-sources"]')).toBeNull();
  expect(
    sources!.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const chip = sources?.querySelector('[data-testid="message-context-source"]');
  expect(chip?.querySelector(".lucide-folder")).not.toBeNull();
  expect(chip?.getAttribute("title")).toBe("项目笔记");
});

it("shows a quoted source without an empty bubble when no text was written", () => {
  renderUserMessage({
    blocks: [],
    contextSources: [{ id: "src_1", title: "项目笔记", kind: "local_dir" }],
  });
  expect(container.querySelector('[data-testid="message-user-bubble"]')).toBeNull();
  const sources = container.querySelector('[data-testid="message-context-sources"]');
  expect(sources?.querySelectorAll('[data-testid="message-context-source"]')).toHaveLength(1);
  expect(sources?.textContent).toContain("项目笔记");
});

it("styles an @Bot mention in the user bubble and opens that Bot when clicked", () => {
  const onOpenBot = vi.fn();
  const peerBot: PeerBot = (id) =>
    id === "bot-2" ? { name: "Planner", color: "orange" } : undefined;
  renderUserMessage(
    {
      blocks: [{ kind: "text", text: "请 @Planner 看一下今天的安排" }],
      botMentions: [{ id: "bot-2", name: "Planner" }],
    },
    { peerBot, onOpenBot },
  );
  const bubble = container.querySelector('[data-testid="message-user-bubble"]')!;
  const mention = bubble.querySelector('[data-testid="bot-mention"]');
  expect(mention?.textContent).toBe("@Planner");
  expect(bubble.textContent).toContain("今天的安排");
  act(() => (mention as HTMLElement).click());
  expect(onOpenBot).toHaveBeenCalledWith("bot-2");
});

it("draws a non-Bot @ reference as a pill with its type icon beside Bot mentions", () => {
  renderUserMessage({
    blocks: [{ kind: "text", text: "@月度非经常性损益统计 执行一次，顺便问 @Planner" }],
    botMentions: [{ id: "bot-2", name: "Planner" }],
    mentionRefs: [{ kind: "routine", id: "r1", name: "月度非经常性损益统计" }],
  });
  const bubble = container.querySelector('[data-testid="message-user-bubble"]')!;
  const pill = bubble.querySelector('[data-testid="mention-ref"]');
  expect(pill?.getAttribute("data-mention-kind")).toBe("routine");
  expect(pill?.textContent).toBe("@月度非经常性损益统计");
  expect(pill?.querySelector(".lucide-clock")).not.toBeNull();
  expect(bubble.querySelector('[data-testid="bot-mention"]')?.textContent).toBe("@Planner");
  expect(bubble.textContent).toContain("执行一次");
});

it("leaves an @ word alone when the message did not mention a Bot", () => {  renderUserMessage({ blocks: [{ kind: "text", text: "@someone is not a bot here" }] });
  const bubble = container.querySelector('[data-testid="message-user-bubble"]')!;
  expect(bubble.querySelector('[data-testid="bot-mention"]')).toBeNull();
  expect(bubble.textContent).toContain("@someone is not a bot here");
});

it("shows image and image-file attachments as previews above the literal text", () => {
  renderView("user", [
    {
      kind: "file",
      artifactId: "screenshot",
      name: "screenshot.png",
      mimeType: "image/png",
      size: 80,
    },
    { kind: "text", text: "**Keep this literal** https://example.com" },
    { kind: "image", artifactId: "photo", name: "photo.jpg", mimeType: "image/jpeg" },
    { kind: "file", artifactId: "notes", name: "notes.txt", mimeType: "text/plain", size: 20 },
  ]);
  const bubbles = container.querySelectorAll('[data-testid="message-user-bubble"]');
  expect(bubbles).toHaveLength(1);
  expect(bubbles[0]?.textContent).toContain("**Keep this literal**");
  expect(bubbles[0]?.querySelector("strong")).toBeNull();
  expect(bubbles[0]?.querySelector('a[href="https://example.com"]')).not.toBeNull();
  // The pictures are shown, so their file names no longer take up the bubble.
  expect(bubbles[0]?.querySelectorAll("img")).toHaveLength(2);
  expect(bubbles[0]?.textContent).not.toContain("screenshot.png");
  expect(bubbles[0]?.textContent).not.toContain("photo.jpg");
  expect(bubbles[0]?.textContent).not.toContain("notes.txt");
  expect(container.textContent).toContain("notes.txt");
  expect(container.querySelectorAll('[data-testid="message-hover-rail"]')).toHaveLength(1);
});

it("gives an image-only user message one bubble and one action rail", () => {
  renderView("user", [
    { kind: "image", artifactId: "photo", name: "photo.jpg", mimeType: "image/jpeg" },
  ]);
  const bubble = container.querySelector('[data-testid="message-user-bubble"]');
  // A picture on its own is the message: no bubble drawn behind it.
  expect(bubble?.querySelector("img")).not.toBeNull();
  expect(bubble?.className).not.toContain("rk-bubble-user");
  expect(container.querySelectorAll('[data-testid="message-hover-rail"]')).toHaveLength(1);
});

it("draws a file change as its card, and a burst of them as one summary", () => {
  renderView("bot", [
    { kind: "file_change", path: "MEMORY.md", before: "旧", after: "新的内容" },
  ]);
  expect(container.querySelectorAll('[data-testid="file-change-card"]')).toHaveLength(1);
  expect(container.textContent).toContain("MEMORY.md");
  expect(container.textContent).toContain("已改好");

  renderView("bot", [
    { kind: "file_change", path: "MEMORY.md", before: "旧", after: "新" },
    { kind: "file_change", path: "memory/a.md", before: "旧", after: "新" },
    { kind: "file_change", path: "MEMORY.md", before: "新", after: "更新" },
  ]);
  const group = container.querySelector('[data-testid="file-change-group"]');
  expect(group).not.toBeNull();
  expect(group?.textContent).toContain("2 个文件");
  expect(group?.textContent).toContain("MEMORY.md");
  expect(group?.textContent).toContain("memory/a.md");
});

it("keeps a turn's file change inside its folded card: working while live, completed when done", () => {
  const message = (active: boolean): ThreadMessage => ({
    id: "engine:run-1",
    runId: "run-1",
    threadId: "thread",
    seq: 1,
    role: "bot",
    createdAt: new Date().toISOString(),
    blocks: [
      { kind: "progress", text: "整理记忆目录。" },
      { kind: "file_change", path: "MEMORY.md", before: "旧", after: "新" },
    ],
  });
  renderView("bot", message(true).blocks, {
    message: message(true),
    showToolActivity: true,
    active: true,
  });
  const card = container.querySelector('[data-testid="tool-activity"]');
  expect(card).not.toBeNull();
  expect(card?.querySelector('[data-testid="file-change-card"]')).not.toBeNull();
  expect(container.textContent).toContain("Working…");
  expect(container.textContent).toContain("改了 1 个文件");
  expect(container.textContent).not.toContain("已改好");

  renderView("bot", message(false).blocks, {
    message: message(false),
    showToolActivity: true,
  });
  const done = container.querySelector('[data-testid="tool-activity"]');
  expect(done?.querySelector('[data-testid="file-change-card"]')).not.toBeNull();
  expect(container.textContent).toContain("Completed");
  expect(container.textContent).not.toContain("已改好");
});

it("hides the action rail until a bot reply finishes", () => {
  renderView("bot", [{ kind: "text", text: "Still being written…" }], { active: true });
  expect(container.querySelector('[data-testid="message-hover-actions"]')).toBeNull();

  renderView("bot", [{ kind: "text", text: "The completed reply." }]);
  expect(container.querySelector('[data-testid="message-hover-actions"]')).not.toBeNull();
});

it("paces the live text block of a running reply instead of dropping it in whole", () => {
  // Local replies stream as ordinary text blocks; the paced reveal has to own them while the
  // run is active, not only cloud progress blocks.
  renderView("bot", [{ kind: "text", text: "正在逐字输出的回复" }], { active: true });
  const bubble = container.querySelector('[data-testid="message-bot-bubble"]');
  expect(bubble?.querySelector(".rk-chat-markdown-streaming")).not.toBeNull();
  expect(bubble?.querySelector(".rk-chat-markdown-cursor")).not.toBeNull();

  renderView("bot", [{ kind: "text", text: "正在逐字输出的回复" }]);
  expect(container.querySelector(".rk-chat-markdown-cursor")).toBeNull();
});

it("keeps the action rail on a reply that folds steps and delivers a file", () => {
  renderView(
    "bot",
    [
      { kind: "text", text: "开始处理" },
      { kind: "steps", steps: [{ label: "Read", count: 2 }] },
      { kind: "text", text: "详细结论写在正文里，末尾附上交付的文件。" },
      { kind: "steps", steps: [{ label: "Deliver", count: 2 }] },
      {
        kind: "file",
        artifactId: "report",
        name: "report.docx",
        mimeType: "application/octet-stream",
        size: 10,
      },
    ],
    { showToolActivity: true },
  );
  expect(container.querySelectorAll('[data-testid="message-hover-rail"]')).toHaveLength(1);
  const actions = container.querySelector('[data-testid="message-hover-actions"]');
  expect(actions).not.toBeNull();
  const files = container.querySelector('[data-testid="message-delivery-files"]');
  expect(files).not.toBeNull();
  // The rail sits below the delivered file, not under the reply's first paragraph.
  expect(
    files!.compareDocumentPosition(actions!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
});

function renderMessage(
  blocks: ThreadMessage["blocks"],
  peerBot: PeerBot,
  mentions?: ReturnType<typeof planner>[],
) {
  const onOpenBot = vi.fn();
  renderView("bot", blocks, { mentions, onOpenBot, peerBot });
  const mention = container.querySelector<HTMLElement>('[data-testid="bot-mention"]')!;
  act(() => mention.click());
  return { mention, onOpenBot };
}

it("keeps a received peer marker off the user's side while user replies align to the end", () => {
  renderView("user", [
    { kind: "bot_message_received", fromBotId: "peer", fromBotName: "Atlas", text: "Done." },
  ]);
  const chip = container.querySelector('[data-testid="peer-receipt-chip"]');
  expect(chip?.textContent).toBe("Message from Atlas");
  expect(chip?.closest(".items-end")).toBeNull();

  renderView("user", [{ kind: "text", text: "Thanks." }]);
  expect(container.querySelector(".items-end")?.textContent).toContain("Thanks.");
});

it("keeps every process paragraph and approval visible when execution details are hidden", () => {
  renderView("bot", [
    { kind: "reasoning", text: "Provider thought." },
    { kind: "text", text: "I will inspect the source." },
    { kind: "steps", steps: [{ label: "Read", count: 1, detail: "example.ts" }] },
    { kind: "progress", text: "The source confirms the cause." },
    { kind: "ask", text: "Continue with the change?", status: "pending" },
    { kind: "text", text: "The final recommendation." },
  ]);
  expect(container.textContent).toContain("I will inspect the source.");
  expect(container.textContent).toContain("The source confirms the cause.");
  expect(container.textContent).toContain("Continue with the change?");
  expect(container.textContent).toContain("The final recommendation.");
  expect(container.textContent).not.toContain("Provider thought.");
  expect(container.querySelector('[data-testid="tool-activity"]')).toBeNull();
});

it("names a new bot inline in the reply, in its color", () => {
  const { mention, onOpenBot } = renderMessage(
    [{ kind: "text", text: "Planner is ready." }],
    existingBot,
    [planner()],
  );
  const bubble = container.querySelector('[data-testid="message-bot-bubble"]');
  expect(bubble?.contains(mention)).toBe(true);
  expect(bubble?.textContent).toBe("Planner is ready.");
  expect(mention.tagName).toBe("BUTTON");
  expect(mention.querySelector("span[dir]")?.getAttribute("style")).toContain("color");
  expect(onOpenBot).toHaveBeenCalledWith("child");
});

it("puts the bot first when the reply does not name it", () => {
  renderMessage([{ kind: "text", text: "Ready when you are." }], existingBot, [planner()]);
  expect(container.querySelector('[data-testid="message-bot-bubble"]')?.textContent).toBe(
    "Planner Ready when you are.",
  );
});

it.each([
  ["no longer exists", "created", missingBot],
  ["was deleted", "deleted", existingBot],
] as const)("keeps the name without color or link when the bot %s", (_, status, peerBot) => {
  const { mention, onOpenBot } = renderMessage(
    [{ kind: "text", text: "Planner is gone." }],
    peerBot,
    [planner(status)],
  );
  expect(mention.textContent).toBe("Planner");
  expect(mention.tagName).toBe("SPAN");
  expect(mention.querySelector("span[dir]")?.getAttribute("style")).toBeNull();
  expect(onOpenBot).not.toHaveBeenCalled();
});

it("shows an announcement with no reply yet on its own", () => {
  const { mention, onOpenBot } = renderMessage([planner()], existingBot);
  expect(mention.textContent).toBe("Planner");
  expect(onOpenBot).toHaveBeenCalledWith("child");
});

it("names the bot once across a reply's text blocks", () => {
  renderMessage(
    [
      { kind: "text", text: "Setting up." },
      { kind: "text", text: "Planner is ready." },
    ],
    existingBot,
    [planner()],
  );
  expect(container.querySelectorAll('[data-testid="bot-mention"]')).toHaveLength(1);
  expect(container.textContent).toContain("Setting up.");
  expect(container.textContent).toContain("Planner is ready.");
});

it("keeps an edit made after a save when the saved status arrives late", async () => {
  const draft = {
    kind: "skill_draft" as const,
    skillId: "skill",
    name: "Weekly report",
    goal: "Send the weekly report",
    playbook: {
      whenToUse: "Fridays",
      inputs: [],
      steps: ["Collect"],
      howToCheck: "",
      whatToReturn: "",
      approvalBoundaries: "",
      failureHandling: "",
    },
    status: "draft" as const,
  };
  const render = (block: typeof draft | (Omit<typeof draft, "status"> & { status: "saved" })) =>
    root.render(
      <MessageView
        artifactTarget={{ botId: "parent" }}
        canAnswer={false}
        canDismiss={false}
        message={{
          id: "message",
          threadId: "thread",
          seq: 1,
          role: "bot",
          createdAt: new Date().toISOString(),
          blocks: [block],
        }}
        onAnswer={vi.fn()}
        onOpenBot={vi.fn()}
        onOpenPeerMessages={vi.fn()}
        peerBot={existingBot}
        onRefresh={() => Promise.reject(new Error("offline"))}
        onBotChanged={vi.fn()}
        onAddRoutine={vi.fn()}
        voiceReady={false}
        speaking={false}
        onSpeak={vi.fn()}
        onOpenComputer={vi.fn()}
        showToolActivity={false}
        onReply={vi.fn()}
        onFeedback={vi.fn()}
      />,
    );
  act(() => render(draft));
  const card = container.querySelector('[data-testid="skill-draft-card"]')!;
  const button = () => card.querySelector("button")!;
  await act(async () => button().click());
  expect(button().textContent).toBe("Saved");

  const input = card.querySelector("input")!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  type("Edited");
  act(() => render({ ...draft, status: "saved" }));

  expect(input.value).toBe("Edited");
  expect(button().textContent).toBe("Save");

  // A different skill always loads its own fields.
  act(() => render({ ...draft, skillId: "other", name: "Other" }));
  expect(card.querySelector("input")!.value).toBe("Other");

  // A second save is not undone when the first save's status arrives after it.
  await act(async () => button().click());
  type("Newer");
  await act(async () => button().click());
  act(() => render({ ...draft, skillId: "other", name: "Other", status: "saved" }));
  expect(input.value).toBe("Newer");
  expect(button().textContent).toBe("Saved");
});

it("does not expose speech controls for the message it renders", () => {
  const onSpeak = vi.fn();
  renderView("bot", [{ kind: "text", text: "Hello" }], { onSpeak, voiceReady: true });
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Speak"),
  ).toBe(false);
  expect(onSpeak).not.toHaveBeenCalled();
});

it("opens one counted peer line without an inline reply toggle", () => {
  const open = vi.fn();
  renderView(
    "bot",
    [{ kind: "bot_message_sent", toBotId: "peer", toBotName: "Researcher", text: "Request" }],
    {
      peerExchange: {
        peerBotId: "peer",
        peerBotName: "Researcher",
        count: 3,
        direction: "sent",
      },
      onOpenPeerMessages: open,
    },
  );
  const line = container.querySelector<HTMLButtonElement>('[data-testid="peer-receipt-chip"]');
  expect(line?.getAttribute("aria-label")).toBe("3 messages with Researcher");
  expect(container.querySelector('[data-testid="peer-replies-toggle"]')).toBeNull();
  act(() => line?.click());
  expect(open).toHaveBeenCalledWith({ peerBotId: "peer", peerBotName: "Researcher" });
});

it("keeps the routine label while rendering the reply as a full-width document", () => {
  const message: ThreadMessage = {
    id: "routine",
    threadId: "thread",
    seq: 1,
    role: "bot",
    createdAt: new Date().toISOString(),
    routine: true,
    routineName: "Daily report",
    blocks: [{ kind: "text", text: "Daily report" }],
  };
  renderView("bot", message.blocks, { message });
  expect(container.querySelector('[data-testid="message-bot-heading"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="message-routine-label"]')?.textContent).toContain(
    "Daily report",
  );
  expect(
    container.querySelector('[data-testid="message-bot-bubble"]')?.classList.contains("w-full"),
  ).toBe(true);
  expect(container.querySelector(".rk-bubble-bot")).toBeNull();
  renderView("bot", message.blocks);
  expect(container.querySelector(".rk-bubble-routine")).toBeNull();
});

const workbook = "/Users/me/Desktop/收入成本表.xlsx";
const carried = {
  kind: "file" as const,
  artifactId: "workbook",
  name: "收入成本表.xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  size: 30571,
};

it("on the desktop, a path the reply only mentions stays as the words written", () => {
  desktop.connected = true;
  renderView("bot", [{ kind: "text", text: `落盘：\`${workbook}\`` }]);
  expect(container.querySelector("a[href^='file://']")).toBeNull();
  expect(container.textContent).toContain(workbook);
});

it("on the desktop, a path the reply carries opens as a link", () => {
  desktop.connected = true;
  renderView("bot", [{ kind: "text", text: `落盘：\`${workbook}\`` }, carried]);
  expect(container.querySelector(`a[href="file://${workbook}"]`)).not.toBeNull();
});

it("away from the desktop, a path opens the file where it is", () => {
  renderView("bot", [{ kind: "text", text: `落盘：\`${workbook}\`` }]);
  expect(container.querySelector(`a[href="file://${workbook}"]`)).not.toBeNull();
});

it("rewrites a question in place and hands the new words to the turn that replaces it", async () => {
  const onSubmitEdit = vi.fn(async () => undefined);
  const question = (id: string) =>
    act(() =>
      root.render(
        <MessageView
          artifactTarget={{ botId: "parent" }}
          canAnswer={false}
          canDismiss={false}
          message={{
            id, threadId: "thread", seq: 1, role: "user", createdAt: new Date().toISOString(),
            blocks: [{ kind: "text", text: "原来的问题" }],
          }}
          onAnswer={vi.fn()}
          onOpenBot={vi.fn()}
          onOpenPeerMessages={vi.fn()}
          peerBot={existingBot}
          onRefresh={vi.fn()}
          onBotChanged={vi.fn()}
          onAddRoutine={vi.fn()}
          voiceReady={false}
          speaking={false}
          onSpeak={vi.fn()}
          onOpenComputer={vi.fn()}
          showToolActivity={false}
          onReply={vi.fn()}
          onFeedback={vi.fn()}
          onSubmitEdit={onSubmitEdit}
        />,
      ),
    );
  question("input:turn-1");
  const bubble = () => container.querySelector('[data-testid="message-user-bubble"]');
  expect(bubble()?.textContent).toContain("原来的问题");

  const edit = container.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!;
  act(() => edit.click());
  const editor = () => container.querySelector('[data-testid="message-question-editor"]');
  // The question's own words are where the rewrite starts, and the bubble steps aside.
  const field = editor()!.querySelector("textarea")!;
  expect(field.value).toBe("原来的问题");
  expect(container.textContent).toContain("Editing restarts the conversation here.");
  expect(bubble()).toBeNull();

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "  改写后的问题  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = () => [...editor()!.querySelectorAll("button")].find((button) => button.textContent === "Send")!;
  await act(async () => send().click());
  expect(onSubmitEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "input:turn-1" }), "改写后的问题");
  // The editor closes once the turn that carries the new words has been accepted.
  expect(editor()).toBeNull();

  // Backing out changes nothing.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
  act(() => [...editor()!.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click());
  expect(editor()).toBeNull();
  expect(onSubmitEdit).toHaveBeenCalledTimes(1);

  // A question only the session's own history remembers has no dispatch to cut back to.
  question("history:session-1:entry-1");
  expect(container.querySelector('button[aria-label="Edit"]')).toBeNull();
  expect(container.querySelector('button[aria-label="Copy"]')).not.toBeNull();
});

it("keeps namespaced runtime message ids quotable", () => {
  renderView("bot", [{ kind: "text", text: "可以先看这一句" }], {}, "engine:run-1");
  const marked = container.querySelector('[data-quote-message-id="engine:run-1"]');
  expect(marked?.textContent).toContain("可以先看这一句");
});
