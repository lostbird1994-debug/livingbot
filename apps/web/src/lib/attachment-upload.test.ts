// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uploadAttachment } from "./attachment-upload";

const bridge = vi.hoisted(() => ({
  connection: null as { origin: string; token: string } | null,
  upload: vi.fn(),
}));
vi.mock("./local-workbench", () => ({
  localConnection: async () => bridge.connection,
  localUploadAttachment: bridge.upload,
}));

function rpcStub() {
  return {
    artifacts: { create: vi.fn(async () => ({ id: "hosted-1" })) },
  } as unknown as Parameters<typeof uploadAttachment>[0];
}

beforeEach(() => {
  bridge.connection = null;
  bridge.upload.mockReset();
  bridge.upload.mockResolvedValue({ id: "local-1" });
});

describe("uploadAttachment", () => {
  it("hands a local service the file's own bytes", async () => {
    const rpc = rpcStub();
    bridge.connection = { origin: "http://127.0.0.1:1234", token: "synthetic" };
    const file = new File(["abc"], "photo.png", { type: "image/png" });

    const artifact = await uploadAttachment(rpc, { botId: "bot-1" }, file, "image/png");

    expect(artifact).toEqual({ id: "local-1" });
    expect(bridge.upload).toHaveBeenCalledWith({
      botId: "bot-1",
      file,
      name: "photo.png",
      mimeType: "image/png",
    });
    expect(rpc.artifacts.create).not.toHaveBeenCalled();
  });

  it("encodes the file only for the hosted API, which takes base64", async () => {
    const rpc = rpcStub();
    const file = new File(["abc"], "photo.png", { type: "image/png" });

    const artifact = await uploadAttachment(rpc, { groupId: "group-1" }, file, "image/png");

    expect(artifact).toEqual({ id: "hosted-1" });
    expect(bridge.upload).not.toHaveBeenCalled();
    expect(rpc.artifacts.create).toHaveBeenCalledWith({
      groupId: "group-1",
      name: "photo.png",
      mimeType: "image/png",
      contentBase64: "YWJj",
    });
  });
});
