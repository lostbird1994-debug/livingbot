import assert from "node:assert/strict";
import test from "node:test";
import type { Block } from "./contracts.ts";
import { answerFileReferences, mediaPathOf, nativeMediaPaths } from "./reply-media.ts";

const text = (id: string, value: string, native?: { messageId: string }): Block =>
  ({ id, kind: "text", text: value, ...(native ? { native } : {}) });

test("the final answer's sentences name the files the reader can click", () => {
  const blocks = [
    text("native:commentary:0", "先读 /data/输入.xlsx 看看。", { messageId: "commentary" }),
    text("native:answer:0", "已核对。落盘：`/Users/me/Desktop/收入成本表（202611）.XLSX`，另见 ~/Desktop/说明.md。", { messageId: "answer" }),
  ];
  assert.deepEqual(answerFileReferences(blocks, "answer"),
    ["/Users/me/Desktop/收入成本表（202611）.XLSX", "~/Desktop/说明.md"]);
  // Before the durable record names the answer, nothing inside a sentence counts.
  assert.deepEqual(answerFileReferences(blocks, undefined), []);
  // A path a reader cannot click (a workspace-relative one) is not a reference.
  assert.deepEqual(answerFileReferences([text("native:answer:0", "写在 tasks/出账/结果.csv。", { messageId: "answer" })], "answer"), []);
});

test("the streamed closing text is the answer until its durable record arrives", () => {
  // The final frame completed the streamed paragraph in place.
  assert.deepEqual(answerFileReferences([text("text:1", "图已生成：/tmp/r6.png。")], undefined), ["/tmp/r6.png"]);
  // The final answer follows commentary, so it is its own block.
  assert.deepEqual(answerFileReferences([
    text("text:1", "正在读取 /data/输入.xlsx…"),
    text("final", "结果在 /tmp/r6.png。"),
  ], undefined), ["/tmp/r6.png"]);
});

test("a line that is only a media reference names the file it hands over", () => {
  assert.equal(mediaPathOf("MEDIA:/tmp/r6.png"), "/tmp/r6.png");
  assert.equal(mediaPathOf("media: /tmp/r6.png"), "/tmp/r6.png");
  assert.equal(mediaPathOf("`/Users/me/Desktop/工作/报表.xlsx`"), "/Users/me/Desktop/工作/报表.xlsx");
  assert.equal(mediaPathOf("~/Desktop/登录页.jpg"), "~/Desktop/登录页.jpg");
  assert.equal(mediaPathOf("tasks/检查/登录页.png"), "tasks/检查/登录页.png");
  assert.equal(mediaPathOf("file:///tmp/shot.webp"), "/tmp/shot.webp");
});

test("prose about a file is not a hand-over", () => {
  assert.equal(mediaPathOf("截图我放在 /tmp/r6.png 了"), undefined);
  assert.equal(mediaPathOf("如果扫码不方便，你也可以告诉我 OA 的账号密码"), undefined);
  assert.equal(mediaPathOf("README.md"), undefined);
  assert.equal(mediaPathOf("**请你用飞书扫一下这个二维码**，确认登录后告诉我一声。"), undefined);
  assert.equal(mediaPathOf(""), undefined);
});

test("a path without a file of a handable kind stays prose", () => {
  assert.equal(mediaPathOf("MEDIA:/tmp/no-extension"), undefined);
  assert.equal(mediaPathOf("/tmp/目录/"), undefined);
});

test("the media item the kernel split out of a reply is the hand-over", () => {
  const content = [
    { type: "text", text: "**先解决登录问题。**" },
    { type: "media", url: "/tmp/r6.png" },
    { type: "text", text: "请扫码后告诉我。" },
  ];
  assert.deepEqual(nativeMediaPaths(content), ["/tmp/r6.png"]);
  assert.deepEqual(nativeMediaPaths([{ type: "media", url: "file:///Users/me/a.png" }]), ["/Users/me/a.png"]);
  assert.deepEqual(nativeMediaPaths([{ type: "media", url: "~/Desktop/a.png" }]), ["~/Desktop/a.png"]);
  // A remote picture is the reader's to fetch; a reply with no media has nothing to hand over.
  assert.deepEqual(nativeMediaPaths([{ type: "media", url: "https://example.test/a.png" }]), []);
  assert.deepEqual(nativeMediaPaths([{ type: "text", text: "没有图" }]), []);
  assert.deepEqual(nativeMediaPaths("MEDIA:/tmp/r6.png"), []);
});
