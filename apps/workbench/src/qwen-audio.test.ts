import assert from "node:assert/strict";
import test from "node:test";
import { VOICE_TASK_GUIDANCE, chatDigestText, realtimeEndpoint } from "./qwen-audio.ts";
import type { Block } from "../../../packages/workbench/src/contracts.ts";

test("voice handoff preserves requested actions and distinguishes blockers from completion", () => {
  assert.match(VOICE_TASK_GUIDANCE, /保留用户要求的完整目标和动作/);
  assert.match(VOICE_TASK_GUIDANCE, /不能缩成只查询、盘点或建议/);
  assert.match(VOICE_TASK_GUIDANCE, /结构化输入请求/);
  assert.match(VOICE_TASK_GUIDANCE, /明确阻塞结束/);
  assert.match(VOICE_TASK_GUIDANCE, /核实系统返回的状态或回执/);
  assert.match(VOICE_TASK_GUIDANCE, /oa-expense-claim/);
  assert.match(VOICE_TASK_GUIDANCE, /不要用 shell 扫描、旧脚本或读取历史文件替代登录和提交/);
});

test("voice guidance routes follow-ups on existing work back to the same task", () => {
  assert.match(VOICE_TASK_GUIDANCE, /必须调用 update_agent_task/);
  assert.match(VOICE_TASK_GUIDANCE, /task_id 填原工作的 task_id/);
  assert.match(VOICE_TASK_GUIDANCE, /不要调用 spawn_thinking 另开一项新工作/);
  assert.match(VOICE_TASK_GUIDANCE, /cancel_agent_task/);
  assert.match(VOICE_TASK_GUIDANCE, /get_agent_task_status/);
});

test("voice task handoff carries literal names, paths and numbers verbatim", () => {
  assert.match(VOICE_TASK_GUIDANCE, /文件名、目录路径、链接、单号、金额、日期、号码和专有名称必须原样照抄/);
  assert.match(VOICE_TASK_GUIDANCE, /不得简写、省略前缀或自行改写/);
  assert.match(VOICE_TASK_GUIDANCE, /把用户的原话整句带上/);
});

test("voice handoff keeps the user's ask-me-when-stuck constraint verbatim", () => {
  assert.match(VOICE_TASK_GUIDANCE, /原样保留用户明确说出的约束和追问方式/);
  assert.match(VOICE_TASK_GUIDANCE, /缺东西就直接问我/);
  assert.match(VOICE_TASK_GUIDANCE, /不得改写成「等用户后续提供」/);
  assert.match(VOICE_TASK_GUIDANCE, /必须在缺信息的那一刻发起结构化输入请求/);
  assert.match(VOICE_TASK_GUIDANCE, /不能先把能做的做完、再用一句文字问句结束/);
});

test("realtime endpoint maps console HTTP compatible addresses to the realtime socket path", () => {
  assert.equal(
    realtimeEndpoint("https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"),
    "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime",
  );
  assert.equal(
    realtimeEndpoint("https://dashscope.aliyuncs.com/compatible-mode/v1/"),
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  );
  assert.equal(
    realtimeEndpoint("https://dashscope.aliyuncs.com"),
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  );
  assert.equal(
    realtimeEndpoint("wss://dashscope.aliyuncs.com/api-ws/v1/realtime"),
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  );
  assert.equal(
    realtimeEndpoint("wss://proxy.example.com/custom/realtime?x=1"),
    "wss://proxy.example.com/custom/realtime?x=1",
  );
  assert.equal(
    realtimeEndpoint("https://proxy.example.com/custom/realtime"),
    "wss://proxy.example.com/custom/realtime",
  );
  assert.equal(realtimeEndpoint(""), undefined);
});

test("voice guidance keeps spoken replies free of internal vocabulary", () => {
  assert.match(VOICE_TASK_GUIDANCE, /不要提「后台」「任务」「工具」「进程」「调用」这类内部词/);
  assert.doesNotMatch(VOICE_TASK_GUIDANCE, /我让后台去弄/);
  assert.match(VOICE_TASK_GUIDANCE, /好，我去办，弄好了告诉你/);
});

test("voice guidance appends a split-sentence follow-up to the task just handed off", () => {
  assert.match(VOICE_TASK_GUIDANCE, /这是对刚交出去那项工作的追加/);
  assert.match(VOICE_TASK_GUIDANCE, /task_id 用刚才 spawn_thinking 回执里返回的那个/);
  assert.match(VOICE_TASK_GUIDANCE, /不要用记忆里或以前查到的旧任务编号/);
  assert.match(VOICE_TASK_GUIDANCE, /绝不能马上再调用 spawn_thinking 另建一项重复的工作/);
});

test("voice guidance looks up earlier work before answering from memory", () => {
  assert.match(VOICE_TASK_GUIDANCE, /回答前先查真实记录/);
  assert.match(VOICE_TASK_GUIDANCE, /用 recall 回顾以前的对话与关联工作/);
  assert.match(VOICE_TASK_GUIDANCE, /get_agent_task_status（list_all: true/);
  assert.match(VOICE_TASK_GUIDANCE, /查不到就直说现在查不到/);
  assert.match(VOICE_TASK_GUIDANCE, /绝不能凭印象猜或编造/);
});

test("recent chat digest keeps voice calls and task cards the voice model asks about later", () => {
  const call: Block = {
    id: "call",
    kind: "voice_call",
    callId: "rt-1",
    title: "语音通话",
    farewell: "",
    durationSeconds: 129,
    transcript: [
      { role: "user", text: "昨天那个宁波的OA报销单你还记得吗？" },
      { role: "bot", text: "记得，已经提交了。" },
    ],
  };
  const done: Block = {
    id: "voice-task",
    kind: "voice_task",
    taskId: "task_35",
    title: "提交宁波出差报销",
    status: "completed",
    result: "已提交，单号 PA0120261219012",
  };
  const failed: Block = {
    id: "voice-task",
    kind: "voice_task",
    taskId: "task_33",
    title: "提交宁波出差报销",
    status: "failed",
    error: "后台 Agent 已关闭",
  };
  const text: Block = { id: "t", kind: "text", text: "你好" };

  assert.match(chatDigestText([call]), /\[语音通话\] 用户：昨天那个宁波的OA报销单你还记得吗？；助手：记得，已经提交了。/);
  assert.match(chatDigestText([done]), /\[语音任务\] 提交宁波出差报销（已完成）：已提交，单号 PA0120261219012/);
  assert.match(chatDigestText([failed]), /\[语音任务\] 提交宁波出差报销（失败）：后台 Agent 已关闭/);
  assert.equal(chatDigestText([text]), "你好");
  assert.equal(chatDigestText([{ id: "tool", kind: "tool", name: "x", title: "y", phase: "done" }]), "");
});
