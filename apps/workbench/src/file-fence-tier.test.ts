import assert from "node:assert/strict";
import test from "node:test";
import { classifyTier } from "./file-fence.ts";

test("desktop and local turns are owner; explicit automation triggers win", () => {
  assert.equal(classifyTier(undefined, undefined), "owner");
  assert.equal(classifyTier(undefined, "user"), "owner");
  assert.equal(classifyTier({ channel: "desktop" }, "user"), "owner");
  assert.equal(classifyTier({ channel: "webchat" }, "user"), "owner");
  assert.equal(classifyTier({ channel: "local" }, "user"), "owner");
  assert.equal(classifyTier({ channel: "webchat", senderIsOwner: false }, "user"), "external");
  assert.equal(classifyTier(undefined, "cron"), "automation");
  assert.equal(classifyTier({ channel: "feishu", senderIsOwner: true }, "heartbeat"), "automation");
  assert.equal(classifyTier({ channel: "desktop" }, "auto-continue"), "automation");
});

test("chat channels default to external and only a verified owner keeps the owner tier", () => {
  assert.equal(classifyTier({ channel: "feishu", senderId: "ou_1", senderIsOwner: false }, "user"), "external");
  assert.equal(classifyTier({ channel: "feishu", senderId: "ou_1" }, "user"), "external");
  assert.equal(classifyTier({ channel: "wecom", senderId: "u1" }, "user"), "external");
  assert.equal(classifyTier({ channel: "qqbot", senderId: "u1", senderIsOwner: true }, "user"), "owner");
  assert.equal(classifyTier({ channel: "feishu", senderId: "ou_1", senderIsOwner: true }, "user"), "owner");
  assert.equal(classifyTier({ channel: "Feishu", senderIsOwner: false }, undefined), "external");
});
