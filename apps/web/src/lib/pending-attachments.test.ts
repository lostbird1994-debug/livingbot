// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import {
  ATTACHMENT_THREAD_MEMORY,
  imageFilesFromHtml,
  isFileDrag,
  isFilePaste,
  isPictureFile,
  recentThreadKeys,
  revokePendingAttachmentPreviews,
  sniffImageMime,
  withSniffedImageType,
} from "./pending-attachments.js";

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0];

function fileList(length: number) {
  return { length } as unknown as FileList;
}

function pasteData(files: number, itemKinds: string[] = []) {
  return {
    files: fileList(files),
    items: itemKinds.map((kind) => ({ kind })),
  } as unknown as DataTransfer;
}

function dragData(types: string[], itemKinds: string[] = []) {
  return {
    types,
    items: itemKinds.map((kind) => ({ kind })),
  } as unknown as DataTransfer;
}

describe("isFileDrag", () => {
  it("recognizes files advertised by the drag data", () => {
    expect(isFileDrag(dragData(["Files"]))).toBe(true);
  });

  it("recognizes file items when the Files type is not exposed", () => {
    expect(isFileDrag(dragData([], ["file"]))).toBe(true);
  });

  it("ignores text and other drags", () => {
    expect(isFileDrag(dragData(["text/plain"], ["string"]))).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe("isFilePaste", () => {
  it("recognizes pasted files", () => {
    expect(isFilePaste(pasteData(1))).toBe(true);
  });

  it("ignores file-kind items when the file list is empty", () => {
    expect(isFilePaste(pasteData(0, ["file"]))).toBe(false);
  });

  it("ignores text-only pastes", () => {
    expect(isFilePaste(pasteData(0, ["string"]))).toBe(false);
    expect(isFilePaste(null)).toBe(false);
    expect(isFilePaste(undefined)).toBe(false);
  });
});

describe("isPictureFile", () => {
  it("recognizes a picture by its reported type", () => {
    expect(isPictureFile(new File(["x"], "shot", { type: "image/png" }))).toBe(true);
  });

  it("recognizes a picture whose type the clipboard left blank", () => {
    expect(isPictureFile(new File(["x"], "clipboard.PNG", { type: "" }))).toBe(true);
    expect(isPictureFile(new File(["x"], "scan.jpeg", { type: "" }))).toBe(true);
  });

  it("leaves documents and unnamed marker files out", () => {
    expect(isPictureFile(new File(["x"], "report.docx", { type: "" }))).toBe(false);
    expect(isPictureFile(new File(["x"], "MFulbEQ9foWlqDxcTvjcsMgmnOc", { type: "" }))).toBe(false);
  });
});

describe("sniffImageMime", () => {
  it("reads the picture type from the first bytes", () => {
    expect(sniffImageMime(new Uint8Array(PNG_HEADER))).toBe("image/png");
    expect(sniffImageMime(new Uint8Array(JPEG_HEADER))).toBe("image/jpeg");
  });

  it("refuses anything whose bytes are not a picture", () => {
    expect(sniffImageMime(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
    expect(sniffImageMime(new Uint8Array([]))).toBeNull();
  });
});

describe("withSniffedImageType", () => {
  it("names and types a picture the clipboard handed over blank", async () => {
    const file = new File([new Uint8Array(PNG_HEADER)], "MFuIbEQ9foWlqDxcTvjcsMgmnOc");
    const sniffed = await withSniffedImageType(file);

    expect(sniffed.name).toBe("image.png");
    expect(sniffed.type).toBe("image/png");
    expect(sniffed.size).toBe(file.size);
  });

  it("keeps a name the clipboard already gave it", async () => {
    const file = new File([new Uint8Array(PNG_HEADER)], "shot.bin");
    expect((await withSniffedImageType(file)).name).toBe("shot.bin");
  });

  it("leaves typed pictures and ordinary documents untouched", async () => {
    const typed = new File([new Uint8Array(PNG_HEADER)], "image.png", { type: "image/png" });
    expect(await withSniffedImageType(typed)).toBe(typed);

    const document = new File(["hello"], "notes.txt", { type: "" });
    expect(await withSniffedImageType(document)).toBe(document);
  });
});

describe("imageFilesFromHtml", () => {
  const png = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_HEADER))}`;

  it("turns a picture inlined in HTML into a file", async () => {
    const [file, ...rest] = imageFilesFromHtml(`<meta charset="utf-8"><img src="${png}">`);
    expect(rest).toHaveLength(0);
    expect(file?.name).toBe("image.png");
    expect(file?.type).toBe("image/png");
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(new Uint8Array(PNG_HEADER));
  });

  it("numbers the pictures of a multi-picture paste", () => {
    const files = imageFilesFromHtml(`<img src="${png}"><img src="${png}">`);
    expect(files.map((file) => file.name)).toEqual(["image.png", "image-2.png"]);
  });

  it("ignores pages that only point at pictures elsewhere", () => {
    expect(imageFilesFromHtml('<img src="https://example.com/a.png">')).toEqual([]);
    expect(imageFilesFromHtml("")).toEqual([]);
  });
});

describe("recentThreadKeys", () => {
  it("puts the opened chat first without repeating it", () => {
    expect(recentThreadKeys("b", ["a", "b", "c"])).toEqual(["b", "a", "c"]);
    expect(recentThreadKeys("d", ["a"])).toEqual(["d", "a"]);
  });

  it("keeps only the window of chats whose files stay in memory", () => {
    const keys = recentThreadKeys("f", ["a", "b", "c", "d", "e"]);
    expect(keys).toHaveLength(ATTACHMENT_THREAD_MEMORY);
    expect(keys[0]).toBe("f");
    expect(keys).not.toContain("e");
  });

  it("leaves the order alone when nothing is open", () => {
    expect(recentThreadKeys(undefined, ["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("revokePendingAttachmentPreviews", () => {
  it("revokes each preview URL and skips entries without one", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    revokePendingAttachmentPreviews([{ previewUrl: "blob:a" }, {}, { previewUrl: "blob:b" }]);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:a");
    expect(revoke).toHaveBeenCalledWith("blob:b");
    revoke.mockRestore();
  });
});
