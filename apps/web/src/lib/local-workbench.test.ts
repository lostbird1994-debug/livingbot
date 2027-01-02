// @vitest-environment jsdom

import {
  ArtifactSchema,
  ArtifactWithContentSchema,
  GroupSchema,
  ThreadSnapshotSchema,
} from "@livingbot/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  adoptConnection,
  botStatus,
  forgetConnection,
  localConnected,
  localConnection,
  localLiveMessageEvent,
  localQuietMessageRecord,
  localRpc,
  localUploadAttachment,
  openLocalThreadEvents,
  subscribeLocalResults,
} from "./local-workbench";

const prompt = {
  id: "question:one",
  engineId: "one",
  kind: "question",
  taskId: "task-1",
  runId: "run-1",
  conversationId: "conversation-1",
  sessionKey: "synthetic",
  generation: 1,
  title: "选择交付位置",
  status: "pending",
  createdAt: 2,
  expiresAt: 9999999999999,
  decisions: [],
  questions: [
    {
      id: "target",
      question: "选择交付位置",
      header: "",
      multiSelect: false,
      allowOther: true,
      options: [{ value: "local", label: "本机文件" }],
    },
  ],
};
const calls: { path: string; body: unknown }[] = [];

it.each([{ modelProvider: "example", modelId: "example" }, { thinkingLevel: "high" }])(
  "rejects unsupported per-Bot model overrides before making a request: %j",
  async (override) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      localRpc("bots.update", {
        botId: "bot-1",
        name: "Example",
        ...override,
      }),
    ).rejects.toThrow("本机模型由全局设置统一管理");
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each(["crossSpaceCommunication", "fleetManagement"])(
  "rejects unsupported %s before making any local request",
  async (field) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const value of [true, false]) {
      await expect(
        localRpc("bots.update", {
          botId: "bot-1",
          name: "Example",
          [field]: value,
        }),
      ).rejects.toThrow("本机模式暂不支持");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("returns the saved read-aloud preference instead of replacing it with a fixed default", async () => {
  let saved = { id: "bot-1", name: "Example", agentId: "example", autoSpeak: false };
  const patches: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path.endsWith("/private-conversation")) return Response.json({ id: "main" });
      if (path === "/api/bots/bot-1" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        patches.push(patch);
        saved = { ...saved, ...patch };
        return Response.json(saved);
      }
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    }),
  );
  for (const autoSpeak of [true, false]) {
    await expect(localRpc("bots.update", { botId: "bot-1", autoSpeak })).resolves.toMatchObject({
      autoSpeak,
    });
  }
  expect(patches).toEqual([
    { botId: "bot-1", autoSpeak: true },
    { botId: "bot-1", autoSpeak: false },
  ]);
});

it("retries the newest turn on the conversation it was asked in, not the Bot main thread", async () => {
  const requests: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({
          bots: [
            { id: "bot-1", agentId: "example", name: "Example", spaceId: "local", createdAt: 1 },
          ],
          conversations: [
            {
              id: "session-9",
              kind: "private",
              botIds: ["bot-1"],
              spaceId: "local",
              title: "会话",
              createdAt: 1,
            },
          ],
          tasks: [],
          interactions: [],
          readState: [],
          lastMessageSeq: {},
          lastMessages: {},
        });
      if (path.endsWith("/private-conversation")) return Response.json({ id: "main" });
      if (path === "/api/conversations/session-9/retry") {
        requests.push({ path, body: JSON.parse(String(init?.body)) });
        return Response.json({ runId: "run-9", messageId: "input:turn-1", seq: 0 });
      }
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    }),
  );
  await expect(
    localRpc("threads.retry", {
      botId: "bot-1",
      taskSessionId: "session-9",
      messageId: "msg-9",
    }),
  ).resolves.toEqual({ runId: "run-9", messageId: "input:turn-1", seq: 0 });
  expect(requests).toEqual([
    {
      path: "/api/conversations/session-9/retry",
      body: { botId: "bot-1", messageId: "msg-9" },
    },
  ]);
});

it("refuses a group retry before addressing any conversation", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    localRpc("threads.retry", { groupId: "group-1", messageId: "msg-9" }),
  ).rejects.toThrow("群聊不支持重试");
  await expect(localRpc("threads.retry", { botId: "bot-1" })).rejects.toThrow("缺少消息标识");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rewrites a question on the conversation it was asked in, not the Bot main thread", async () => {
  const requests: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({
          bots: [
            { id: "bot-1", agentId: "example", name: "Example", spaceId: "local", createdAt: 1 },
          ],
          conversations: [
            {
              id: "session-9",
              kind: "private",
              botIds: ["bot-1"],
              spaceId: "local",
              title: "会话",
              createdAt: 1,
            },
          ],
          tasks: [],
          interactions: [],
          readState: [],
          lastMessageSeq: {},
          lastMessages: {},
        });
      if (path.endsWith("/private-conversation")) return Response.json({ id: "main" });
      if (path === "/api/conversations/session-9/edit") {
        requests.push({ path, body: JSON.parse(String(init?.body)) });
        return Response.json({ runId: "run-10", messageId: "input:turn-1", seq: 0 });
      }
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    }),
  );
  await expect(
    localRpc("threads.edit", {
      botId: "bot-1",
      taskSessionId: "session-9",
      messageId: "msg-9",
      text: "new words",
    }),
  ).resolves.toEqual({ runId: "run-10", messageId: "input:turn-1", seq: 0 });
  expect(requests).toEqual([
    {
      path: "/api/conversations/session-9/edit",
      body: { botId: "bot-1", messageId: "msg-9", text: "new words" },
    },
  ]);
});

it("refuses a group rewrite or empty words before addressing any conversation", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    localRpc("threads.edit", { groupId: "group-1", messageId: "msg-9", text: "new" }),
  ).rejects.toThrow("群聊不支持改写问题");
  await expect(localRpc("threads.edit", { botId: "bot-1", text: "new" })).rejects.toThrow(
    "缺少消息标识",
  );
  await expect(
    localRpc("threads.edit", { botId: "bot-1", messageId: "msg-9", text: "   " }),
  ).rejects.toThrow("改写后的内容不能为空");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("archives and restores a group with PATCH and only removes it with DELETE", async () => {
  const requests: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      requests.push({
        path,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Response.json({ id: "group-1", kind: "group" });
    }),
  );
  await localRpc("groups.archive", { groupId: "group-1" });
  await localRpc("groups.restore", { groupId: "group-1" });
  await localRpc("groups.remove", { groupId: "group-1" });
  expect(requests).toEqual([
    { path: "/api/conversations/group-1", method: "PATCH", body: { archived: true } },
    { path: "/api/conversations/group-1", method: "PATCH", body: { archived: false } },
    { path: "/api/conversations/group-1", method: "DELETE", body: undefined },
  ]);
});

it("connects a cold desktop renderer through the 2.0 preload without URL credentials", async () => {
  forgetConnection();
  const connect = vi.fn(async () => ({ origin: "http://127.0.0.1:1234", token: "synthetic" }));
  Object.assign(window, { livingbotDesktop: { connect } });
  try {
    expect(await localConnection()).toEqual({
      origin: "http://127.0.0.1:1234",
      token: "synthetic",
    });
    expect(localConnected()).toBe(true);
    expect(connect).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(window, "livingbotDesktop");
  }
});

it("routes local space creation, rename and removal to persistent endpoints", async () => {
  const requests: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ path, method, body });
      if (path === "/api/spaces" && method === "POST") {
        return Response.json({ id: "space-project", name: (body as { name: string }).name });
      }
      if (path === "/api/spaces/space-project" && method === "PATCH") {
        return Response.json({ id: "space-project", name: (body as { name: string }).name });
      }
      return Response.json({ ok: true, activeSpaceId: "local" });
    }),
  );
  const created = (await localRpc("spaces.create", { name: "Project" })) as {
    id: string;
    name: string;
    isDefault: boolean;
    bots: unknown[];
  };
  expect(created).toMatchObject({
    id: "space-project",
    name: "Project",
    isDefault: false,
    bots: [],
  });
  await expect(
    localRpc("spaces.rename", { spaceId: created.id, name: "Renamed" }),
  ).resolves.toEqual({ id: created.id, name: "Renamed" });
  await expect(localRpc("spaces.remove", { spaceId: created.id })).resolves.toEqual({
    ok: true,
    activeSpaceId: "local",
  });
  expect(requests.map(({ path, method }) => [path, method])).toEqual([
    ["/api/spaces", "POST"],
    ["/api/spaces/space-project", "PATCH"],
    ["/api/spaces/space-project", "DELETE"],
  ]);
});

it("loads the local Bot roster without depending on model or routine services", async () => {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      requested.push(url.pathname);
      if (url.pathname === "/api/roster") {
        return Response.json({
          spaces: [
            {
              id: "local",
              name: "本机",
              isDefault: true,
              hasContent: false,
              canRename: false,
              canDelete: false,
              botCount: 0,
              bots: [],
              groups: [],
              botSections: [],
            },
          ],
          tasks: [],
          readState: [],
          lastMessageSeq: {},
          lastMessages: {},
          lastReplyAt: {},
        });
      }
      return Response.json({ error: "optional service unavailable" }, { status: 503 });
    }),
  );

  const roster = (await localRpc("spaces.list", {})) as {
    current: { id: string };
    spaces: { id: string }[];
  };
  expect(roster.current.id).toBe("local");
  expect(roster.spaces.map((space) => space.id)).toEqual(["local"]);
  // The list refresh reads one roster call, never the full snapshot or the model/routine services.
  expect(requested).toEqual(["/api/roster"]);
});

it("keeps a Bot shown as working when its task runs in a hidden feedback conversation", async () => {
  const bots = [{ id: "bot-1", name: "Atlas", agentId: "atlas", spaceId: "local", createdAt: 1 }];
  const conversations = [
    {
      id: "conv-1",
      spaceId: "local",
      kind: "private",
      botIds: ["bot-1"],
      title: "Atlas",
      createdAt: 1,
      updatedAt: 1,
      main: true,
    },
  ];
  // The feedback ticket runs in a hidden conversation that the snapshot never lists as a chat.
  const tasks = [
    {
      id: "task-hidden",
      botId: "bot-1",
      conversationId: "feedback-internal-ft_1",
      status: "running",
      createdAt: 2,
      updatedAt: 2,
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/roster") {
        return Response.json({
          spaces: [
            {
              id: "local",
              name: "本机",
              isDefault: true,
              hasContent: true,
              canRename: false,
              canDelete: false,
              botCount: 1,
              bots: [{ ...bots[0]!, threadId: "conv-1" }],
              groups: [],
              botSections: [],
            },
          ],
          conversations,
          tasks,
          readState: [],
          lastMessageSeq: {},
          lastMessages: {},
          lastReplyAt: {},
        });
      }
      return Response.json({});
    }),
  );

  const roster = (await localRpc("spaces.list", {})) as {
    current: { bots: { id: string; status: string }[] };
    spaces: { bots: { id: string; status: string }[] }[];
  };
  expect(roster.current.bots[0]?.status).toBe("running");
  expect(roster.spaces[0]?.bots[0]?.status).toBe("running");
});

it("parallel workspace-scoped rosters keep their own Bots without changing the selected workspace", async () => {
  const bots = [
    { id: "bot-local", name: "Local", agentId: "local-example", spaceId: "local", createdAt: 1 },
    {
      id: "bot-project",
      name: "Project",
      agentId: "project-example",
      spaceId: "project",
      createdAt: 1,
    },
  ];
  window.localStorage.setItem("livingbot:space-id", "local");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === "/api/roster")
        return Response.json({
          spaces: ["local", "project"].map((id) => ({
            id,
            name: id,
            isDefault: id === "local",
            hasContent: true,
            canRename: id !== "local",
            canDelete: id !== "local",
            botCount: 1,
            bots: bots.filter((bot) => bot.spaceId === id),
            groups: [],
            botSections: [],
          })),
          tasks: [],
          readState: [],
          lastMessageSeq: {},
          lastMessages: {},
          lastReplyAt: {},
        });
      return Response.json({});
    }),
  );
  const [home, project] = (await Promise.all([
    localRpc("spaces.list", {}, "local"),
    localRpc("spaces.list", {}, "project"),
  ])) as [{ current: { bots: { id: string }[] } }, { current: { bots: { id: string }[] } }];
  expect(home.current.bots.map((bot) => bot.id)).toEqual(["bot-local"]);
  expect(project.current.bots.map((bot) => bot.id)).toEqual(["bot-project"]);
  expect(window.localStorage.getItem("livingbot:space-id")).toBe("local");
});

it("routes the Bot to-do RPCs to the persistent local endpoints", async () => {
  const requested: { path: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      requested.push({ path: `${url.pathname}${url.search}`, method });
      if (url.pathname === "/api/scratchpad" && method === "GET") {
        return Response.json([]);
      }
      if (url.pathname === "/api/scratchpad" && method === "POST") {
        return Response.json(
          { id: "todo-1", botId: "bot-1", title: "Task", status: "open" },
          { status: 201 },
        );
      }
      if (url.pathname.endsWith("/update")) {
        return Response.json({ id: "todo-1", botId: "bot-1", title: "Task", status: "done" });
      }
      return Response.json({ ok: true });
    }),
  );

  await localRpc("scratchpad.list", { botId: "bot-1" });
  await localRpc("scratchpad.create", { botId: "bot-1", title: "Task" });
  await localRpc("scratchpad.update", { itemId: "todo-1", status: "done" });
  await localRpc("scratchpad.remove", { itemId: "todo-1" });

  expect(requested).toEqual([
    { path: "/api/scratchpad?botId=bot-1", method: "GET" },
    { path: "/api/scratchpad", method: "POST" },
    { path: "/api/scratchpad/todo-1/update", method: "PATCH" },
    { path: "/api/scratchpad/todo-1/remove", method: "DELETE" },
  ]);
});

it("opens the actual notification destination and retains its read receipt", async () => {
  let receive: ((id: string) => void) | undefined;
  const unsubscribe = vi.fn();
  const open = vi.fn();
  Object.assign(window, {
    livingbotDesktop: {
      onOpenResult: (callback: (id: string) => void) => {
        receive = callback;
        return unsubscribe;
      },
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      calls.push({ path, body: undefined });
      if (path === "/api/notifications/notice-1")
        return Response.json({ id: "notice-1", conversationId: "group-1", botId: "bot-1" });
      if (path === "/api/conversations/group-1")
        return Response.json({ id: "group-1", kind: "group" });
      return Response.json({});
    }),
  );
  try {
    const stop = subscribeLocalResults(open);
    receive?.("notice-1");
    await vi.waitFor(() =>
      expect(calls.some((call) => call.path === "/api/notifications/notice-1/read")).toBe(true),
    );
    expect(open).toHaveBeenCalledWith("/app/g/group-1");
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(window, "livingbotDesktop");
  }
});
let failCancel = false;
beforeEach(() => {
  calls.length = 0;
  failCancel = false;
  forgetConnection();
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({
        path,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      });
      if (path === "/api/files/file-1" && !new URL(url).search) return new Response("交付");
      const value = path.endsWith("/private-conversation")
        ? { id: "conversation-1" }
        : path === "/api/snapshot"
          ? {
              bots: [],
              conversations: [],
              tasks: [{ id: "task-1", conversationId: "conversation-1", status: "waiting" }],
              interactions: [prompt],
              artifacts: [{ id: "file-1", bytes: 42 }],
            }
          : path.endsWith("/messages")
            ? {
                cursor: 37,
                messages: [
                  {
                    id: "msg-1",
                    role: "assistant",
                    botId: "bot-1",
                    runId: "run-1",
                    conversationId: "conversation-1",
                    blocks: [
                      {
                        id: "file",
                        kind: "file",
                        artifactId: "file-1",
                        name: "result.md",
                        mediaType: "text/markdown",
                      },
                      {
                        id: "widget:cv_synthetic",
                        kind: "widget",
                        docId: "cv_synthetic",
                        sessionKey: "synthetic",
                        title: "交互图表",
                      },
                    ],
                    createdAt: 1,
                    updatedAt: 1,
                    final: true,
                  },
                ],
              }
            : path === "/api/tasks/task-1"
              ? { run: { id: "run-1", taskId: "task-1", state: "waiting", createdAt: 1 } }
              : path === "/api/files/file-1" || path.includes("/attachments/")
                ? {
                    id: "file-1",
                    botId: "bot-1",
                    conversationId: "conversation-1",
                    name: "result.md",
                    mediaType: "text/markdown",
                    bytes: 6,
                    createdAt: 1,
                  }
                : {};
      return new Response(JSON.stringify(value), {
        status: path.endsWith("/cancel") && failCancel ? 500 : 200,
      });
    }),
  );
});

it("asks the local service to narrow the file list instead of hiding rows it already has", async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    return path === "/api/snapshot"
      ? Response.json({ conversations: [] })
      : Response.json({ files: [] });
  });
  await localRpc("artifacts.listSpace", {
    botId: "bot-1",
    query: "无锡",
    kind: "sheet",
    limit: 30,
  });
  const list = fetchMock.mock.calls
    .map((call) => new URL(String(call[0])))
    .find((candidate) => candidate.pathname === "/api/files");
  expect(list?.searchParams.get("query")).toBe("无锡");
  expect(list?.searchParams.get("kind")).toBe("sheet");
});

it("tells the composer where each output lives inside the Bot workspace", async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/snapshot") return Response.json({ conversations: [] });
    return Response.json({
      files: [
        {
          id: "art-1",
          botId: "bot-1",
          conversationId: "conversation-1",
          taskId: "task-1",
          name: "季度报告.pdf",
          mediaType: "application/pdf",
          bytes: 20,
          createdAt: 1,
          origin: "delivery",
          sourcePath: "projects/q3/季度报告.pdf",
        },
        {
          id: "art-2",
          botId: "bot-1",
          conversationId: "conversation-1",
          taskId: "task-2",
          name: "汇总.xlsx",
          mediaType: "application/vnd.ms-excel",
          bytes: 10,
          createdAt: 2,
          origin: "delivery",
          sourcePath: "/Users/someone/Desktop/汇总.xlsx",
        },
      ],
    });
  });
  const page = (await localRpc("artifacts.listSpace", { botId: "bot-1" })) as {
    items: Array<{ id: string; workspacePath?: string }>;
  };
  expect(page.items.map((item) => item.workspacePath)).toEqual([
    "projects/q3/季度报告.pdf",
    "tasks/task-2/deliveries/art-2/汇总.xlsx",
  ]);
});

it("routes the legacy workspace panel to the selected Bot's local workspace", async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockResolvedValueOnce(
    Response.json([{ path: "projects/demo/result.txt", kind: "file", size: 16 }]),
  );
  await expect(
    localRpc("computer.files", {
      botId: "bot-a",
      path: "bots/bot-a/projects/demo",
    }),
  ).resolves.toEqual([{ path: "bots/bot-a/projects/demo/result.txt", kind: "file", size: 16 }]);
  expect(new URL(String(fetchMock.mock.calls.at(-1)?.[0])).pathname).toBe(
    "/api/bots/bot-a/workspace-files",
  );

  fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
  await localRpc("computer.fileAction", {
    botId: "bot-a",
    path: "bots/bot-a/projects/demo/result.txt",
    action: "reveal",
  });
  expect(new URL(String(fetchMock.mock.calls.at(-1)?.[0])).pathname).toBe(
    "/api/bots/bot-a/workspace-files/action",
  );
  expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
    path: "projects/demo/result.txt",
    action: "reveal",
  });

  fetchMock.mockResolvedValueOnce(
    Response.json({
      path: "projects/demo/result.txt",
      content: "Synthetic result",
    }),
  );
  await expect(
    localRpc("computer.readFile", {
      botId: "bot-a",
      path: "bots/bot-a/projects/demo/result.txt",
    }),
  ).resolves.toEqual({ path: "projects/demo/result.txt", content: "Synthetic result" });
  const readUrl = new URL(String(fetchMock.mock.calls.at(-1)?.[0]));
  expect(readUrl.pathname).toBe("/api/bots/bot-a/workspace-files/content");
  expect(readUrl.searchParams.get("path")).toBe("projects/demo/result.txt");
});
afterEach(() => {
  forgetConnection();
  vi.unstubAllGlobals();
});

it("preserves native waiting/run/question identities and actual file size in the original snapshot contract", async () => {
  const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
  expect(snapshot.cursor).toBe(37);
  expect(snapshot.run?.status).toBe("waiting_input");
  expect(snapshot.messages[0]?.runId).toBe("run-1");
  expect(snapshot.messages[0]?.blocks[0]).toMatchObject({ kind: "file", size: 42 });
  expect(snapshot.messages[0]?.blocks[1]).toMatchObject({
    kind: "text",
    preview: { blockId: "widget:cv_synthetic", title: "交互图表" },
  });
  expect(snapshot.messages[1]).toMatchObject({
    id: prompt.id,
    runId: "run-1",
    blocks: [{ kind: "ask", actions: [{ id: "local", label: "本机文件" }], status: "pending" }],
  });
});

it("drops a question card once it is answered, so it cannot read as a later reply", async () => {
  const fetchMock = vi.mocked(fetch);
  const original = fetchMock.getMockImplementation()!;
  const withStatus = (status: string) =>
    fetchMock.mockImplementation(async (url, init) => {
      const response = await original(url, init);
      if (new URL(url instanceof Request ? url.url : String(url)).pathname !== "/api/snapshot")
        return response;
      const body = await response.json();
      return Response.json({ ...body, interactions: [{ ...prompt, status }] });
    });
  withStatus("pending");
  expect(
    ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" })).messages.map(
      (message) => message.id,
    ),
  ).toContain(prompt.id);
  for (const status of ["answered", "cancelled", "expired"]) {
    withStatus(status);
    expect(
      ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" })).messages.map(
        (message) => message.id,
      ),
      status,
    ).not.toContain(prompt.id);
  }
  fetchMock.mockImplementation(original);
});

it("preserves the send nonce through the local snapshot schema before a send receipt arrives", async () => {
  const fetchMock = vi.mocked(fetch);
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (new URL(url instanceof Request ? url.url : String(url)).pathname.endsWith("/messages")) {
      return Response.json({
        cursor: 38,
        messages: [
          {
            id: "input:early-send",
            role: "user",
            clientNonce: "early-send",
            conversationId: "conversation-1",
            blocks: [{ kind: "text", text: "hello" }],
            createdAt: 1,
            updatedAt: 1,
            final: true,
          },
        ],
      });
    }
    return original(url, init);
  });
  const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
  expect(snapshot.messages[0]).toMatchObject({
    id: "input:early-send",
    role: "user",
    clientNonce: "early-send",
  });
});

it.each(["private", "group"] as const)(
  "sends and reloads quoted %s messages with the original preview",
  async (kind) => {
    const target = kind === "group" ? { groupId: "conversation-1" } : { botId: "bot-1" };
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        if (path.endsWith("/private-conversation")) return Response.json({ id: "conversation-1" });
        if (path === "/api/snapshot")
          return Response.json({
            bots: [{ id: "bot-1", name: "Helper" }],
            conversations: [
              {
                id: "conversation-1",
                kind,
                botIds: ["bot-1"],
                title: "Example",
                createdAt: 1,
                updatedAt: 2,
              },
            ],
            tasks: [],
            interactions: [],
          });
        if (path === "/api/submissions" || path === "/api/group-submissions") {
          sent.push(JSON.parse(String(init?.body)));
          return Response.json(
            kind === "group"
              ? { outcomes: [{ accepted: true, task: { id: "task" }, runId: "run" }], seq: 1 }
              : { id: "task", runId: "run", seq: 1 },
          );
        }
        if (path.endsWith("/messages"))
          return Response.json({
            cursor: 2,
            messages: [
              {
                id: "original",
                conversationId: "conversation-1",
                role: "assistant",
                botId: "bot-1",
                blocks: [{ id: "text", kind: "text", text: "**Original answer**" }],
                final: true,
                createdAt: 1,
                updatedAt: 1,
              },
              {
                id: "reply",
                conversationId: "conversation-1",
                role: "user",
                replyToMessageId: "original",
                replyQuote: "Original",
                blocks: [{ id: "text", kind: "text", text: "Explain" }],
                final: true,
                createdAt: 2,
                updatedAt: 2,
              },
            ],
          });
        return Response.json({});
      }),
    );
    await localRpc("threads.send", {
      ...target,
      clientNonce: "quoted",
      text: "Explain",
      replyToMessageId: "original",
      replyQuote: "Original",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ replyToMessageId: "original", replyQuote: "Original" });
    const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", target));
    expect(snapshot.messages[1]).toMatchObject({
      replyToMessageId: "original",
      replyQuote: "Original",
      replyPreview: { role: "bot", botId: "bot-1", text: "Original answer" },
    });
  },
);

it.each(["threads.fileInfo", "threads.filePreview", "threads.fileAction"])(
  "rejects a source path in %s without requesting a path as an artifact ID",
  async (method) => {
    await expect(
      localRpc(method, {
        botId: "bot-1",
        messageId: "msg-1",
        path: "/source.xlsx",
        action: "open",
      }),
    ).rejects.toThrow("这个文件没有随这条回复交付，无法在这里打开");
    expect(calls.some((call) => call.path.startsWith("/api/files/"))).toBe(false);
  },
);

it.each(["threads.fileInfo", "threads.filePreview", "threads.fileAction"])(
  "does not borrow another reply's delivered file in %s",
  async (method) => {
    await expect(
      localRpc(method, {
        botId: "bot-1",
        messageId: "other-message",
        path: "file-1",
        action: "open",
      }),
    ).rejects.toThrow("这个文件没有随这条回复交付，无法在这里打开");
    expect(calls.some((call) => call.path.startsWith("/api/files/"))).toBe(false);
  },
);

it("requires a message identity before looking up message files", async () => {
  await expect(localRpc("threads.fileInfo", { botId: "bot-1", path: "file-1" })).rejects.toThrow(
    "缺少消息标识",
  );
  expect(calls.some((call) => call.path.startsWith("/api/files/"))).toBe(false);
});

it("reads real metadata and previews only the artifact delivered by the selected message", async () => {
  await expect(
    localRpc("threads.fileInfo", {
      botId: "bot-1",
      messageId: "msg-1",
      path: "/tasks/result.md",
    }),
  ).resolves.toEqual({ path: "/tasks/result.md", name: "result.md", size: 6 });
  await expect(
    localRpc("threads.filePreview", {
      botId: "bot-1",
      messageId: "msg-1",
      path: "file-1",
    }),
  ).resolves.toEqual({ name: "result.md", text: "交付" });
  await expect(
    localRpc("threads.fileAction", {
      botId: "bot-1",
      messageId: "msg-1",
      path: "file-1",
      action: "reveal",
    }),
  ).resolves.toEqual({ ok: true });
  expect(
    calls.filter((call) => call.path.startsWith("/api/files/")).map((call) => call.path),
  ).toEqual([
    "/api/files/file-1",
    "/api/files/file-1",
    "/api/files/file-1",
    "/api/files/file-1/action",
  ]);
});

it("answers the exact interaction with the native resolution and field identities", async () => {
  expect(
    await localRpc("threads.answer", {
      botId: "bot-1",
      messageId: prompt.id,
      runId: "run-1",
      answer: "local",
    }),
  ).toEqual({ ok: true });
  expect(calls.at(-1)).toMatchObject({
    path: "/api/tasks/task-1/interactions/question%3Aone/resolve",
    body: { resolutionId: expect.any(String), answers: { target: ["local"] } },
  });
  await expect(
    localRpc("threads.answer", { messageId: "different", runId: "run-1", answer: "local" }),
  ).rejects.toThrow();
});

it("maps native credential prompts to masked asks and submits only through the credential route", async () => {
  Object.assign(prompt, {
    secureInput: { name: "EXAMPLE_KEY", allowedHosts: ["api.example.test"] },
  });
  try {
    const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
    expect(snapshot.messages[1]?.blocks[0]).toMatchObject({ input: "secret", text: "EXAMPLE_KEY" });
    await localRpc("threads.answer", {
      botId: "bot-1",
      messageId: prompt.id,
      runId: "run-1",
      answer: "fake-sensitive-value",
      clientNonce: "secure-one",
    });
    expect(calls.at(-1)).toEqual({
      path: "/api/tasks/task-1/interactions/question%3Aone/credential",
      body: { resolutionId: "secure-one", value: "fake-sensitive-value" },
    });
    expect(calls.filter((call) => call.path.endsWith("/resolve"))).toHaveLength(0);
  } finally {
    Reflect.deleteProperty(prompt, "secureInput");
  }
});

it("maps a connection sign-in prompt to the card that starts the native login", async () => {
  Object.assign(prompt, { signIn: { name: "QQ 邮箱" } });
  try {
    const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
    expect(snapshot.messages[1]?.blocks[0]).toMatchObject({
      kind: "ask",
      signInConnection: "QQ 邮箱",
      status: "pending",
    });
  } finally {
    Reflect.deleteProperty(prompt, "signIn");
  }
});

it("maps arbitrary credential fields to the declared connection keys and supports cancellation", async () => {
  Object.assign(prompt, {
    secureInput: {
      name: "notes",
      allowedHosts: [],
      connection: {
        name: "notes",
        target: "env",
        fields: [
          { key: "EXAMPLE_ID", label: "Client ID" },
          { key: "EXAMPLE_KEY", label: "API Key" },
        ],
      },
    },
  });
  try {
    const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
    expect(snapshot.messages[1]?.blocks[0]).toMatchObject({
      input: "secret",
      secureConnection: "notes",
      loginFields: ["Client ID", "API Key"],
    });
    await localRpc("threads.answer", {
      botId: "bot-1",
      messageId: prompt.id,
      runId: "run-1",
      answer: "",
      fields: [
        { label: "Client ID", value: "fake-client", hidden: true },
        { label: "API Key", value: "fake-key", hidden: true },
      ],
    });
    expect(calls.at(-1)?.body).toEqual({
      values: { EXAMPLE_ID: "fake-client", EXAMPLE_KEY: "fake-key" },
    });
    await localRpc("threads.answer", {
      botId: "bot-1",
      messageId: prompt.id,
      runId: "run-1",
      answer: "",
      dismiss: true,
    });
    expect(calls.at(-1)?.body).toMatchObject({ cancel: true });
  } finally {
    Reflect.deleteProperty(prompt, "secureInput");
  }
});

it("reports cancellation failure instead of claiming the task stopped", async () => {
  failCancel = true;
  await expect(localRpc("threads.stop", { botId: "bot-1" })).rejects.toThrow();
});

it("returns the original stop result fields", async () => {
  expect(await localRpc("threads.stop", { botId: "bot-1" })).toEqual({
    ok: true,
    cancelledRunCount: 1,
    cancelledPendingMessageCount: 0,
  });
});

it("adapts the original base64 attachment upload and full artifact download contracts", async () => {
  const created = ArtifactSchema.parse(
    await localRpc("artifacts.create", {
      botId: "bot-1",
      name: "result.md",
      mimeType: "text/markdown",
      contentBase64: "YWJj",
      clientNonce: "upload-one",
    }),
  );
  expect(created.id).toBe("file-1");
  expect(calls.at(-1)?.path).toBe("/api/conversations/conversation-1/attachments/upload-one");
  const artifact = ArtifactWithContentSchema.parse(
    await localRpc("artifacts.get", { artifactId: "file-1" }),
  );
  expect(artifact.name).toBe("result.md");
  expect(artifact.size).toBe(6);
  expect(
    new TextDecoder().decode(
      Uint8Array.from(atob(artifact.contentBase64), (char) => char.charCodeAt(0)),
    ),
  ).toBe("交付");
});

it("uploads picked bytes as they are instead of a base64 copy", async () => {
  const file = new File(["abc"], "photo.png", { type: "image/png" });
  const artifact = await localUploadAttachment({
    botId: "bot-1",
    file,
    name: file.name,
    mimeType: "image/png",
  });

  expect(artifact).toMatchObject({ id: "file-1" });
  const upload = calls.at(-1)!;
  expect(upload.path).toMatch(/^\/api\/conversations\/conversation-1\/attachments\/[0-9a-f-]{36}$/);
  // The file itself is the request body: nothing is encoded on the way to the service.
  expect(upload.body).toBe(file);
  const init = vi.mocked(fetch).mock.calls.at(-1)?.[1];
  expect(init?.headers).toMatchObject({ "content-type": "application/octet-stream" });
});

it.each(["draft:synthetic-1", "task-session-1"])(
  "uploads an attachment into its own task session (%s)",
  async (sessionId) => {
    const nonce = "12345678-1234-4234-8234-123456789abc";
    const created: unknown[] = [];
    const uploads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === "/api/conversations" && init?.method === "POST") {
          created.push(JSON.parse(String(init.body)));
          return Response.json({ id: "task-session-1" });
        }
        if (path === "/api/snapshot")
          return Response.json({
            bots: [{ id: "bot-1" }],
            conversations: [{ id: "task-session-1", kind: "private", botIds: ["bot-1"] }],
          });
        if (path.includes("/attachments/")) {
          uploads.push(path);
          return Response.json({
            id: nonce,
            botId: "bot-1",
            conversationId: "task-session-1",
            name: "image.png",
            mediaType: "image/png",
            bytes: 3,
            createdAt: 1,
          });
        }
        throw new Error(`Unexpected request ${path}`);
      }),
    );
    for (let attempt = 0; attempt < 2; attempt++)
      await localRpc("artifacts.create", {
        botId: "bot-1",
        taskSessionId: sessionId,
        draftTitle: "Independent task",
        name: "image.png",
        mimeType: "image/png",
        contentBase64: "YWJj",
        clientNonce: nonce,
      });
    expect(uploads).toEqual(
      Array(2).fill(`/api/conversations/task-session-1/attachments/${nonce}`),
    );
    expect(created).toEqual(
      sessionId.startsWith("draft:")
        ? Array(2).fill({
            kind: "private",
            botIds: ["bot-1"],
            title: "Independent task",
            clientNonce: sessionId,
          })
        : [],
    );
  },
);

it("shows the local upload validation error rather than hiding the cause", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({
          bots: [{ id: "bot-1" }],
          conversations: [{ id: "task-session-1", kind: "private", botIds: ["bot-1"] }],
        });
      return Response.json({ error: "File exceeds 25 MB" }, { status: 400 });
    }),
  );
  await expect(
    localRpc("artifacts.create", {
      botId: "bot-1",
      taskSessionId: "task-session-1",
      name: "image.png",
      mimeType: "image/png",
      contentBase64: "YWJj",
    }),
  ).rejects.toThrow("File exceeds 25 MB");
});

it("saves a first browser connection before the initial route discards its parameters", () => {
  forgetConnection();
  window.history.replaceState(
    null,
    "",
    "/?localOrigin=http%3A%2F%2F127.0.0.1%3A1234&localToken=synthetic",
  );
  expect(localConnected()).toBe(true);
  expect(window.location.search).toBe("");
  expect(JSON.parse(window.sessionStorage.getItem("livingbot.local-connection")!)).toEqual({
    origin: "http://127.0.0.1:1234",
    token: "synthetic",
  });
});

it("delivers stream frames immediately and exposes EOF for the existing reconnect loop", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'id: 38\r\ndata: {"cursor":38,"type":"tasks.changed","data":{}}\r\n\r\n',
                ),
              );
              controller.close();
            },
          }),
        ),
    ),
  );
  const events = openLocalThreadEvents(new AbortController().signal, 37);
  expect((await events.next()).value).toMatchObject({ cursor: 38, type: "tasks.changed" });
  await expect(events.next()).rejects.toThrow("事件连接已断开");
});

it("treats SSE comments as liveness without inventing a durable cursor", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"));
              controller.close();
            },
          }),
        ),
    ),
  );
  const events = openLocalThreadEvents(new AbortController().signal, 37);
  expect((await events.next()).value).toEqual({ cursor: 0, type: "heartbeat", data: {} });
  await events.return(undefined);
});

it("feeds every journal subscription from one shared event stream", async () => {
  let opened = 0;
  let push: ((text: string) => void) | undefined;
  let close: (() => void) | undefined;
  const encoder = new TextEncoder();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      opened++;
      return new Response(
        new ReadableStream({
          start(controller) {
            push = (text) => controller.enqueue(encoder.encode(text));
            close = () => controller.close();
          },
        }),
      );
    }),
  );
  const a = openLocalThreadEvents(new AbortController().signal, 10);
  const b = openLocalThreadEvents(new AbortController().signal, 11);
  const aFirst = a.next();
  const bFirst = b.next();
  for (let i = 0; i < 100 && !push; i++) await Promise.resolve();
  expect(opened).toBe(1);
  push!('data: {"cursor":11,"type":"tasks.changed","data":{}}\n\n');
  expect((await aFirst).value).toMatchObject({ cursor: 11, type: "tasks.changed" });
  const aSecond = a.next();
  push!('data: {"cursor":12,"type":"messages.changed","data":{}}\n\n');
  expect((await aSecond).value).toMatchObject({ cursor: 12, type: "messages.changed" });
  // The second subscriber asked to start after cursor 11, so it only sees 12.
  expect((await bFirst).value).toMatchObject({ cursor: 12, type: "messages.changed" });
  // The list already consumed the only update after the detail snapshot.
  const late = openLocalThreadEvents(new AbortController().signal, 10);
  const catchUp = late.next();
  push!(": heartbeat\n\n");
  expect((await catchUp).value).toMatchObject({ cursor: 12, type: "journal.reset" });
  await late.return(undefined);
  await a.next();
  await b.next();
  const aEnd = a.next();
  const bEnd = b.next();
  close!();
  await expect(aEnd).rejects.toThrow("事件连接已断开");
  await expect(bEnd).rejects.toThrow("事件连接已断开");
  expect(opened).toBe(1);
});

it("keeps original group contracts, member edits, native send identity and each running Bot's identity", async () => {
  const bots = ["bot-1", "bot-2", "bot-3"].map((id) => ({
    id,
    name: id,
    agentId: id,
    createdAt: 1,
  }));
  let group = {
    id: "group-1",
    kind: "group",
    title: "项目群",
    botIds: ["bot-1", "bot-2"],
    createdAt: 1,
  };
  const seen: { path: string; method?: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      seen.push({ path, method: init?.method, body });
      if (path === "/api/conversations" && init?.method === "POST")
        group = { ...group, title: body.title, botIds: body.botIds };
      if (path === "/api/conversations/group-1" && init?.method === "PATCH")
        group = { ...group, ...body };
      const value =
        path === "/api/snapshot"
          ? {
              bots,
              conversations: [group],
              interactions: [],
              tasks: [
                { id: "task-1", botId: "bot-1", conversationId: group.id, status: "running" },
                { id: "task-2", botId: "bot-2", conversationId: group.id, status: "running" },
              ],
            }
          : path === "/api/conversations/group-1/messages"
            ? {
                cursor: 10,
                messages: [
                  {
                    id: "earlier",
                    conversationId: group.id,
                    role: "user",
                    blocks: [],
                    createdAt: 1,
                  },
                  {
                    id: "group-input:stable-group-send",
                    conversationId: group.id,
                    role: "user",
                    blocks: [],
                    createdAt: 2,
                  },
                ],
              }
            : path === "/api/group-submissions"
              ? {
                  outcomes: [
                    { botId: "bot-1", accepted: true, task: { id: "task-1" }, runId: "run-task-1" },
                  ],
                  seq: 1,
                }
              : path.startsWith("/api/tasks/")
                ? { run: { id: `run-${path.split("/").at(-1)}`, state: "running", createdAt: 1 } }
                : group;
      return new Response(JSON.stringify(value));
    }),
  );
  const created = GroupSchema.parse(
    await localRpc("groups.create", { name: "项目群", botIds: ["bot-1", "bot-2"] }),
  );
  expect(created.members.map((member) => member.botId)).toEqual(["bot-1", "bot-2"]);
  expect(created.threadId).toBe(group.id);
  const updated = GroupSchema.parse(
    await localRpc("groups.update", {
      groupId: group.id,
      name: "改名",
      botIds: ["bot-1", "bot-3"],
      expectedBotIds: ["bot-1", "bot-2"],
      pinned: true,
    }),
  );
  expect(updated.name).toBe("改名");
  expect(updated.pinned).toBe(true);
  expect(updated.members.map((member) => member.botId)).toEqual(["bot-1", "bot-3"]);
  const beforeSend = seen.length;
  const result = await localRpc("threads.send", {
    groupId: group.id,
    text: "执行任务",
    clientNonce: "stable-group-send",
  });
  expect(result).toMatchObject({
    taskId: "task-1",
    runId: "run-task-1",
    seq: 1,
    messageId: "group-input:stable-group-send",
  });
  // The receipt answers the send; no task detail or transcript read follows it.
  expect(seen.slice(beforeSend).map((call) => call.path)).toEqual([
    "/api/snapshot",
    "/api/group-submissions",
  ]);
  expect(seen.find((call) => call.path === "/api/group-submissions")?.body).toMatchObject({
    conversationId: group.id,
    botIds: [], // The backend resolves mentions, not the entire membership.
    submissionId: "stable-group-send",
  });
  expect(seen.some((call) => call.path.endsWith("/private-conversation"))).toBe(false);
  const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { groupId: group.id }));
  expect(snapshot.activeRuns?.map((run) => run.botId)).toEqual(["bot-1", "bot-2"]);
});

function queuedFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "queued-1",
    conversationId: "conversation-1",
    botId: "bot-1",
    botIds: ["bot-1"],
    text: "follow up",
    position: 0,
    createdAt: 10,
    updatedAt: 10,
    ...overrides,
  };
}

it("carries the waiting messages and paused flag into the local thread snapshot", async () => {
  const item = queuedFixture({
    draftText: "follow @Bob up",
    draftBindings: [{ start: 7, end: 11 }],
  });
  const fetchMock = vi.fn(async (input: string) => {
    const url = new URL(input);
    const path = url.pathname;
    if (path === "/api/bots/bot-1/private-conversation")
      return Response.json({ id: "conversation-1" });
    if (path === "/api/snapshot") {
      return Response.json(
        url.searchParams.get("conversationId") === "conversation-1"
          ? { bots: [], conversations: [], tasks: [], queue: { items: [item], paused: true } }
          : { bots: [], conversations: [], tasks: [] },
      );
    }
    if (path === "/api/conversations/conversation-1/messages")
      return Response.json({ cursor: 5, messages: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  const snapshot = ThreadSnapshotSchema.parse(await localRpc("threads.get", { botId: "bot-1" }));
  expect(snapshot.queue).toEqual({ items: [item], paused: true });
  expect(
    fetchMock.mock.calls.some(
      ([input]) => new URL(String(input)).searchParams.get("conversationId") === "conversation-1",
    ),
  ).toBe(true);
});

it("maps a queued private send receipt and forwards the composer draft fields", async () => {
  const item = queuedFixture({
    draftText: "hello @Bob",
    draftBindings: [{ start: 6, end: 10 }],
  });
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({ bots: [], conversations: [], tasks: [] });
      if (path === "/api/bots/bot-1/private-conversation")
        return Response.json({ id: "conversation-1" });
      if (path === "/api/submissions" && init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ queued: true, queueItem: item });
      }
      return Response.json({});
    }),
  );
  const sent = await localRpc("threads.send", {
    botId: "bot-1",
    text: "hello @Bob",
    clientNonce: "nonce-1",
    draftText: "hello @Bob",
    draftBindings: [{ start: 6, end: 10 }],
    mentions: ["bot-2"],
    imageHandling: "file",
  });
  expect(sent).toEqual({
    taskId: "queued-1",
    runId: "queued-1",
    seq: -1,
    queued: true,
    queueId: "queued-1",
    queueItem: item,
  });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    submissionId: "nonce-1",
    conversationId: "conversation-1",
    botId: "bot-1",
    message: "hello @Bob",
    draftText: "hello @Bob",
    draftBindings: [{ start: 6, end: 10 }],
    mentions: ["bot-2"],
    imageHandling: "file",
  });
});

it("wraps a queued receipt for routine sends and keeps follow-up answers unchanged", async () => {
  const item = queuedFixture();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({ bots: [], conversations: [], tasks: [] });
      if (path === "/api/bots/bot-1/private-conversation")
        return Response.json({ id: "conversation-1" });
      if (path === "/api/submissions") return Response.json({ queued: true, queueItem: item });
      return Response.json({});
    }),
  );
  await expect(
    localRpc("threads.sendWithRoutines", { botId: "bot-1", text: "later", clientNonce: "n-2" }),
  ).resolves.toEqual({
    routineRunIds: [],
    send: {
      taskId: "queued-1",
      runId: "queued-1",
      seq: -1,
      queued: true,
      queueId: "queued-1",
      queueItem: item,
    },
  });
  await expect(
    localRpc("threads.followUp", { botId: "bot-1", text: "now", clientNonce: "n-3" }),
  ).resolves.toEqual({ ok: true });
});

it("maps a queued group send receipt and forwards the composer draft fields", async () => {
  const item = queuedFixture({
    id: "queued-group",
    conversationId: "group-1",
    botIds: ["bot-1", "bot-2"],
    draftText: "群消息 @Moss",
    draftBindings: [{ start: 4, end: 9 }],
  });
  const bodies: Record<string, unknown>[] = [];
  const group = {
    id: "group-1",
    kind: "group",
    title: "项目群",
    botIds: ["bot-1", "bot-2"],
    createdAt: 1,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({ bots: [], conversations: [group], tasks: [] });
      if (path === "/api/group-submissions") {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ queued: true, queueItem: item });
      }
      return Response.json({});
    }),
  );
  const sent = await localRpc("threads.send", {
    groupId: "group-1",
    text: "群消息 @Moss",
    clientNonce: "group-nonce",
    draftText: "群消息 @Moss",
    draftBindings: [{ start: 4, end: 9 }],
  });
  expect(sent).toEqual({
    taskId: "queued-group",
    runId: "queued-group",
    seq: -1,
    queued: true,
    queueId: "queued-group",
    queueItem: item,
  });
  expect(bodies[0]).toMatchObject({
    submissionId: "group-nonce",
    conversationId: "group-1",
    botIds: [],
    message: "群消息 @Moss",
    draftText: "群消息 @Moss",
    draftBindings: [{ start: 4, end: 9 }],
  });
});

it("routes waiting-message actions to the conversation queue endpoints", async () => {
  const item = queuedFixture();
  const seen: { path: string; method?: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/snapshot")
        return Response.json({ bots: [], conversations: [], tasks: [] });
      if (path === "/api/bots/bot-1/private-conversation")
        return Response.json({ id: "conversation-1" });
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      if (path.startsWith("/api/queues/")) seen.push({ path, method: init?.method, body });
      if (path.endsWith("/withdraw")) return Response.json({ item });
      if (path.endsWith("/reorder")) return Response.json({ items: [item] });
      return Response.json({ ok: true });
    }),
  );
  await expect(localRpc("threads.queueSend", { botId: "bot-1", id: "queued-1" })).resolves.toEqual({
    ok: true,
  });
  await expect(
    localRpc("threads.queueWithdraw", { botId: "bot-1", id: "queued-1" }),
  ).resolves.toEqual({ item });
  await expect(
    localRpc("threads.queueRemove", { botId: "bot-1", id: "queued-1" }),
  ).resolves.toEqual({ ok: true });
  await expect(
    localRpc("threads.queueReorder", { botId: "bot-1", ids: ["queued-2", "queued-1"] }),
  ).resolves.toEqual({ items: [item] });
  expect(seen).toEqual([
    { path: "/api/queues/conversation-1/messages/queued-1/send", method: "POST", body: {} },
    { path: "/api/queues/conversation-1/messages/queued-1/withdraw", method: "POST", body: {} },
    { path: "/api/queues/conversation-1/messages/queued-1", method: "DELETE", body: undefined },
    {
      path: "/api/queues/conversation-1/reorder",
      method: "POST",
      body: { ids: ["queued-2", "queued-1"] },
    },
  ]);
});

it("turns a matching journal message record into an in-place live update event", () => {
  const event = localLiveMessageEvent(
    {
      cursor: 91,
      type: "messages.changed",
      data: {
        id: "engine:run-1",
        conversationId: "conversation-1",
        botId: "bot-1",
        role: "assistant",
        runId: "run-1",
        createdAt: 1760000000000,
        blocks: [{ id: "text:1", kind: "text", text: "正在输出" }],
      },
    },
    { threadId: "conversation-1", botId: "bot-1" },
  );
  expect(event).toMatchObject({
    type: "thread.message.updated",
    threadId: "conversation-1",
    botId: "bot-1",
    runId: "run-1",
    seq: 91,
    payload: {
      messageId: "engine:run-1",
      role: "bot",
      localTranscript: true,
      localLiveMessage: true,
      blocks: [{ kind: "text", text: "正在输出" }],
    },
  });
});

it("carries a user message's context sources, bot mentions and mention refs on its live update event", () => {
  const sources = [{ id: "src_1", title: "融弘华创财务数据库", kind: "local_dir" }];
  const refs = [{ kind: "routine", id: "r1", name: "月度非经常性损益统计" }];
  const event = localLiveMessageEvent(
    {
      cursor: 92,
      type: "messages.changed",
      data: {
        id: "input:nonce-1",
        conversationId: "conversation-1",
        role: "user",
        clientNonce: "nonce-1",
        createdAt: 1760000000000,
        blocks: [{ id: "text", kind: "text", text: "看一下这个" }],
        contextSources: sources,
        botMentions: [{ id: "bot-2", name: "林知" }],
        mentionRefs: refs,
      },
    },
    { threadId: "conversation-1", botId: "bot-1" },
  );
  expect(event?.payload.contextSources).toEqual(sources);
  expect(event?.payload.botMentions).toEqual([{ id: "bot-2", name: "林知" }]);
  expect(event?.payload.mentionRefs).toEqual(refs);
});

it("leaves journal records that are not a complete live message to the snapshot refresh", () => {
  const target = { threadId: "conversation-1", botId: "bot-1" };
  expect(
    localLiveMessageEvent(
      {
        cursor: 5,
        type: "messages.changed",
        data: { id: "m", conversationId: "other", role: "assistant", blocks: [] },
      },
      target,
    ),
  ).toBeNull();
  expect(
    localLiveMessageEvent(
      {
        cursor: 6,
        type: "messages.changed",
        data: {
          id: "m",
          conversationId: "conversation-1",
          role: "assistant",
          blocks: [],
          removedAt: 123,
        },
      },
      target,
    ),
  ).toBeNull();
  expect(
    localLiveMessageEvent(
      { cursor: 7, type: "runs.changed", data: { id: "run-1", state: "running" } },
      target,
    ),
  ).toBeNull();
});

it("leaves quiet routine activity and empty finalized replies to the snapshot read", () => {
  const target = { threadId: "conversation-1", botId: "bot-1" };
  const message = {
    id: "engine:run-1",
    conversationId: "conversation-1",
    botId: "bot-1",
    role: "assistant",
    runId: "run-1",
    createdAt: 1760000000000,
  };
  const tool = { id: "tool:1", kind: "tool", name: "exec", title: "运行", phase: "result" };
  const record = (data: Record<string, unknown>) => ({
    cursor: 93,
    type: "messages.changed",
    data,
  });
  // A routine's in-progress tool frame is hidden by the transcript read, so it never flashes live.
  const routineRunning = record({ ...message, routine: true, final: false, blocks: [tool] });
  expect(localQuietMessageRecord(routineRunning, target)).toBe(true);
  expect(localLiveMessageEvent(routineRunning, target)).toBeNull();
  // Once the routine actually says something it streams live like any reply.
  const routineSpeaking = record({
    ...message,
    routine: true,
    final: false,
    blocks: [tool, { id: "text:1", kind: "text", text: "体检完成" }],
  });
  expect(localQuietMessageRecord(routineSpeaking, target)).toBe(false);
  expect(localLiveMessageEvent(routineSpeaking, target)).not.toBeNull();
  // An ordinary turn still shows its running tool steps.
  const turnRunning = record({ ...message, final: false, blocks: [tool] });
  expect(localQuietMessageRecord(turnRunning, target)).toBe(false);
  expect(localLiveMessageEvent(turnRunning, target)).not.toBeNull();
  // A finalized reply with nothing to show stays hidden rather than lingering until the next read.
  const finalizedEmpty = record({ ...message, final: true, blocks: [tool] });
  expect(localQuietMessageRecord(finalizedEmpty, target)).toBe(true);
  expect(localLiveMessageEvent(finalizedEmpty, target)).toBeNull();
  // A silent NO_REPLY routine is quiet even after narration; a file still counts as a reply.
  const silent = record({
    ...message,
    routine: true,
    final: true,
    silent: true,
    blocks: [{ id: "text:1", kind: "text", text: "Checking the schedule" }],
  });
  expect(localQuietMessageRecord(silent, target)).toBe(true);
  expect(localLiveMessageEvent(silent, target)).toBeNull();
  const file = record({
    ...message,
    routine: true,
    final: true,
    silent: true,
    blocks: [
      { id: "text:1", kind: "text", text: "NO_REPLY" },
      {
        id: "file:1",
        kind: "file",
        artifactId: "a",
        name: "report.xlsx",
        mediaType: "application/octet-stream",
      },
    ],
  });
  expect(localQuietMessageRecord(file, target)).toBe(false);
  expect(localLiveMessageEvent(file, target)).not.toBeNull();
});

it("shows a task through its newest run so an interrupted attempt never reads as waiting", async () => {
  const bots = [{ id: "bot-1", name: "Writer", agentId: "writer", spaceId: "local", createdAt: 1 }];
  const tasks = [
    {
      id: "task-done",
      botId: "bot-1",
      conversationId: "conv-done",
      reportConversationId: "conv-done",
      title: "已完成的任务",
      status: "completed",
      createdAt: 10,
      updatedAt: 40,
    },
    {
      id: "task-paused",
      botId: "bot-1",
      conversationId: "conv-paused",
      reportConversationId: "conv-paused",
      title: "中断待继续的任务",
      status: "interrupted",
      createdAt: 11,
      updatedAt: 41,
    },
  ];
  const runs = [
    {
      id: "run-old",
      taskId: "task-done",
      sessionKey: "s",
      generation: 1,
      state: "interrupted",
      lastSequence: 1,
      createdAt: 10,
    },
    {
      id: "run-new",
      taskId: "task-done",
      sessionKey: "s",
      generation: 2,
      state: "completed",
      lastSequence: 2,
      createdAt: 30,
      endedAt: 40,
    },
    {
      id: "run-paused",
      taskId: "task-paused",
      sessionKey: "s",
      generation: 1,
      state: "interrupted",
      lastSequence: 1,
      createdAt: 11,
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (new URL(input).pathname === "/api/runs") {
        return Response.json({ bots, conversations: [], tasks, runs, cursor: 3 });
      }
      return Response.json({});
    }),
  );
  const active = (await localRpc("runs.list", { filter: "active" })) as {
    runs: { runId: string; status: string }[];
  };
  expect(active.runs.map((row) => [row.runId, row.status])).toEqual([
    ["run-paused", "waiting_input"],
  ]);
  const recent = (await localRpc("runs.list", { filter: "recent" })) as {
    runs: { runId: string; status: string }[];
  };
  expect(recent.runs.map((row) => [row.runId, row.status])).toEqual([["run-new", "completed"]]);
});

it("keeps every space's runs on the task board, including the super admin's background work", async () => {
  const bots = [
    { id: "bot-work", name: "Work Bot", agentId: "work", spaceId: "work", createdAt: 1 },
    {
      id: "bot-admin",
      name: "超级管理员",
      agentId: "system-super-admin",
      spaceId: "local",
      createdAt: 1,
    },
  ];
  const tasks = [
    {
      id: "task-work",
      botId: "bot-work",
      conversationId: "conv-work",
      reportConversationId: "conv-work",
      title: "工作空间任务",
      status: "running",
      createdAt: 20,
      updatedAt: 20,
    },
    {
      id: "task-admin",
      botId: "bot-admin",
      conversationId: "conv-admin",
      reportConversationId: "conv-admin",
      title: "空闲复盘",
      status: "running",
      createdAt: 30,
      updatedAt: 30,
    },
  ];
  const runs = [
    {
      id: "run-work",
      taskId: "task-work",
      sessionKey: "s1",
      generation: 1,
      state: "running",
      lastSequence: 1,
      createdAt: 20,
    },
    {
      id: "run-admin",
      taskId: "task-admin",
      sessionKey: "s2",
      generation: 1,
      state: "running",
      lastSequence: 1,
      createdAt: 30,
    },
  ];
  const conversations = [
    { id: "conv-work", kind: "private", botIds: ["bot-work"], createdAt: 20, updatedAt: 20 },
    { id: "conv-admin", kind: "private", botIds: ["bot-admin"], createdAt: 30, updatedAt: 30 },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (new URL(input).pathname === "/api/runs") {
        return Response.json({
          bots,
          conversations,
          tasks,
          runs,
          activity: { "run-admin": { origin: "manual", startedAt: 30 } },
          cursor: 2,
        });
      }
      return Response.json({});
    }),
  );
  // Viewing the "work" space: the local-space system bot's running work must still appear.
  const { runs: visible } = (await localRpc("runs.list", { filter: "active" }, "work")) as {
    runs: { runId: string; botName: string; origin?: string }[];
  };
  expect(visible.map((row) => row.runId).sort()).toEqual(["run-admin", "run-work"]);
  expect(visible.find((row) => row.runId === "run-admin")?.botName).toBe("超级管理员");
  expect(visible.find((row) => row.runId === "run-admin")?.origin).toBe("manual");
  expect(visible.find((row) => row.runId === "run-work")?.origin).toBe("manual");
});

it("keeps a bot idle once a stop request has been stuck without reaching its run", () => {
  const botId = "bot-one";
  const now = 1_000_000;
  expect(botStatus([{ botId, status: "running" }], botId, now)).toBe("running");
  expect(botStatus([{ botId, status: "waiting" }], botId, now)).toBe("waiting_input");
  expect(botStatus([{ botId, status: "queued" }], botId, now)).toBe("queued");
  expect(botStatus([{ botId: "other", status: "running" }], botId, now)).toBe("idle");
  expect(
    botStatus([{ botId, status: "stopping", stopRequestedAt: now - 10_000 }], botId, now),
  ).toBe("running");
  expect(
    botStatus([{ botId, status: "stopping", stopRequestedAt: now - 61_000 }], botId, now),
  ).toBe("idle");
  expect(
    botStatus(
      [
        { botId, status: "stopping", stopRequestedAt: now - 61_000 },
        { botId, status: "queued" },
      ],
      botId,
      now,
    ),
  ).toBe("queued");
});

it("bootstraps local data and reuses the mapped thread while the kernel is starting", async () => {
  const bot = { id: "bot-1", name: "Example Bot", agentId: "bot-1", createdAt: 1 };
  const conversation = {
    id: "conversation-1",
    kind: "private",
    botIds: ["bot-1"],
    spaceId: "local",
    createdAt: 1,
    updatedAt: 1,
  };
  const snapshot = {
    bots: [bot],
    conversations: [{ ...conversation, id: "task-thread" }, { ...conversation, main: true }],
    tasks: [],
    interactions: [],
    kernel: { phase: "starting" },
  };
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      paths.push(path);
      if (path === "/api/snapshot") {
        const params = new URL(input).searchParams;
        expect(params.get("shell") === "1" || params.get("conversationId") === conversation.id).toBe(true);
        return Response.json(snapshot);
      }
      if (path === "/api/spaces")
        return Response.json({
          spaces: [
            {
              id: "local",
              name: "本地",
              createdAt: 1,
              isDefault: true,
              canRename: false,
              canDelete: false,
              hasContent: true,
              botCount: 1,
              bots: [bot],
              groups: [],
              botSections: [],
            },
          ],
        });
      if (path === "/api/routines") return Response.json({ routines: [] });
      if (path === "/api/preferences") return Response.json({});
      if (path === "/api/bot-sections") return Response.json({ sections: [] });
      if (path.endsWith("/messages")) return Response.json({ cursor: 0, messages: [] });
      if (path === "/api/model-settings")
        return Response.json({
          id: "local",
          configured: true,
          model: "synthetic-model",
          baseUrl: "http://127.0.0.1:9/v1",
          api: "openai-completions",
          hasKey: true,
        });
      return Response.json({});
    }),
  );
  const boot = (await localRpc("bootstrap", { botId: "bot-1" })) as {
    me: { needsModel: boolean; defaultProvider: string | null; defaultModel: string | null };
    thread: { threadId: string };
  };
  expect(boot.me).toMatchObject({
    needsModel: false,
    defaultProvider: null,
    defaultModel: null,
  });
  expect(boot.thread.threadId).toBe("conversation-1");
  expect(paths).toContain("/api/routines");
  expect(paths).toContain("/api/preferences");
  expect(paths).not.toContain("/api/model-settings");
  expect(paths).not.toContain("/api/bots/bot-1/private-conversation");

  await expect(localRpc("modelDefaults")).resolves.toEqual({
    needsModel: false,
    defaultProvider: "openai-compatible",
    defaultModel: "synthetic-model",
  });
  expect(paths.filter((path) => path === "/api/snapshot")).toHaveLength(2);
});

it("shares one in-flight task page across scoped tabs but not a later journal refresh", async () => {
  const fetchPage = vi.fn(async () => Response.json({ runs: [], tasks: [], bots: [], conversations: [] }));
  vi.stubGlobal("fetch", fetchPage);
  await Promise.all(["active", "recent"].map((filter) => localRpc("runs.list", { filter }, "local")));
  expect(fetchPage).toHaveBeenCalledTimes(1);
  await localRpc("runs.list", { filter: "recent" }, "local");
  expect(fetchPage).toHaveBeenCalledTimes(2);
});
