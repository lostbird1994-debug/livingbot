import { beforeEach, expect, it, vi } from "vitest";
import { attachReplyImages } from "./reply-attachments.js";
import type { RunContext } from "./run-context.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

vi.mock("./thread-artifacts.js", () => ({ attachWorkspaceFileToThread: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

const reader = (files: Record<string, string>) =>
  vi.fn(async (_botId: string, path: string) => {
    const content = files[path];
    if (content === undefined) throw new Error("Native workspace file escaped its root");
    return new TextEncoder().encode(content);
  });

function runContext(nativeWorkspaceFile: ReturnType<typeof reader>) {
  return {
    deps: { artifacts: {}, prisma: {}, maxUploadSizeBytes: 100, nativeWorkspaceFile },
    bot: { id: "bot" },
    thread: { id: "thread", groupId: null },
    run: { id: "run", spaceId: "space", userId: "owner" },
    context: { spaceId: "space", userId: "owner" },
  } as unknown as RunContext;
}

function attachedBlock(artifactId: string, name: string) {
  return {
    artifactId,
    block: { kind: "image" as const, artifactId, mimeType: "image/png", name },
  };
}

it("shows a workspace screenshot as the picture instead of the path to it", async () => {
  const nativeWorkspaceFile = reader({ "临时/登录页.png": "png" });
  vi.mocked(attachWorkspaceFileToThread).mockResolvedValue(
    attachedBlock("artifact-1", "登录页.png") as never,
  );
  const blocks = await attachReplyImages(runContext(nativeWorkspaceFile), [
    { kind: "text", text: "登录页现在长这样：\n\n临时/登录页.png" },
  ]);
  expect(nativeWorkspaceFile).toHaveBeenCalledWith(
    "bot",
    "临时/登录页.png",
    100,
    expect.anything(),
  );
  expect(attachWorkspaceFileToThread).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ filePath: "临时/登录页.png", botId: "bot", runId: "run" }),
  );
  expect(blocks).toEqual([
    { kind: "text", text: "登录页现在长这样：" },
    { kind: "image", artifactId: "artifact-1", mimeType: "image/png", name: "登录页.png" },
  ]);
});

it("keeps the text when the workspace cannot read the path", async () => {
  const nativeWorkspaceFile = reader({});
  const blocks = await attachReplyImages(runContext(nativeWorkspaceFile), [
    { kind: "text", text: "截图在 /tmp/qq_pw3.png" },
  ]);
  expect(attachWorkspaceFileToThread).not.toHaveBeenCalled();
  expect(blocks).toEqual([{ kind: "text", text: "截图在 /tmp/qq_pw3.png" }]);
});

it("attaches and shows a screenshot named twice only once", async () => {
  const nativeWorkspaceFile = reader({ "tasks/检查/a.png": "png" });
  vi.mocked(attachWorkspaceFileToThread).mockResolvedValue(
    attachedBlock("artifact-1", "a.png") as never,
  );
  const blocks = await attachReplyImages(runContext(nativeWorkspaceFile), [
    { kind: "text", text: "MEDIA:tasks/检查/a.png" },
    { kind: "text", text: "再看一次 tasks/检查/a.png" },
  ]);
  expect(attachWorkspaceFileToThread).toHaveBeenCalledTimes(1);
  expect(blocks).toEqual([
    { kind: "image", artifactId: "artifact-1", mimeType: "image/png", name: "a.png" },
    { kind: "text", text: "再看一次" },
  ]);
});

it("leaves non-image and non-text blocks alone", async () => {
  const nativeWorkspaceFile = reader({ "tasks/a.png": "png" });
  const tool = { kind: "tool", name: "exec", status: "ok" } as never;
  const blocks = await attachReplyImages(runContext(nativeWorkspaceFile), [
    tool,
    { kind: "file", artifactId: "f1", mimeType: "application/pdf", name: "a.pdf", size: 3 },
  ]);
  expect(nativeWorkspaceFile).not.toHaveBeenCalled();
  expect(blocks).toHaveLength(2);
});
