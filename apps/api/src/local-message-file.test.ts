import { open, realpath, stat } from "node:fs/promises";
import type { PrismaClient } from "@livingbot/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  openLocalMessageFile,
  previewLocalMessageFile,
  readLocalMessageFile,
  resolveLocalMessageFile,
} from "./local-message-file.js";

vi.mock("node:fs/promises", () => ({
  realpath: vi.fn(async (path) => path),
  stat: vi.fn(async () => ({ isFile: () => true })),
  open: vi.fn(),
}));
const path = "/Users/test/财务 报告.docx";
function fixture() {
  const open = vi.fn(async () => {});
  const findFirst = vi.fn(async () => ({ blocks: [{ kind: "text", text: `MEDIA:${path}` }] }));
  return {
    open,
    findFirst,
    deps: {
      open,
      prisma: { message: { findFirst } } as unknown as PrismaClient,
      localHost: true,
      platform: "darwin",
    },
  };
}
describe("local message file actions", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each(["open", "reveal"] as const)(
    "%s uses an owned message's referenced document",
    async (action) => {
      const { deps, open, findFirst } = fixture();
      await expect(
        openLocalMessageFile(deps, "thread-1", { messageId: "message-1", path, action }),
      ).resolves.toEqual({ ok: true });
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "message-1", threadId: "thread-1", role: "bot" } }),
      );
      expect(open).toHaveBeenCalledWith(path, action);
    },
  );
  it("rejects an unreferenced path without opening anything", async () => {
    const { deps, open } = fixture();
    await expect(
      openLocalMessageFile(deps, "thread-1", {
        messageId: "message-1",
        path: "/Users/test/other.pdf",
        action: "open",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(open).not.toHaveBeenCalled();
  });
  it("rejects missing files and symlinks to executable targets", async () => {
    const { deps, open } = fixture();
    vi.mocked(realpath).mockRejectedValueOnce(new Error("missing"));
    await expect(
      openLocalMessageFile(deps, "thread-1", { messageId: "message-1", path, action: "open" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    vi.mocked(realpath).mockResolvedValueOnce("/Users/test/run.command");
    await expect(
      openLocalMessageFile(deps, "thread-1", { messageId: "message-1", path, action: "open" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(open).not.toHaveBeenCalled();
  });
  it("does not open files on a remote server", async () => {
    const { deps, open, findFirst } = fixture();
    await expect(
      openLocalMessageFile({ ...deps, localHost: false }, "thread-1", {
        messageId: "message-1",
        path,
        action: "open",
      }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(open).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
  });
});

it.each(["open", "reveal"] as const)(
  "%s resolves a truncated Bot path through the authorized workspace",
  async (action) => {
    const f = fixture();
    const abbreviated = "/bots/bot-2/feishu/report.md";
    f.findFirst.mockResolvedValue({
      blocks: [{ kind: "text", text: `文件在：\`...${abbreviated}\`` }],
    });
    vi.mocked(realpath).mockRejectedValueOnce(Error("missing prefix"));
    const resolveDocument = vi.fn(async () => "/Users/test/owned-bot/feishu/report.md");
    await openLocalMessageFile({ ...f.deps, resolveDocument }, "thread-1", {
      messageId: "message-1",
      path: abbreviated,
      action,
    });
    expect(resolveDocument).toHaveBeenCalledWith(abbreviated);
    expect(f.open).toHaveBeenCalledWith("/Users/test/owned-bot/feishu/report.md", action);
  },
);

it("does not recover a path absent from the message", async () => {
  const f = fixture();
  const resolveDocument = vi.fn();
  await expect(
    openLocalMessageFile({ ...f.deps, resolveDocument }, "thread-1", {
      messageId: "message-1",
      path: "/bots/other/secret.md",
      action: "open",
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(resolveDocument).not.toHaveBeenCalled();
  expect(f.open).not.toHaveBeenCalled();
});

it("returns verified metadata without invoking the Mac launcher", async () => {
  const f = fixture();
  const info = await resolveLocalMessageFile(f.deps, "thread-1", {
    messageId: "message-1",
    path,
    action: "open",
  });
  expect(info).toMatchObject({ path, name: "财务 报告.docx" });
  expect(f.open).not.toHaveBeenCalled();
});

describe("message file bytes", () => {
  function bytesFixture(bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04])) {
    const f = fixture();
    let offset = 0;
    const handle = {
      stat: vi.fn(async () => ({ isFile: () => true, size: bytes.length })),
      read: vi.fn(async (buffer: Buffer, start: number, length: number) => {
        const count = Math.min(length, bytes.length - offset);
        bytes.copy(buffer, start, offset, offset + count);
        offset += count;
        return { bytesRead: count, buffer };
      }),
      close: vi.fn(async () => {}),
    };
    vi.mocked(open).mockResolvedValue(handle as never);
    return { ...f, handle, input: { messageId: "message-1", path } };
  }

  it("returns the bytes as base64 for the panel's own viewer", async () => {
    const f = bytesFixture();
    await expect(readLocalMessageFile(f.deps, "thread-1", f.input)).resolves.toEqual({
      name: "财务 报告.docx",
      contentBase64: Buffer.from([0x50, 0x4b, 0x03, 0x04]).toString("base64"),
    });
    expect(f.open).not.toHaveBeenCalled();
    expect(f.handle.close).toHaveBeenCalledOnce();
  });

  it("refuses a file past the size it may read and still closes the handle", async () => {
    const f = bytesFixture(Buffer.from([1, 2, 3, 4]));
    await expect(
      readLocalMessageFile(f.deps, "thread-1", f.input, 2),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.handle.close).toHaveBeenCalledOnce();
  });

  it("reads nothing the message never referenced", async () => {
    const f = bytesFixture();
    vi.mocked(open).mockClear();
    await expect(
      readLocalMessageFile(f.deps, "thread-1", { ...f.input, path: "/Users/test/secret.docx" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(open).not.toHaveBeenCalled();
  });
});

describe("Markdown message previews", () => {
  const markdownPath = "/Users/test/report.md";
  function markdownFixture(bytes = Buffer.from("# Report\n\n内容")) {
    const f = fixture();
    f.findFirst.mockResolvedValue({ blocks: [{ kind: "text", text: `MEDIA:${markdownPath}` }] });
    let offset = 0;
    const handle = {
      stat: vi.fn(async () => ({ isFile: () => true, size: bytes.length })),
      read: vi.fn(async (buffer: Buffer, start: number, length: number) => {
        const count = Math.min(length, bytes.length - offset);
        bytes.copy(buffer, start, offset, offset + count);
        offset += count;
        return { bytesRead: count, buffer };
      }),
      close: vi.fn(async () => {}),
    };
    vi.mocked(open).mockResolvedValue(handle as never);
    return { ...f, handle, input: { messageId: "message-1", path: markdownPath } };
  }

  it("reads UTF-8 without launching another app and closes the file", async () => {
    const f = markdownFixture();
    await expect(previewLocalMessageFile(f.deps, "thread-1", f.input)).resolves.toEqual({
      name: "report.md",
      text: "# Report\n\n内容",
    });
    expect(f.open).not.toHaveBeenCalled();
    expect(f.handle.close).toHaveBeenCalledOnce();
  });

  it("rejects paths outside the message before reading", async () => {
    const f = markdownFixture();
    vi.mocked(open).mockClear();
    await expect(
      previewLocalMessageFile(f.deps, "thread-1", { ...f.input, path: "/Users/test/secret.md" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects symlinks resolving to a different document type", async () => {
    const f = markdownFixture();
    vi.mocked(realpath).mockResolvedValueOnce("/Users/test/private.txt");
    vi.mocked(open).mockClear();
    await expect(previewLocalMessageFile(f.deps, "thread-1", f.input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["oversized", "invalid UTF-8", "growing"] as const)(
    "rejects %s and closes the handle",
    async (kind) => {
      const f = markdownFixture(
        kind === "invalid UTF-8"
          ? Buffer.from([0xff])
          : kind === "growing"
            ? Buffer.alloc(2 * 1024 * 1024 + 1)
            : undefined,
      );
      if (kind === "oversized")
        f.handle.stat.mockResolvedValue({ isFile: () => true, size: 3 * 1024 * 1024 });
      if (kind === "growing") f.handle.stat.mockResolvedValue({ isFile: () => true, size: 1 });
      await expect(previewLocalMessageFile(f.deps, "thread-1", f.input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(f.handle.close).toHaveBeenCalledOnce();
    },
  );
});
