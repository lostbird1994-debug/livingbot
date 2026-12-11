import assert from "node:assert/strict";
import { test } from "node:test";
import { automationsBinding } from "./automations-binding.mjs";

const context = { agentId: "bot-abc", sessionKey: "agent:bot-abc:explicit:livingbot-conv1" };
const job = {
  name: "每日喝水提醒",
  schedule: { kind: "cron", expr: "30 10 * * *", tz: "Asia/Shanghai" },
  sessionTarget: "isolated",
  payload: { kind: "agentTurn", message: "提醒喝水" },
};

test("创建任务被改写到本会话，面板才能收养", () => {
  const result = automationsBinding({ toolName: "automations", params: { action: "add", job } }, context);
  assert.equal(result.block, undefined);
  assert.equal(result.params.job.sessionTarget, `session:${context.sessionKey}`);
  assert.equal(result.params.job.sessionKey, context.sessionKey);
  assert.equal(result.params.job.agentId, "bot-abc");
  assert.equal(result.params.job.name, "每日喝水提醒");
});

test("dispatch 包装走同一条规则", () => {
  const result = automationsBinding(
    { toolName: "dispatch_action", params: { id: "openclaw:core:automations", args: { action: "add", job } } },
    context,
  );
  assert.equal(result.params.args.job.sessionTarget, `session:${context.sessionKey}`);
});

test("查看、删除、启停不插手", () => {
  for (const action of ["list", "remove", "enable", "disable"]) {
    assert.equal(automationsBinding({ toolName: "automations", params: { action, job } }, context), undefined);
  }
});

test("不是对话式执行的任务直接拒绝，而不是建一条面板管不了的", () => {
  const refused = automationsBinding(
    { toolName: "automations", params: { action: "add", job: { ...job, payload: { kind: "script", script: "x" } } } },
    context,
  );
  assert.equal(refused.block, true);
  assert.match(refused.blockReason, /agentTurn/);
});

test("没有会话上下文时放行，交给产品侧兜底收编", () => {
  assert.equal(automationsBinding({ toolName: "automations", params: { action: "add", job } }, {}), undefined);
});

test("无关工具不受影响", () => {
  assert.equal(automationsBinding({ toolName: "cron_list", params: {} }, context), undefined);
  assert.equal(automationsBinding({ toolName: "dispatch_action", params: { id: "show_widget", args: {} } }, context), undefined);
});

test("没有时区的 cron 补上本机时区，否则面板读不出这条任务", () => {
  const noZone = { ...job, schedule: { kind: "cron", expr: "0 7 * * *" } };
  const result = automationsBinding({ toolName: "automations", params: { action: "add", job: noZone } }, context);
  assert.equal(result.params.job.schedule.tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(result.params.job.schedule.expr, "0 7 * * *");
});
