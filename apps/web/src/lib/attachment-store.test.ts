// @vitest-environment jsdom
import { expect, it } from "vitest";
import {
  attachmentSignature,
  clearStoredAttachments,
  forgetStoredAttachments,
  readStoredAttachments,
  writeStoredAttachments,
} from "./attachment-store";

it("signs a chat's files by what the stored copy would have to show", () => {
  expect(attachmentSignature([])).toBe("");
  expect(attachmentSignature([{ id: "a" }, { id: "b", width: 4, height: 3 }])).toBe("a:x|b:4x3");
  // Same files, same signature: a picture is not rewritten just because the list re-rendered.
  expect(attachmentSignature([{ id: "a", width: 4, height: 3 }])).toBe(
    attachmentSignature([{ id: "a", width: 4, height: 3 }]),
  );
});

it("keeps working when the page has no database to keep files in", async () => {
  // jsdom has no IndexedDB, which is also what a locked-down browser looks like.
  expect(await readStoredAttachments()).toEqual(new Map());
  await expect(writeStoredAttachments("bot-1", [])).resolves.toBeUndefined();
  await expect(forgetStoredAttachments("bot-1")).resolves.toBeUndefined();
  await expect(clearStoredAttachments()).resolves.toBeUndefined();
});
