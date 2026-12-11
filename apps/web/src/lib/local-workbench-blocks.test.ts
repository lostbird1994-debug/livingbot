// @vitest-environment jsdom
import { expect, it } from "vitest";
import { toProductBlocks } from "./local-workbench";

const delivered = (name: string, mediaType: string) => [
  {
    id: "block-1",
    kind: "file" as const,
    artifactId: "artifact-1",
    name,
    mediaType,
  },
];

it("shows a delivered screenshot as the picture instead of a download card", () => {
  expect(toProductBlocks(delivered("登录页.png", "image/png"))).toEqual([
    { kind: "image", artifactId: "artifact-1", name: "登录页.png", mimeType: "image/png" },
  ]);
});

it("recognises a picture the sender declared as a plain binary", () => {
  expect(toProductBlocks(delivered("登录页.png", "application/octet-stream"))).toEqual([
    { kind: "image", artifactId: "artifact-1", name: "登录页.png", mimeType: "image/png" },
  ]);
});

it("keeps a health write's before and after side by side", () => {
  expect(
    toProductBlocks([
      {
        id: "file-change",
        kind: "file_change" as const,
        path: "notes.md",
        backup: "/copies/notes.md",
        before: "旧内容\n",
        after: "新内容\n",
      },
    ]),
  ).toEqual([
    {
      kind: "file_change",
      path: "notes.md",
      backup: "/copies/notes.md",
      before: "旧内容\n",
      after: "新内容\n",
    },
  ]);
});

it("keeps a real document a file card", () => {
  expect(
    toProductBlocks(delivered("台账.xlsx", "application/octet-stream"), [
      {
        id: "artifact-1",
        bytes: 4096,
      } as never,
    ]),
  ).toEqual([
    {
      kind: "file",
      artifactId: "artifact-1",
      name: "台账.xlsx",
      mimeType: "application/octet-stream",
      size: 4096,
    },
  ]);
});
