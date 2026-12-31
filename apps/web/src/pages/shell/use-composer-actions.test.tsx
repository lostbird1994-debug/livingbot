// @vitest-environment jsdom
import type { Bot, ComputerStatus, Me, ThreadSnapshot } from "@livingbot/contracts";
import { toast } from "@livingbot/ui-web";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetStoredAttachments,
  writeStoredAttachments,
} from "../../lib/attachment-store";
import type { createSpaceRpc } from "../../lib/rpc";
import { useComposerActions } from "./use-composer-actions";

vi.mock("@livingbot/ui-web", () => ({ toast: { success: vi.fn() } }));

const storedAttachments = new Map<
  string,
  { id: string; name: string; mimeType: string; width?: number; height?: number; file: File }[]
>();
vi.mock("../../lib/attachment-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/attachment-store")>()),
  readStoredAttachments: vi.fn(async () => new Map(storedAttachments)),
  writeStoredAttachments: vi.fn(async () => undefined),
  forgetStoredAttachments: vi.fn(async () => undefined),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce(
        (text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`,
        "",
      ),
  }),
}));
vi.mock("../../lib/prepare-image", () => ({
  canPrepareImage: () => false,
  prepareImage: async (file: File) => file,
}));

type Rpc = {
  routines: { testRun: ReturnType<typeof vi.fn> };
  artifacts: { create: ReturnType<typeof vi.fn>; getById: ReturnType<typeof vi.fn> };
  threads: {
    send: ReturnType<typeof vi.fn>;
    sendWithRoutines: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    queueSend: ReturnType<typeof vi.fn>;
    queueWithdraw: ReturnType<typeof vi.fn>;
    queueRemove: ReturnType<typeof vi.fn>;
    queueReorder: ReturnType<typeof vi.fn>;
  };
};

let rpc: Rpc;
let me: Me | null;
let snapshot: ThreadSnapshot | null;
let navigate: ReturnType<typeof vi.fn>;
let refreshBots: ReturnType<typeof vi.fn>;
let refreshThread: ReturnType<typeof vi.fn>;
let snapshotUpdates: ThreadSnapshot[];
let root: Root;
let latest: ReturnType<typeof useComposerActions>;

function ref<T>(current: T) {
  return { current };
}

function Harness() {
  latest = useComposerActions({
    rpc: rpc as unknown as ReturnType<typeof createSpaceRpc>,
    activeId: "bot-1",
    inGroup: false,
    groupId: undefined,
    activeBotId: ref<string | undefined>("bot-1"),
    activeGroupId: ref<string | undefined>(undefined),
    botsRef: ref<Bot[]>([]),
    bootstrapMe: me,
    activeSnapshot: snapshot,
    navigate: navigate as never,
    refreshBots: refreshBots as unknown as () => Promise<void>,
    refreshThreadRef: ref(refreshThread as unknown as (id: string) => Promise<ThreadSnapshot>),
    refreshGroupThreadRef: ref(async () => ({}) as ThreadSnapshot),
    updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => {
      const previous = snapshot;
      const next = update(previous);
      if (next !== previous && next) snapshotUpdates.push(next);
    },
    terminalRunReceipts: ref(new Set<string>()),
    computerRef: ref<ComputerStatus | null>(null),
    commitComputer: () => undefined,
    clearReadBoundary: () => undefined,
    flushPendingBrowserNotifications: () => undefined,
  });
  return null;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  storedAttachments.clear();
  vi.mocked(writeStoredAttachments).mockClear();
  vi.mocked(forgetStoredAttachments).mockClear();
  me = null;
  snapshot = null;
  navigate = vi.fn();
  refreshBots = vi.fn(async () => undefined);
  refreshThread = vi.fn(async () => ({}) as ThreadSnapshot);
  snapshotUpdates = [];
  rpc = {
    routines: { testRun: vi.fn() },
    artifacts: { create: vi.fn(), getById: vi.fn() },
    threads: {
      send: vi.fn(),
      sendWithRoutines: vi.fn(),
      stop: vi.fn(),
      queueSend: vi.fn().mockResolvedValue({ ok: true }),
      queueWithdraw: vi.fn(),
      queueRemove: vi.fn().mockResolvedValue({ ok: true }),
      queueReorder: vi.fn().mockResolvedValue({ items: [] }),
    },
  };
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

it.each([undefined, 1, 8])(
  "uses the server attachment count with a fallback (%s)",
  (maxAttachmentsPerMessage) => {
    me = { maxAttachmentsPerMessage } as Me;
    act(() => root.render(<Harness />));
    const files = Array.from(
      { length: 9 },
      (_, i) => new File(["a"], `${i}.txt`, { type: "text/plain" }),
    );
    act(() => {
      latest.onAttachmentPick(files);
    });
    const limit = maxAttachmentsPerMessage ?? 4;
    expect(latest.composerAttachments).toHaveLength(limit);
    expect(latest.attachmentNotice).toContain(`max ${limit} attachments`);
  },
);

it("reports cancelled pending messages after stopping the entire conversation", async () => {
  rpc.threads.stop.mockResolvedValue({
    ok: true,
    cancelledRunCount: 1,
    cancelledPendingMessageCount: 2,
  });
  await act(async () => {
    await latest.stopRun();
  });
  expect(rpc.threads.stop).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(toast.success).toHaveBeenCalledWith(
    "Stopped this conversation and cancelled 2 pending messages.",
  );
});

it("keeps an attachment added while a send is in flight", async () => {
  const fileA = new File(["a"], "a.txt", { type: "text/plain" });
  const fileB = new File(["b"], "b.txt", { type: "text/plain" });
  rpc.artifacts.create.mockImplementation(async ({ name }: { name: string }) => ({
    id: `artifact-${name}`,
  }));
  let finishSend!: () => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = () => resolve({ runId: "run-1", taskId: "task-1" });
    }),
  );
  act(() => void latest.onAttachmentPick([fileA]));

  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("", [], "nonce-1");
  });
  await flush();
  act(() => void latest.onAttachmentPick([fileB]));
  finishSend();
  await act(async () => void (await sent));

  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ artifactIds: ["artifact-a.txt"] }),
  );
  expect(latest.composerAttachments.map((pending) => pending.file)).toEqual([fileB]);
});

const digest = { kind: "routine" as const, id: "routine-1", name: "digest" };
const review = { kind: "routine" as const, id: "routine-2", name: "review" };

async function send(text: string, mentions: (typeof digest)[]) {
  let accepted!: boolean;
  await act(async () => {
    accepted = await latest.sendMessage(text, mentions, "nonce-1");
  });
  return accepted;
}

it("sends text and routines as one request and gives the draft back when it fails", async () => {
  // Before, the routines ran on their own first, so a failed text send could not be retried.
  rpc.routines.testRun.mockResolvedValue({ runId: "routine-run" });
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  rpc.threads.sendWithRoutines.mockRejectedValue(new Error("offline"));

  expect(await send("@digest @review and the notes", [digest, review])).toBe(false);

  expect(rpc.routines.testRun).not.toHaveBeenCalled();
  expect(rpc.threads.send).not.toHaveBeenCalled();
  expect(rpc.threads.sendWithRoutines).toHaveBeenCalledTimes(1);
  expect(rpc.threads.sendWithRoutines).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: "bot-1",
      clientNonce: "nonce-1",
      routineIds: ["routine-1", "routine-2"],
      text: expect.stringContaining("and the notes"),
    }),
  );
});

it("clears the draft once the send with routines is accepted", async () => {
  rpc.threads.sendWithRoutines.mockResolvedValue({
    routineRunIds: ["routine-run"],
    send: { runId: "run-1", taskId: "task-1", seq: 1 },
  });

  expect(await send("@digest and the notes", [digest])).toBe(true);
  expect(rpc.threads.sendWithRoutines).toHaveBeenCalledTimes(1);
});

it("runs routines without text in one request", async () => {
  rpc.routines.testRun.mockImplementation(async ({ routineId }: { routineId: string }) => {
    if (routineId === review.id) throw new Error("offline");
    return { runId: "routine-run" };
  });
  rpc.threads.sendWithRoutines.mockRejectedValueOnce(new Error("offline"));

  expect(await send("@digest @review", [digest, review])).toBe(false);
  expect(rpc.routines.testRun).not.toHaveBeenCalled();
  expect(rpc.threads.sendWithRoutines).toHaveBeenCalledWith({
    botId: "bot-1",
    clientNonce: "nonce-1",
    routineIds: ["routine-1", "routine-2"],
  });

  rpc.threads.sendWithRoutines.mockResolvedValueOnce({ routineRunIds: ["a", "b"] });
  expect(await send("@digest @review", [digest, review])).toBe(true);
  expect(rpc.threads.send).not.toHaveBeenCalled();
});

it("opens a mentioned group without running anything", async () => {
  const team = { kind: "group" as const, id: "group-2", name: "Team" };
  let accepted!: boolean;
  await act(async () => {
    accepted = await latest.sendMessage("@Team", [team], "nonce-1");
  });

  expect(accepted).toBe(true);
  expect(navigate).toHaveBeenCalledWith("/app/g/group-2");
  expect(rpc.threads.sendWithRoutines).not.toHaveBeenCalled();
  expect(rpc.threads.send).not.toHaveBeenCalled();
});

it("asks the chat to follow on submit, before the send lands", async () => {
  let finishSend!: () => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = () => resolve({ runId: "run-1", taskId: "task-1" });
    }),
  );
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("hello", [], "nonce-1");
  });
  expect(latest.sentCount).toBe(1);
  finishSend();
  await act(async () => void (await sent));
  expect(latest.sentCount).toBe(1);

  rpc.threads.sendWithRoutines.mockResolvedValue({ routineRunIds: ["routine-run"] });
  expect(await send("@digest", [digest])).toBe(true);
  expect(rpc.threads.sendWithRoutines).toHaveBeenCalledWith(
    expect.not.objectContaining({ text: expect.anything() }),
  );
  expect(latest.sentCount).toBe(2);
});

it("shows the text and its files before the upload and the send finish", async () => {
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:photo", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => undefined, configurable: true });
  const photo = new File(["png"], "photo.png", { type: "image/png" });
  let finishUpload!: () => void;
  rpc.artifacts.create.mockReturnValue(
    new Promise((resolve) => {
      finishUpload = () => resolve({ id: "artifact-photo.png" });
    }),
  );
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      resolve({ runId: "run-1", taskId: "task-1", messageId: "input:nonce-1" });
    }),
  );
  act(() => void latest.onAttachmentPick([photo]));

  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("look", [], "nonce-1");
  });
  await flush();

  expect(latest.pendingSends).toHaveLength(1);
  expect(latest.pendingSends[0]).toMatchObject({
    nonce: "nonce-1",
    text: "look",
    status: "sending",
    attachments: [{ name: "photo.png", mimeType: "image/png", file: photo }],
  });

  await act(async () => {
    finishUpload();
    await sent;
  });
  expect(latest.pendingSends[0]).toMatchObject({
    status: "accepted",
    messageId: "input:nonce-1",
  });
});

it("sends a message that only quotes a warehouse source and keeps the chip on the waiting bubble", async () => {
  let finishSend!: (value: unknown) => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = resolve;
    }),
  );
  const refs = [{ id: "src_1", title: "项目笔记", kind: "local_dir" }];
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("", [], "nonce-1", undefined, undefined, ["src_1"], refs);
  });
  await flush();
  expect(latest.pendingSends).toHaveLength(1);
  expect(latest.pendingSends[0]?.request.contextSourceIds).toEqual(["src_1"]);
  expect(latest.pendingSends[0]?.request.contextSources).toEqual(refs);
  await act(async () => {
    finishSend({ runId: "run-1", taskId: "task-1", messageId: "input:nonce-1" });
    await sent;
  });
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ contextSourceIds: ["src_1"] }),
  );
});

it("stops showing the bubble once the accepted message is in the transcript", async () => {
  rpc.threads.send.mockResolvedValue({
    runId: "run-1",
    taskId: "task-1",
    messageId: "input:nonce-1",
  });
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("hello", [], "nonce-1");
  });
  await act(async () => void (await sent));
  expect(latest.pendingSends).toHaveLength(1);

  snapshot = {
    threadId: "thread-1",
    cursor: 2,
    botId: "bot-1",
    run: null,
    olderCursor: null,
    messages: [
      {
        id: "input:nonce-1",
        threadId: "thread-1",
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "hello" }],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
  act(() => root.render(<Harness />));
  expect(latest.pendingSends).toEqual([]);
});

it("hides the reply the moment the message is sent, not when its receipt lands", async () => {
  let finishSend!: (value: unknown) => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = resolve;
    }),
  );
  act(() => {
    latest.setReplyTarget({
      id: "original",
      threadId: "thread-1",
      seq: 1,
      role: "bot" as const,
      botId: "bot-1",
      blocks: [{ kind: "text" as const, text: "Original answer" }],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    latest.setReplyQuote("Original");
  });
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("follow up", [], "slow-send");
  });
  await flush();
  // The transcript already shows the message; a submission still in flight must not keep
  // the composer claiming it is replying.
  expect(latest.pendingSends).toHaveLength(1);
  expect(latest.replyTarget).toBeNull();
  expect(latest.replyQuote).toBeNull();
  await act(async () => {
    finishSend({ runId: "run-1", taskId: "task-1", messageId: "input:slow-send" });
    await sent;
  });
  await flush();
  expect(latest.replyTarget).toBeNull();
});

it("brings the reply back only when the failed draft comes back", async () => {
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  const parent = {
    id: "original",
    threadId: "thread-1",
    seq: 1,
    role: "bot" as const,
    botId: "bot-1",
    blocks: [{ kind: "text" as const, text: "Original answer" }],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  act(() => {
    latest.setReplyTarget(parent);
    latest.setReplyQuote("Original");
  });
  await act(async () => {
    await latest.sendMessage("restored", [], "restored-send");
    latest.settleSendOutcome("restored-send", "restored");
  });
  expect(latest.replyTarget?.id).toBe("original");
  expect(latest.replyQuote).toBe("Original");

  await act(async () => {
    latest.setReplyTarget(parent);
    await latest.sendMessage("kept", [], "kept-send");
    latest.settleSendOutcome("kept-send", "kept");
  });
  // The transcript owns the message and its reply; the composer stays free for the next one.
  expect(latest.replyTarget).toBeNull();
});

it("captures the quoted parent before the draft is cleared and retains it on failure", async () => {
  const parent = {
    id: "original",
    threadId: "thread-1",
    seq: 1,
    role: "bot" as const,
    botId: "bot-1",
    blocks: [{ kind: "text" as const, text: "**Original answer**" }],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  act(() => {
    latest.setReplyTarget(parent);
    latest.setReplyQuote("Original");
  });
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  await act(async () => {
    await latest.sendMessage("follow up", [], "quoted-send");
    latest.settleSendOutcome("quoted-send", "kept");
    latest.clearReply();
  });
  expect(latest.pendingSends[0]).toMatchObject({
    status: "failed",
    replyPreview: { role: "bot", botId: "bot-1", text: "Original answer" },
    request: { replyToMessageId: parent.id, replyQuote: "Original" },
  });
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({
      replyToMessageId: parent.id,
      replyQuote: "Original",
    }),
  );
});

it.each([false, true])(
  "reconciles a live message before its receipt arrives (with image: %s)",
  async (withImage) => {
    let finishSend!: () => void;
    rpc.threads.send.mockReturnValue(
      new Promise((resolve) => {
        finishSend = () => resolve({ runId: "run-1", taskId: "task-1", messageId: "server-id" });
      }),
    );
    if (withImage) {
      URL.createObjectURL = vi.fn(() => "blob:photo");
      URL.revokeObjectURL = vi.fn();
      rpc.artifacts.create.mockResolvedValue({ id: "uploaded-photo" });
      act(() => latest.onAttachmentPick([new File(["photo"], "photo.png", { type: "image/png" })]));
    }
    let sent!: Promise<boolean>;
    act(() => {
      sent = latest.sendMessage("hello", [], "early-message");
    });
    await flush();
    expect(latest.pendingSends).toHaveLength(1);
    snapshot = {
      threadId: "thread-1",
      botId: "bot-1",
      cursor: 1,
      run: null,
      olderCursor: null,
      messages: [
        {
          id: "server-id",
          threadId: "thread-1",
          seq: 1,
          role: "user",
          clientNonce: "early-message",
          blocks: [{ kind: "text", text: "hello" }],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    act(() => root.render(<Harness />));
    expect(latest.pendingSends).toEqual([]);
    // The transcript shows the picture now, so the composer must not take it back while the
    // receipt is still in flight.
    expect(latest.composerAttachments).toEqual([]);
    await act(async () => {
      finishSend();
      await sent;
    });
    expect(latest.pendingSends).toEqual([]);
    expect(rpc.threads.send).toHaveBeenCalledTimes(1);
  },
);

it("anchors a send to durable messages instead of a temporary progress sequence", async () => {
  snapshot = {
    threadId: "thread-1",
    botId: "bot-1",
    cursor: 100,
    run: null,
    olderCursor: null,
    messages: [
      {
        id: "earlier",
        threadId: "thread-1",
        seq: 5,
        role: "bot",
        createdAt: "2026-01-01T00:00:00.000Z",
        blocks: [{ kind: "text", text: "Earlier" }],
      },
      {
        id: "progress:run",
        threadId: "thread-1",
        seq: 100,
        role: "bot",
        createdAt: "2026-01-01T00:00:01.000Z",
        blocks: [{ kind: "text", text: "Working" }],
      },
    ],
  };
  act(() => root.render(<Harness />));
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  await act(async () => {
    await latest.sendMessage("A", [], "nonce-anchor");
    latest.settleSendOutcome("nonce-anchor", "kept");
  });
  expect(latest.pendingSends[0]).toMatchObject({ afterSeq: 5, status: "failed" });
});

it("removes a fast failed send immediately when Composer restores its draft", async () => {
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  await act(async () => {
    await latest.sendMessage("restore me", [], "nonce-restore");
    latest.settleSendOutcome("nonce-restore", "restored");
  });
  expect(latest.pendingSends).toEqual([]);
});

it("keeps a failed message until a composer takes it back", async () => {
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("hello", [], "nonce-1");
  });
  await act(async () => void (await sent));

  // Nothing is lost while the composer decides: the message is still here with its error.
  expect(latest.pendingSends).toHaveLength(1);
  expect(latest.pendingSends[0]).toMatchObject({ text: "hello", status: "sending" });
  expect(latest.pendingSends[0]?.error).toBeTruthy();
  expect(latest.sendError).toBeTruthy();

  act(() => latest.settleSendOutcome("nonce-1", "restored"));
  expect(latest.pendingSends).toEqual([]);
});

it("leaves a failed message in place when the composer cannot take it back", async () => {
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("hello", [], "nonce-1");
  });
  await act(async () => void (await sent));

  act(() => latest.settleSendOutcome("nonce-1", "kept"));
  expect(latest.pendingSends).toHaveLength(1);
  expect(latest.pendingSends[0]).toMatchObject({ status: "failed", text: "hello" });
  expect(latest.pendingSends[0]?.error).toBeTruthy();
});

it("gives the composer's files up when the failed message stays in the transcript", async () => {
  const photo = new File(["a"], "a.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([photo]));
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("hello", [], "nonce-1");
  });
  await act(async () => void (await sent));
  expect(latest.activePendingAttachments).toHaveLength(1);

  act(() => latest.settleSendOutcome("nonce-1", "kept"));
  // The bubble holds the file now; the composer is free for the next message.
  expect(latest.activePendingAttachments).toEqual([]);
  expect(latest.pendingSends).toHaveLength(1);
});

it("hands a picked file to the bubble as the send starts", async () => {
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:photo", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => undefined, configurable: true });
  const photo = new File(["png"], "photo.png", { type: "image/png" });
  let finishUpload!: () => void;
  rpc.artifacts.create.mockReturnValue(
    new Promise((resolve) => {
      finishUpload = () => resolve({ id: "artifact-photo" });
    }),
  );
  rpc.threads.send.mockResolvedValue({
    runId: "run-1",
    taskId: "task-1",
    messageId: "input:nonce-1",
  });
  act(() => void latest.onAttachmentPick([photo]));

  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("look", [], "nonce-1");
  });
  await flush();

  // While the upload is still running the file is in the bubble and nowhere else, so it never
  // shows in two places at once.
  expect(latest.pendingSends[0]?.attachments).toHaveLength(1);
  expect(latest.composerAttachments).toEqual([]);

  await act(async () => {
    finishUpload();
    await sent;
  });
});

it("puts the file back with a draft that comes back", async () => {
  const photo = new File(["a"], "a.txt", { type: "text/plain" });
  rpc.artifacts.create.mockResolvedValue({ id: "artifact-a.txt" });
  act(() => void latest.onAttachmentPick([photo]));
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("keep me", [], "nonce-1");
  });
  await act(async () => void (await sent));
  expect(latest.composerAttachments).toEqual([]);

  act(() => latest.settleSendOutcome("nonce-1", "restored"));
  expect(latest.pendingSends).toEqual([]);
  expect(latest.composerAttachments.map((pending) => pending.file)).toEqual([photo]);
});

it("retries a failed message under its own nonce, reusing what already uploaded", async () => {
  const first = new File(["a"], "a.txt", { type: "text/plain" });
  const second = new File(["b"], "b.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([first, second]));
  let attempted = 0;
  rpc.artifacts.create.mockImplementation(async ({ name }: { name: string }) => {
    if (name === "b.txt" && attempted++ === 0) throw new Error("offline");
    return { id: `artifact-${name}` };
  });
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("both", [], "nonce-1");
  });
  await act(async () => void (await sent));
  act(() => latest.settleSendOutcome("nonce-1", "kept"));
  expect(latest.pendingSends[0]?.status).toBe("failed");

  rpc.threads.send.mockResolvedValue({
    runId: "run-1",
    taskId: "task-1",
    messageId: "input:nonce-1",
  });
  await act(async () => void (await latest.retryPendingSend("nonce-1")));

  expect(rpc.artifacts.create).toHaveBeenCalledTimes(3);
  expect(rpc.threads.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      clientNonce: "nonce-1",
      artifactIds: ["artifact-a.txt", "artifact-b.txt"],
    }),
  );
  expect(latest.pendingSends[0]).toMatchObject({ status: "accepted", messageId: "input:nonce-1" });
});

it("retains uploads across a second failed retry and a later successful retry", async () => {
  const file = new File(["a"], "a.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([file]));
  rpc.artifacts.create.mockResolvedValue({ id: "artifact-original" });
  rpc.threads.send.mockRejectedValue(new Error("offline"));
  await act(async () => {
    await latest.sendMessage("original", [], "retry-nonce");
    // This callback runs in Composer immediately, before another render is guaranteed.
    latest.settleSendOutcome("retry-nonce", "kept");
  });
  expect(latest.pendingSends[0]?.status).toBe("failed");
  expect(latest.activePendingAttachments).toEqual([]);
  let rejectRetry!: (error: Error) => void;
  rpc.threads.send.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectRetry = reject;
      }),
  );
  let retry!: Promise<void>;
  act(() => {
    retry = latest.retryPendingSend("retry-nonce");
  });
  await flush();
  expect(latest.pendingSends[0]?.status).toBe("sending");
  await act(async () => {
    rejectRetry(new Error("still offline"));
    await retry;
  });
  rpc.threads.send.mockResolvedValue({ runId: "run", taskId: "task", messageId: "message" });
  await act(async () => {
    await latest.retryPendingSend("retry-nonce");
  });
  expect(rpc.artifacts.create).toHaveBeenCalledTimes(1);
  expect(rpc.threads.send).toHaveBeenCalledTimes(3);
  for (const [input] of rpc.threads.send.mock.calls) {
    expect(input).toMatchObject({
      clientNonce: "retry-nonce",
      artifactIds: ["artifact-original"],
      text: "original",
    });
  }
});

it("resends a retained image as a file with its original nonce, text and uploaded artifact", async () => {
  const file = new File(["image"], "photo.png", { type: "image/png" });
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:photo", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
  act(() => void latest.onAttachmentPick([file]));
  rpc.artifacts.create.mockResolvedValue({ id: "photo-artifact" });
  rpc.threads.send.mockRejectedValue({
    status: 409,
    data: { reason: "model_image_input_unsupported" },
  });
  await act(async () => {
    await latest.sendMessage("original picture", [], "photo-nonce");
    latest.settleSendOutcome("photo-nonce", "kept");
  });
  expect(latest.pendingSends[0]).toMatchObject({ status: "failed", imageConfirmation: true });
  rpc.threads.send.mockResolvedValue({ runId: "run", taskId: "task", messageId: "message" });
  await act(async () => {
    await latest.retryPendingSend("photo-nonce", "file");
  });
  expect(rpc.artifacts.create).toHaveBeenCalledTimes(1);
  expect(rpc.threads.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      clientNonce: "photo-nonce",
      imageHandling: "file",
      text: "original picture",
      artifactIds: ["photo-artifact"],
    }),
  );
});

it("prepares and uploads every picked file at once, keeping their order", async () => {
  const first = new File(["a"], "a.txt", { type: "text/plain" });
  const second = new File(["b"], "b.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([first, second]));
  let finishFirst!: () => void;
  let finishSecond!: () => void;
  rpc.artifacts.create
    .mockImplementationOnce(
      ({ name }: { name: string }) =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ id: `artifact-${name}` });
        }),
    )
    .mockImplementationOnce(
      ({ name }: { name: string }) =>
        new Promise((resolve) => {
          finishSecond = () => resolve({ id: `artifact-${name}` });
        }),
    );
  rpc.threads.send.mockResolvedValue({ runId: "run-1", taskId: "task-1" });

  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("both", [], "nonce-1");
  });
  await flush();
  // Neither upload waited for the other to finish.
  expect(rpc.artifacts.create).toHaveBeenCalledTimes(2);

  finishSecond();
  finishFirst();
  await act(async () => void (await sent));
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ artifactIds: ["artifact-a.txt", "artifact-b.txt"] }),
  );
});

it("re-uploads only the file whose upload failed", async () => {
  const first = new File(["a"], "a.txt", { type: "text/plain" });
  const second = new File(["b"], "b.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([first, second]));
  let firstFileAttempts = 0;
  rpc.artifacts.create.mockImplementation(async ({ name }: { name: string }) => {
    if (name === "a.txt" && firstFileAttempts++ === 0) throw new Error("upload failed");
    return { id: `artifact-${name}` };
  });
  rpc.threads.send.mockResolvedValue({ runId: "run-1", taskId: "task-1" });

  let failed!: Promise<boolean>;
  act(() => {
    failed = latest.sendMessage("both", [], "nonce-1");
  });
  await act(async () => void (await failed));
  expect(rpc.artifacts.create).toHaveBeenCalledTimes(2);
  expect(rpc.threads.send).not.toHaveBeenCalled();

  expect(await send("both", [])).toBe(true);
  // The file that already uploaded is reused; only the failed one travels again.
  expect(rpc.artifacts.create).toHaveBeenCalledTimes(3);
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ artifactIds: ["artifact-a.txt", "artifact-b.txt"] }),
  );
});

it("files a message sent to a mentioned group with that group, not the chat it was typed in", async () => {
  const team = { kind: "group" as const, id: "group-2", name: "Team" };
  let finishSend!: () => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = () =>
        resolve({ runId: "run-1", taskId: "task-1", messageId: "group-input:nonce-1" });
    }),
  );

  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("@Team run the release", [team], "nonce-1");
  });
  await flush();

  // In flight, this private chat shows nothing: the message is going to the group.
  expect(latest.pendingSends).toEqual([]);
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ groupId: "group-2", clientNonce: "nonce-1" }),
  );

  finishSend();
  await act(async () => void (await sent));
  expect(navigate).toHaveBeenCalledWith("/app/g/group-2");
  // Coming back to this chat still shows nothing, because nothing was sent here.
  expect(latest.pendingSends).toEqual([]);
});

it("keeps a picked file on the device, so a reload finds it again", async () => {
  const file = new File(["a"], "a.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([file]));
  await flush();

  expect(writeStoredAttachments).toHaveBeenCalledTimes(1);
  expect(writeStoredAttachments).toHaveBeenCalledWith("bot-1", [
    expect.objectContaining({ name: "a.txt", mimeType: "text/plain", file }),
  ]);
});

it("restores the files a reload left in the composer", async () => {
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:restored", configurable: true });
  const photo = new File(["png"], "photo.png", { type: "image/png" });
  storedAttachments.set("bot-1", [
    {
      id: "photo.png-3-0-0",
      name: "photo.png",
      mimeType: "image/png",
      width: 4,
      height: 3,
      file: photo,
    },
  ]);
  // A fresh page: the shell reads the device before its first composer shows anything.
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
  await flush();

  expect(latest.composerAttachments.map((attachment) => attachment.file)).toEqual([photo]);
  expect(latest.composerAttachments[0]?.previewUrl).toBe("blob:restored");
  expect(latest.composerAttachments[0]?.width).toBe(4);
  // What was just read is not written straight back.
  expect(writeStoredAttachments).not.toHaveBeenCalled();
});

it("takes a removed file off the device too", async () => {
  const file = new File(["a"], "a.txt", { type: "text/plain" });
  act(() => void latest.onAttachmentPick([file]));
  await flush();
  act(() => latest.removeAttachment(latest.composerAttachments[0]!));
  await flush();

  expect(forgetStoredAttachments).toHaveBeenCalledWith("bot-1");
});

it("leaves nothing behind once the message with its file is accepted", async () => {
  const file = new File(["a"], "a.txt", { type: "text/plain" });
  rpc.artifacts.create.mockResolvedValue({ id: "artifact-a.txt" });
  rpc.threads.send.mockResolvedValue({ runId: "run-1", taskId: "task-1", messageId: "input:1" });
  act(() => void latest.onAttachmentPick([file]));
  await flush();

  await send("with a file", []);
  await flush();

  expect(latest.composerAttachments).toEqual([]);
  expect(forgetStoredAttachments).toHaveBeenCalledWith("bot-1");
});


it("keeps a message the busy server queued out of the transcript and sends its draft", async () => {
  rpc.threads.send.mockResolvedValue({
    taskId: "q1",
    runId: "q1",
    seq: -1,
    queued: true,
    queueId: "q1",
  });
  let accepted = false;
  await act(async () => {
    accepted = await latest.sendMessage("hello", [], "queued-nonce", undefined, {
      text: "hello draft",
      bindings: [],
    });
  });
  await flush();
  expect(accepted).toBe(true);
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: "bot-1",
      clientNonce: "queued-nonce",
      text: "hello",
      draftText: "hello draft",
      draftBindings: [],
    }),
  );
  expect(latest.pendingSends).toEqual([]);
});

it("drives the waiting queue through its RPC calls", async () => {
  const item = {
    id: "q1",
    conversationId: "conv-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "hello",
    position: 0,
    createdAt: 1,
  };
  await act(async () => {
    await latest.sendQueuedMessage(item);
    await latest.removeQueuedMessage(item);
    await latest.reorderQueuedMessages(["q2", "q1"]);
  });
  expect(rpc.threads.queueSend).toHaveBeenCalledWith({ botId: "bot-1", id: "q1" });
  expect(rpc.threads.queueRemove).toHaveBeenCalledWith({ botId: "bot-1", id: "q1" });
  expect(rpc.threads.queueReorder).toHaveBeenCalledWith({ botId: "bot-1", ids: ["q2", "q1"] });
});

function runningSnapshot(overrides: Partial<ThreadSnapshot> = {}): ThreadSnapshot {
  return {
    threadId: "thread-1",
    cursor: 1,
    botId: "bot-1",
    run: {
      id: "run-live",
      botId: "bot-1",
      threadId: "thread-1",
      taskId: "task-live",
      status: "running",
      trigger: "user",
      routineId: null,
      modelProvider: null,
      modelId: null,
      error: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    olderCursor: null,
    messages: [],
    ...overrides,
  };
}

it("shows a queued receipt in the waiting strip without reloading the chat or the roster", async () => {
  const item = {
    id: "q1",
    conversationId: "conv-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "hello",
    position: 1,
    createdAt: 10,
  };
  snapshot = runningSnapshot({ queue: { paused: true, items: [] } });
  act(() => root.render(<Harness />));
  rpc.threads.send.mockResolvedValue({
    taskId: "q1",
    runId: "q1",
    seq: -1,
    queued: true,
    queueId: "q1",
    queueItem: item,
  });
  let accepted = false;
  await act(async () => {
    accepted = await latest.sendMessage("hello", [], "queued-nonce");
  });
  await flush();

  expect(accepted).toBe(true);
  expect(refreshBots).not.toHaveBeenCalled();
  expect(refreshThread).not.toHaveBeenCalled();
  // Nothing entered the transcript, so the chat is not asked to follow a new reply.
  expect(latest.sentCount).toBe(0);
  expect(snapshotUpdates).toHaveLength(1);
  expect(snapshotUpdates[0]?.queue).toEqual({ paused: false, items: [item] });
  expect(latest.pendingSends).toEqual([]);
});

it("keeps one waiting entry when a queued receipt names an item already on the strip", async () => {
  const waiting = {
    id: "q1",
    conversationId: "conv-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "hello",
    position: 0,
    createdAt: 10,
  };
  const confirmed = { ...waiting, updatedAt: 11 };
  snapshot = runningSnapshot({ queue: { paused: false, items: [waiting] } });
  act(() => root.render(<Harness />));
  rpc.threads.send.mockResolvedValue({
    taskId: "q1",
    runId: "q1",
    seq: -1,
    queued: true,
    queueId: "q1",
    queueItem: confirmed,
  });
  await act(async () => {
    await latest.sendMessage("hello", [], "queued-nonce");
  });

  expect(refreshBots).not.toHaveBeenCalled();
  expect(refreshThread).not.toHaveBeenCalled();
  expect(snapshotUpdates).toHaveLength(1);
  expect(snapshotUpdates[0]?.queue?.items).toEqual([confirmed]);
});

it("puts a queued retry on the waiting strip without reloading the chat", async () => {
  const item = {
    id: "q2",
    conversationId: "conv-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "retry me",
    position: 0,
    createdAt: 20,
  };
  snapshot = runningSnapshot({ queue: { paused: false, items: [] } });
  act(() => root.render(<Harness />));
  rpc.threads.send.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await latest.sendMessage("retry me", [], "retry-nonce");
    latest.settleSendOutcome("retry-nonce", "kept");
  });
  expect(latest.pendingSends[0]?.status).toBe("failed");
  refreshBots.mockClear();
  refreshThread.mockClear();
  snapshotUpdates = [];
  rpc.threads.send.mockResolvedValue({
    taskId: "q2",
    runId: "q2",
    seq: -1,
    queued: true,
    queueId: "q2",
    queueItem: item,
  });
  await act(async () => {
    await latest.retryPendingSend("retry-nonce");
  });
  await flush();

  expect(refreshBots).not.toHaveBeenCalled();
  expect(refreshThread).not.toHaveBeenCalled();
  expect(snapshotUpdates).toHaveLength(1);
  expect(snapshotUpdates[0]?.queue).toEqual({ paused: false, items: [item] });
  expect(latest.pendingSends).toEqual([]);
});

it("puts a withdrawn waiting message back into the composer with its file, reply and draft", async () => {
  const parent = {
    id: "original",
    threadId: "thread-1",
    seq: 1,
    role: "bot" as const,
    botId: "bot-1",
    blocks: [{ kind: "text" as const, text: "Original answer" }],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  snapshot = {
    threadId: "thread-1",
    cursor: 2,
    botId: "bot-1",
    run: null,
    olderCursor: null,
    messages: [parent],
  };
  act(() => root.render(<Harness />));
  rpc.threads.queueWithdraw.mockResolvedValue({
    item: {
      id: "q1",
      conversationId: "conv-1",
      botId: "bot-1",
      botIds: ["bot-1"],
      text: "with file",
      replyToMessageId: "original",
      replyQuote: "Original",
      attachmentIds: ["artifact-a.txt"],
      attachments: [{ id: "artifact-a.txt", name: "a.txt", mimeType: "text/plain", size: 3 }],
      draftText: "with file",
      draftBindings: [],
      position: 0,
      createdAt: 1,
    },
  });
  rpc.artifacts.getById.mockResolvedValue({
    id: "artifact-a.txt",
    contentBase64: btoa("abc"),
  });
  await act(async () => {
    await latest.withdrawQueuedMessage({
      id: "q1",
      conversationId: "conv-1",
      botId: "bot-1",
      botIds: ["bot-1"],
      text: "with file",
      attachmentIds: ["artifact-a.txt"],
      attachments: [{ id: "artifact-a.txt", name: "a.txt", mimeType: "text/plain", size: 3 }],
      draftText: "with file",
      draftBindings: [],
      position: 0,
      createdAt: 1,
    });
  });
  await flush();
  expect(rpc.threads.queueWithdraw).toHaveBeenCalledWith({ botId: "bot-1", id: "q1" });
  expect(latest.restoredDraft).toMatchObject({ text: "with file", bindings: [] });
  expect(latest.composerAttachments.map((attachment) => attachment.file.name)).toEqual(["a.txt"]);
  expect(await latest.composerAttachments[0]!.file.text()).toBe("abc");
  expect(latest.replyTarget?.id).toBe("original");
  expect(latest.replyQuote).toBe("Original");
});

it("draws a message to a busy chat in the waiting strip from the first frame", async () => {
  const item = {
    id: "busy-nonce",
    conversationId: "conv-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "hello",
    position: 0,
    createdAt: 10,
  };
  snapshot = runningSnapshot({ queue: { paused: false, items: [] } });
  act(() => root.render(<Harness />));
  let finish!: (value: never) => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let sending!: Promise<boolean>;
  await act(async () => {
    sending = latest.sendMessage("hello", [], "busy-nonce");
    await Promise.resolve();
  });
  // The chat is still answering, so the message waits in the strip instead of showing as a
  // sent bubble that would vanish a moment later.
  expect(latest.pendingSends).toEqual([]);
  expect(latest.queuedMessages.map((entry) => [entry.id, entry.pending])).toEqual([
    ["busy-nonce", true],
  ]);
  await act(async () => {
    finish({
      taskId: "busy-nonce",
      runId: "busy-nonce",
      seq: -1,
      queued: true,
      queueId: "busy-nonce",
      queueItem: item,
    } as never);
    await sending;
  });
  await flush();
  expect(latest.pendingSends).toEqual([]);
  expect(latest.queuedMessages).toEqual([]);
  expect(snapshotUpdates.at(-1)?.queue).toEqual({ paused: false, items: [item] });
});

it("clears the waiting strip when a busy chat accepts the message instead of queueing it", async () => {
  snapshot = runningSnapshot({ queue: { paused: false, items: [] } });
  act(() => root.render(<Harness />));
  let finish!: (value: never) => void;
  rpc.threads.send.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let sending!: Promise<boolean>;
  await act(async () => {
    sending = latest.sendMessage("hello", [], "accepted-nonce");
    await Promise.resolve();
  });
  expect(latest.queuedMessages.map((entry) => entry.id)).toEqual(["accepted-nonce"]);
  await act(async () => {
    finish({
      taskId: "accepted-nonce",
      runId: "accepted-nonce",
      seq: -1,
      messageId: "input:accepted-nonce",
    } as never);
    await sending;
  });
  await flush();
  // The server answered with a transcript message rather than a waiting item, so the strip must
  // let go of the optimistic row and the message belongs in the chat.
  expect(latest.queuedMessages).toEqual([]);
  expect(latest.pendingSends).toEqual([
    expect.objectContaining({
      nonce: "accepted-nonce",
      status: "accepted",
      messageId: "input:accepted-nonce",
    }),
  ]);
  expect(latest.pendingSends[0]?.queueing).not.toBe(true);
});
