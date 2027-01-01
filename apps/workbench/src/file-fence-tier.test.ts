import assert from "node:assert/strict";
import test from "node:test";
import { classifyTier } from "./file-fence.ts";

test("private, local and non-group automation turns are unrestricted", () => {
  assert.equal(classifyTier(undefined, undefined, "agent:helper:explicit:livingbot-1"), "owner");
  assert.equal(classifyTier({ channel: "feishu", senderIsOwner: false }, "user", "agent:helper:direct:feishu:peer"), "owner");
  assert.equal(classifyTier(undefined, "cron", "agent:helper:cron:job"), "automation");
  assert.equal(classifyTier({ channel: "wecom", senderIsOwner: false }, "user", "agent:helper:wecom:group:1"), "owner");
});

test("group requests and their continuations stay fenced unless the requester is the owner", () => {
  const key = "agent:helper:feishu:group:oc_group1";
  assert.equal(classifyTier({ channel: "feishu", senderIsOwner: false }, "user", key), "external");
  assert.equal(classifyTier({ channel: "feishu", senderIsOwner: false }, "auto-continue", key), "external");
  assert.equal(classifyTier(undefined, "auto-continue", key), "external");
  assert.equal(classifyTier({ channel: "feishu", senderIsOwner: true }, "user", key), "owner");
  assert.equal(
    classifyTier({ channel: "feishu", senderIsOwner: false }, "event", "agent:helper:livingbot:shared:group-1:bot-1:e10"),
    "external",
  );
});
