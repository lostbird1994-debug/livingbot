// Goal-mode engine over the real HTTP surface: user API, kernel guard callbacks and Bot tools
// against the real store, with service submission stubbed so wakeups are observable.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Bot, Conversation, Goal, GoalTask, Message } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import { createWorkbenchApi } from "./http.ts";
import { goalTurnGuidance } from "./goals-http.ts";

class QuietKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T>(): Promise<T> {
    return {} as T;
  }
  async send() {
    return { runId: "run", status: "started" };
  }
  async recoverHistory() {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
}

type Wake = {
  submissionId: string;
  conversationId: string;
  botId: string;
  message: string;
  hiddenInput?: boolean;
  goalTaskId?: string;
};

const PLAN_MEASURE = "df -h / | awk 'NR==2 {print $4}'";

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const admin = store.createBot({ name: "超管", agentId: SUPER_ADMIN_AGENT_ID });
  store.privateConversation(admin.id);
  const executor = store.createBot({ name: "清理员", agentId: "cleaner", description: "负责清理磁盘" });
  const other = store.createBot({ name: "助手", agentId: "helper", description: "通用助手" });
  const kernel = new QuietKernel();
  const service = new WorkbenchService(store, kernel as never);
  const wakes: Wake[] = [];
  const cancelled: string[] = [];
  (service as unknown as { submit(input: Wake): Promise<unknown> }).submit = async (input) => {
    wakes.push(input);
    return {};
  };
  (service as unknown as { cancel(taskId: string): Promise<unknown> }).cancel = async (taskId) => {
    cancelled.push(taskId);
    return {};
  };
  const dataRoot = await mkdtemp(join(tmpdir(), "lb-goals-"));
  const token = randomBytes(32).toString("hex");
  const nativeToken = randomBytes(32).toString("hex");
  const api = createWorkbenchApi({
    service,
    token,
    nativeToolToken: nativeToken,
    kernelConfigPath: join(dataRoot, "kernel-config.json"),
  });
  const url = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const nativeHeaders = { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" };
  let callSeq = 0;
  const user = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : method !== "GET" ? { body: "{}" } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const kernelCall = async (path: string, body: unknown) => {
    const response = await fetch(`${url}${path}`, {
      method: "POST",
      headers: nativeHeaders,
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const tool = (
    botId: string,
    sessionKey: string,
    toolName: string,
    args: Record<string, unknown> = {},
    extra: { runId?: string; toolCallId?: string } = {},
  ) => {
    const bot = store.get<Bot>("bots", botId)!;
    return kernelCall("/api/kernel/goal-tool", {
      tool: toolName,
      args,
      agentId: bot.agentId,
      sessionKey,
      runId: extra.runId ?? "run-test",
      toolCallId: extra.toolCallId ?? `call-${++callSeq}`,
    });
  };
  const cleanup = async () => {
    await api.close();
    service.detach();
    store.close();
    await rm(dataRoot, { recursive: true, force: true });
  };
  return { store, admin, executor, other, service, wakes, cancelled, headers, nativeHeaders, url, user, kernelCall, tool, cleanup };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Drive the happy path up to the approved plan; returns all ids and session keys. */
async function approvedGoal(f: Fixture) {
  const created = await f.user("/api/goals", "POST", { intent: "把系统盘清出 50GB" });
  assert.equal(created.status, 201);
  const goal = created.body.goal as Goal;
  const conversation = created.body.conversation as Conversation;
  const adminKey = f.store.engineSessionKey(conversation.id, f.admin.id);

  const brief = await f.tool(f.admin.id, adminKey, "goal_propose_brief", {
    summary: "把系统盘可用空间从 12GB 清到至少 50GB",
    metrics: [
      {
        id: "m1",
        name: "系统盘可用空间",
        unit: "GB",
        direction: "gte",
        target: 50,
        measure: PLAN_MEASURE,
      },
    ],
    constraints: ["不删除用户文档"],
    acceptance: "df 读到的可用空间连续两天不低于 50GB",
    inspection: { cadenceMinutes: 1440 },
  });
  assert.equal(brief.body.ok, true, JSON.stringify(brief.body));
  const briefId = brief.body.briefId as string;

  const confirmed = await f.user(`/api/goals/${goal.id}/brief/${briefId}/confirm`, "POST");
  assert.equal(confirmed.status, 200);
  assert.equal(f.store.goal(goal.id)?.status, "active");
  assert.equal(f.store.goalBrief(briefId)?.status, "confirmed");

  const taskResult = await f.tool(f.admin.id, adminKey, "goal_create_task", {
    title: "清理缓存目录",
    brief: "清理 ~/Library/Caches 中可再生的缓存，释放 38GB 以上",
  });
  assert.equal(taskResult.body.ok, true, JSON.stringify(taskResult.body));
  const taskId = taskResult.body.taskId as string;

  const assigned = await f.tool(f.admin.id, adminKey, "goal_assign", {
    taskId,
    botId: f.executor.id,
    reason: "它专门负责磁盘清理",
  });
  assert.equal(assigned.body.ok, true, JSON.stringify(assigned.body));
  const execKey = f.store.engineSessionKey(conversation.id, f.executor.id);

  const plan = await f.tool(f.executor.id, execKey, "goal_submit_plan", {
    what: { steps: ["列出缓存目录大小", "删除可再生缓存"], touches: ["/tmp/cache-demo"] },
    actions: [
      {
        id: "a1",
        tool: "exec",
        kind: "update",
        target: "/tmp/cache-demo",
        canonicalTargets: ["/tmp/cache-demo"],
        risk: "reversible",
        budgetCny: 1,
      },
      {
        id: "a2",
        tool: "exec",
        kind: "delete",
        target: "/tmp/cache-demo/old.zip",
        canonicalTargets: ["/tmp/cache-demo/old.zip"],
        risk: "irreversible",
      },
    ],
    risk: { reversible: true, backups: ["备份 old.zip"], rollback: "从备份恢复" },
    objective: {
      metricId: "m1",
      statement: "系统盘可用空间达到 50GB",
      target: 50,
      measure: PLAN_MEASURE,
      howToProve: "提交 df 输出与复测读数",
    },
    budget: { quotedCny: 2, basis: "预计两轮，每轮约 ¥1", estimatedRuns: 2 },
    durationDays: 1,
    checkpoints: ["清理完成"],
    stopAndAsk: ["遇到无法恢复的文件先问用户"],
  });
  assert.equal(plan.body.ok, true, JSON.stringify(plan.body));
  const planId = plan.body.planId as string;

  const reviewed = await f.tool(f.admin.id, adminKey, "goal_review_plan", {
    planId,
    recommendation: "approve",
    note: "口径与纪要一致，报价有依据。",
  });
  assert.equal(reviewed.body.ok, true, JSON.stringify(reviewed.body));

  const approved = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/plan/${planId}/approve`, "POST", {
    amountCny: 2,
    durationDays: 1,
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  return { goal, conversation, adminKey, execKey, briefId, taskId, planId };
}

test("happy path: one sentence to achieved, with guard proxy/ticket actions and evidence", async () => {
  const f = await fixture();
  try {
    const { goal, conversation, adminKey, execKey, taskId, planId } = await approvedGoal(f);
    assert.ok(f.wakes.some((w) => w.botId === f.admin.id && /对齐/.test(w.message)));
    assert.ok(f.wakes.some((w) => w.botId === f.executor.id && w.goalTaskId === taskId && /方案/.test(w.message)));

    const task = f.store.goalTask(taskId)!;
    assert.equal(task.status, "authorized");
    assert.equal(task.approvedBudgetCny, 2);
    assert.ok(task.activePlanId);
    const card = f.store.get<Message>("messages", `goal-card:brief:${f.store.goal(goal.id)?.brief?.id}`);
    assert.ok(card);
    assert.equal(card.role, "system");
    assert.ok(f.store.get<Message>("messages", `goal-card:plan:${planId}`));
    const approvedPlan = f.store.goalPlan(planId)!;
    assert.equal(approvedPlan.status, "approved");
    const decisionIds = f.store.goalDecisions(goal.id).map((decision) => decision.id);
    assert.ok(approvedPlan.decisionId && decisionIds.includes(approvedPlan.decisionId));

    // To-dos are project-scoped.
    const todos = await f.tool(f.executor.id, execKey, "goal_create_todos", {
      items: [{ title: "清理缓存目录", notes: "先看大小" }],
    });
    assert.equal(todos.body.ok, true);
    assert.equal(f.store.listGoalScratchpad(goal.id, true).length, 1);
    // Global to-do list does not show project to-dos.
    assert.equal(f.store.listScratchpad(f.executor.id).length, 0);

    // Guard: a reversible action inside the approved checklist runs as proxy.
    const proxied = {
      tool: "exec",
      kind: "update",
      canonicalTargets: ["/tmp/cache-demo/a"],
    };
    const policy = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: proxied,
      params: { path: "/tmp/cache-demo/a" },
    });
    assert.equal(policy.body.goal, true);
    assert.equal(policy.body.decision.route, "allow_proxy");
    assert.equal(policy.body.decision.checklistItemId, "a1");
    const action = await f.kernelCall("/api/kernel/goal-action", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: proxied,
      params: { path: "/tmp/cache-demo/a" },
      callDigest: policy.body.callDigest,
      decision: policy.body.decision,
    });
    assert.equal(action.body.ok, true);
    assert.equal(action.body.cancel, undefined);
    assert.equal(f.store.goalActions(goal.id).filter((item) => item.state === "executed").length, 1);

    // Guard: an irreversible action outside the plan needs the user; approving it gives a one-time ticket.
    const deleting = {
      tool: "exec",
      kind: "delete",
      canonicalTargets: ["/tmp/not-in-plan"],
    };
    const ask = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
    });
    assert.equal(ask.body.decision.route, "require_user");
    assert.equal(ask.body.decision.reason, "not_in_plan");
    const reported = await f.kernelCall("/api/kernel/goal-action", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
      callDigest: ask.body.callDigest,
      decision: ask.body.decision,
    });
    assert.equal(reported.body.cancel, true);
    const actionId = reported.body.actionId as string;
    assert.ok(actionId);
    assert.equal(f.store.goalTask(taskId)?.status, "blocked");
    assert.equal(f.store.goalTask(taskId)?.suspendedOn, "approval");
    assert.ok(f.store.get<Message>("messages", `goal-card:action:${actionId}`));

    const approvedAction = await f.user(`/api/goals/${goal.id}/actions/${actionId}/approve`, "POST");
    assert.equal(approvedAction.status, 200, JSON.stringify(approvedAction.body));
    assert.equal(f.store.goalTask(taskId)?.status, "authorized");

    const withTicket = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
    });
    assert.equal(withTicket.body.decision.route, "allow_ticket");
    assert.equal(withTicket.body.decision.reason, "ticket");
    const executed = await f.kernelCall("/api/kernel/goal-action", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
      callDigest: withTicket.body.callDigest,
      decision: withTicket.body.decision,
    });
    assert.equal(executed.body.ok, true);
    assert.equal(executed.body.cancel, undefined);
    const ticket = f.store.goalTickets(goal.id)[0];
    assert.ok(ticket?.usedAt);
    // The same call a second time is no longer covered by the single-use ticket.
    const again = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
    });
    assert.equal(again.body.decision.route, "require_user");
    await f.user(`/api/goals/${goal.id}/actions/${(await f.kernelCall("/api/kernel/goal-action", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: deleting,
      params: { command: "rm -rf /tmp/not-in-plan" },
      callDigest: again.body.callDigest,
      decision: again.body.decision,
    })).body.actionId as string}/reject`, "POST", { note: "不需要删" });
    assert.equal(f.store.goalTask(taskId)?.status, "authorized");

    // Evidence then independent recheck → achieved.
    const evidence = await f.tool(f.executor.id, execKey, "goal_submit_evidence", {
      items: [
        {
          kind: "metric",
          metricId: "m1",
          value: 52,
          summary: "清理后系统盘可用空间 52GB",
          method: PLAN_MEASURE,
          rawOutputExcerpt: "52G",
        },
      ],
    });
    assert.equal(evidence.body.ok, true, JSON.stringify(evidence.body));
    assert.equal(f.store.goalTask(taskId)?.status, "submitted");
    assert.ok(f.wakes.some((w) => w.botId === f.admin.id && /复测/.test(w.message)));

    const accepted = await f.tool(f.admin.id, adminKey, "goal_record_acceptance", {
      taskId,
      pass: true,
      recheckValue: 55,
      recheckMethod: PLAN_MEASURE,
      recheckExcerpt: "55G",
      note: "复测通过",
    });
    assert.equal(accepted.body.ok, true, JSON.stringify(accepted.body));
    assert.equal(accepted.body.taskStatus, "done");
    assert.equal(accepted.body.goalStatus, "achieved");
    assert.equal(f.store.goal(goal.id)?.status, "achieved");
    assert.equal(f.store.goal(goal.id)?.brief?.metrics[0]?.currentValue, 55);
    const report = f.store.goalReports(goal.id)[0];
    assert.ok(report);
    assert.ok(f.store.get<Message>("messages", `goal-card:report:${report.id}`));

    const detail = await f.user(`/api/goals/${goal.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.summary.goal.status, "achieved");
    assert.equal(detail.body.summary.metrics[0].satisfied, true);
    assert.ok(detail.body.decisions.length >= 3);

    // The project group cannot be cleared or deleted.
    const cleared = await f.user(`/api/conversations/${conversation.id}/clear`, "POST");
    assert.equal(cleared.status, 409);
    const deleted = await f.user(`/api/conversations/${conversation.id}`, "DELETE");
    assert.equal(deleted.status, 409);

    // Guidance material for the supervisor turn names the goal, brief and roster.
    const seeded = f.store.beginSubmission({
      submissionId: "sub-guidance",
      conversationId: conversation.id,
      botId: f.admin.id,
      message: "再看一眼这个项目",
      hiddenInput: true,
    });
    f.store.put("runs", {
      id: "run-guidance",
      taskId: seeded.task.id,
      sessionKey: adminKey,
      generation: 1,
      state: "completed",
      lastSequence: 0,
      createdAt: 1,
    });
    const guidance = goalTurnGuidance(f.store, "run-guidance");
    assert.match(guidance, /目标模式 · 本轮素材/);
    assert.match(guidance, /实施方案 v1（已确认）/);
    assert.match(guidance, /可派活的花名册/);
    assert.match(guidance, /清理员/);
  } finally {
    await f.cleanup();
  }
});

test("tool authority, idempotency and validation errors are returned to the model", async () => {
  const f = await fixture();
  try {
    const created = await f.user("/api/goals", "POST", { intent: "把系统盘清出 50GB" });
    const goal = created.body.goal as Goal;
    const conversation = created.body.conversation as Conversation;
    const adminKey = f.store.engineSessionKey(conversation.id, f.admin.id);
    // The executor is not a member yet: build its group session key directly to exercise role checks.
    const execKey = `agent:${f.executor.agentId}:livingbot:group:${conversation.id}`;

    // A session outside any project group is refused.
    const stray = await f.tool(f.admin.id, "agent:super:livingbot:group:no-such-conv", "goal_report", { lines: ["x"] });
    assert.equal(stray.body.ok, false);
    assert.equal(stray.body.error, "not_goal_session");

    // Executors cannot use supervisor tools.
    const forbidden = await f.tool(f.executor.id, execKey, "goal_create_task", { title: "x", brief: "y" });
    assert.equal(forbidden.body.ok, false);
    assert.match(String(forbidden.body.error), /CEO/);

    // Invalid brief is reported, not thrown.
    const invalid = await f.tool(f.admin.id, adminKey, "goal_propose_brief", { summary: "太短", metrics: [], acceptance: "" });
    assert.equal(invalid.body.ok, false);
    assert.equal(invalid.body.error, "brief_invalid");

    // A tool call retried with the same slot returns the same result once.
    const first = await f.tool(f.admin.id, adminKey, "goal_report", { title: "进展", lines: ["第一行"] }, { toolCallId: "slot-1" });
    const repeated = await f.tool(f.admin.id, adminKey, "goal_report", { title: "进展", lines: ["第一行"] }, { toolCallId: "slot-1" });
    assert.equal(first.body.ok, true);
    assert.equal(repeated.body.reportId, first.body.reportId);
    assert.equal(f.store.goalReports(goal.id).length, 1);
    const second = await f.tool(f.admin.id, adminKey, "goal_report", { title: "进展", lines: ["第二行"] }, { toolCallId: "slot-2" });
    assert.notEqual(second.body.reportId, first.body.reportId);
    assert.equal(f.store.goalReports(goal.id).length, 2);

    // Unknown tool.
    const unknown = await f.tool(f.admin.id, adminKey, "goal_does_not_exist", {});
    assert.equal(unknown.body.ok, false);
    assert.equal(unknown.body.error, "unknown_tool");

    // Web token is not accepted on kernel routes.
    const response = await fetch(`${f.url}/api/kernel/goal-tool`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.headers.authorization.split(" ")[1]}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: "goal_report" }),
    });
    assert.ok([401, 403].includes(response.status), `status=${response.status}`);
  } finally {
    await f.cleanup();
  }
});

test("three rework rounds escalate the task and the user decides how to continue", async () => {
  const f = await fixture();
  try {
    const { goal, adminKey, execKey, taskId } = await approvedGoal(f);
    const submitEvidence = (value: number) =>
      f.tool(f.executor.id, execKey, "goal_submit_evidence", {
        items: [
          {
            kind: "metric",
            metricId: "m1",
            value,
            summary: `读数 ${value}GB`,
            method: PLAN_MEASURE,
            rawOutputExcerpt: `${value}G`,
          },
        ],
      });
    const reject = (round: number) =>
      f.tool(f.admin.id, adminKey, "goal_record_acceptance", {
        taskId,
        pass: false,
        recheckValue: 20,
        recheckMethod: PLAN_MEASURE,
        recheckExcerpt: "20G",
        reworkRequest: `第 ${round} 次打回：还不够 50GB`,
      });

    for (let round = 1; round <= 2; round += 1) {
      const submitted = await submitEvidence(30);
      assert.equal(submitted.body.ok, true, JSON.stringify(submitted.body));
      const rejected = await reject(round);
      assert.equal(rejected.body.ok, true, JSON.stringify(rejected.body));
      assert.equal(rejected.body.taskStatus, "rework");
      assert.equal(f.store.goalTask(taskId)?.reworkCount, round);
      assert.ok(f.store.get<Message>("messages", `goal-card:acceptance:${rejected.body.acceptanceId}`));
    }
    // Third round: rework count reaches 3 → automatic escalation.
    assert.equal((await submitEvidence(35)).body.ok, true);
    const third = await reject(3);
    assert.equal(third.body.taskStatus, "blocked");
    assert.equal(f.store.goalTask(taskId)?.suspendedOn, "escalated");
    assert.ok(f.store.get<Message>("messages", `goal-card:escalation:${taskId}`));

    const detail = await f.user(`/api/goals/${goal.id}`);
    assert.equal(detail.body.summary.pendingForUser, 1);

    const resumed = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/escalation`, "POST", {
      choice: "continue",
      note: "再试一次",
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(f.store.goalTask(taskId)?.status, "rework");
    assert.ok(f.store.goalTask(taskId)!.dueAt! > Date.now());
    assert.ok(f.wakes.some((w) => w.goalTaskId === taskId && /继续/.test(w.message)));

    // A fourth rejection escalates again and the user chooses a reassignment: old task cancelled,
    // a replacement task in `open` waits for the supervisor to assign a new Bot.
    assert.equal((await submitEvidence(36)).body.ok, true);
    const fourth = await reject(4);
    assert.equal(fourth.body.taskStatus, "blocked");
    const reassigned = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/escalation`, "POST", {
      choice: "reassign",
    });
    assert.equal(reassigned.status, 200, JSON.stringify(reassigned.body));
    assert.equal(f.store.goalTask(taskId)?.status, "cancelled");
    const tasks = f.store.goalTasks(goal.id);
    const replacement = tasks.find((item) => item.id !== taskId);
    assert.ok(replacement);
    assert.equal(replacement.status, "open");
    assert.equal(replacement.reworkCount, 0);
    assert.ok(f.wakes.some((w) => /换人/.test(w.message)));
  } finally {
    await f.cleanup();
  }
});

test("budget exhaustion blocks the guard, marks the task, and top-ups below the minimum need confirmation", async () => {
  const f = await fixture();
  try {
    const { goal, conversation, execKey, taskId } = await approvedGoal(f);
    f.store.recordRunUsage({
      id: "run-spent",
      goalId: goal.id,
      taskId,
      runId: "run-spent",
      role: "executor",
      amountCny: 2.5,
      priced: true,
      at: Date.now(),
    });
    const call = { tool: "write", kind: "update", canonicalTargets: ["/tmp/cache-demo/a"] };
    const policy = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call,
      params: { path: "/tmp/cache-demo/a" },
    });
    assert.equal(policy.body.decision.route, "block");
    assert.equal(policy.body.decision.reason, "budget_exhausted");
    const reported = await f.kernelCall("/api/kernel/goal-action", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call,
      params: { path: "/tmp/cache-demo/a" },
      callDigest: policy.body.callDigest,
      decision: policy.body.decision,
    });
    assert.equal(reported.body.cancel, true);
    const blocked = f.store.goalTask(taskId)!;
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.suspendedOn, "budget");
    assert.ok(f.store.messages(conversation.id).some((message) => message.id.startsWith("goal-card:budget:")));

    // Below the minimum top-up: refused with the minimum quoted, unless the user confirms.
    const tooSmall = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/topup`, "POST", { amountCny: 0.01 });
    assert.equal(tooSmall.status, 409);
    assert.equal(tooSmall.body.code, "topup_below_minimum");
    assert.ok(tooSmall.body.minimumTopUpCny > 0.01);
    const confirmed = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/topup`, "POST", {
      amountCny: 3,
    });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const after = f.store.goalTask(taskId)!;
    assert.equal(after.status, "authorized");
    assert.equal(after.approvedBudgetCny, 5);
    assert.ok(f.wakes.some((w) => /追加了预算/.test(w.message)));
  } finally {
    await f.cleanup();
  }
});

test("pause, resume, terminate and change-scope keep the project group read-only and consistent", async () => {
  const f = await fixture();
  try {
    const { goal, conversation, adminKey, execKey, taskId } = await approvedGoal(f);

    const paused = await f.user(`/api/goals/${goal.id}/pause`, "POST");
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.equal(f.store.goal(goal.id)?.status, "paused");
    assert.equal(f.store.goalTask(taskId)?.status, "blocked");
    assert.equal(f.store.goalTask(taskId)?.suspendedOn, "paused");
    assert.ok(f.store.messages(conversation.id).some((message) => message.role === "system" && message.blocks.some((b) => b.kind === "text" && /目标已暂停/.test(b.text))));

    // Guard blocks executor work while paused.
    const policy = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: execKey,
      agentId: f.executor.agentId,
      runId: "",
      call: { tool: "write", kind: "update", canonicalTargets: ["/tmp/cache-demo/a"] },
      params: {},
    });
    assert.equal(policy.body.decision.route, "block");
    assert.equal(policy.body.decision.reason, "goal_paused");

    const resumed = await f.user(`/api/goals/${goal.id}/resume`, "POST");
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(f.store.goal(goal.id)?.status, "active");
    assert.equal(f.store.goalTask(taskId)?.status, "authorized");

    // Scope change: a new goal starts aligning; the old one stays active until the new brief is confirmed.
    const changed = await f.user(`/api/goals/${goal.id}/change-scope`, "POST", { intent: "清出 80GB" });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const fresh = changed.body.goal as Goal;
    assert.equal(fresh.status, "aligning");
    assert.equal(fresh.supersedesId, goal.id);
    assert.equal(f.store.goal(goal.id)?.status, "active");
    const freshKey = f.store.engineSessionKey(fresh.conversationId, f.admin.id);
    const freshBrief = await f.tool(f.admin.id, freshKey, "goal_propose_brief", {
      summary: "把系统盘可用空间清到至少 80GB",
      metrics: [
        { id: "m1", name: "系统盘可用空间", unit: "GB", direction: "gte", target: 80, measure: PLAN_MEASURE },
      ],
      constraints: [],
      acceptance: "df 读到至少 80GB",
    });
    assert.equal(freshBrief.body.ok, true, JSON.stringify(freshBrief.body));
    const confirmedFresh = await f.user(`/api/goals/${fresh.id}/brief/${freshBrief.body.briefId}/confirm`, "POST");
    assert.equal(confirmedFresh.status, 200, JSON.stringify(confirmedFresh.body));
    assert.equal(f.store.goal(fresh.id)?.status, "active");
    assert.equal(f.store.goal(goal.id)?.status, "superseded");
    assert.equal(f.store.goalTask(taskId)?.status, "cancelled");
    const oldMessages = f.store.messages(goal.conversationId);
    assert.ok(oldMessages.some((message) => message.blocks.some((b) => b.kind === "text" && /新的目标取代/.test(b.text))));

    const terminated = await f.user(`/api/goals/${fresh.id}/terminate`, "POST", { reason: "不需要了" });
    assert.equal(terminated.status, 200, JSON.stringify(terminated.body));
    assert.equal(f.store.goal(fresh.id)?.status, "aborted");
    assert.notEqual(conversation.id, fresh.conversationId);

    // An aborted goal rejects new work at the gate and the guard.
    const afterAbort = await f.kernelCall("/api/kernel/goal-policy", {
      sessionKey: freshKey,
      agentId: f.admin.agentId,
      runId: "",
      call: { tool: "write", kind: "update", canonicalTargets: ["/tmp/cache-demo/a"] },
      params: {},
    });
    assert.equal(afterAbort.body.decision.route, "block");
  } finally {
    await f.cleanup();
  }
});

test("preferences stay behind a switch, require evidence decisions, and flow into guidance", async () => {
  const f = await fixture();
  try {
    const { goal, conversation, adminKey, taskId } = await approvedGoal(f);
    // Add a few more decisions so the 5-decision threshold is met.
    await f.user(`/api/goals/${goal.id}`, "PATCH", { title: "系统盘清理" });
    await f.user(`/api/goals/${goal.id}/hard-rules`, "POST", { requireUserFor: ["delete"], requireUserPaths: [] });
    await f.user(`/api/goals/${goal.id}/pause`, "POST");
    await f.user(`/api/goals/${goal.id}/resume`, "POST");
    const decisions = f.store.goalDecisions(goal.id);
    assert.ok(decisions.length >= 5, `decisions=${decisions.length}`);
    const [d1, d2] = decisions.map((item) => item.id);

    // Switch defaults to off: the Bot tool refuses.
    const off = await f.tool(f.admin.id, adminKey, "goal_write_preferences", {
      items: [{ text: "删除前先备份", scope: "delete", evidenceDecisionIds: [d1, d2] }],
    });
    assert.equal(off.body.ok, false);
    assert.equal(off.body.error, "preferences_disabled");

    const enabled = await f.user("/api/goal-preferences/switch", "POST", { enabled: true });
    assert.equal(enabled.body.enabled, true);

    // Not enough evidence → rejected, nothing saved.
    const weak = await f.tool(f.admin.id, adminKey, "goal_write_preferences", {
      items: [{ text: "删除前先备份", scope: "delete", evidenceDecisionIds: [d1] }],
    });
    assert.equal(weak.body.ok, true);
    assert.equal(weak.body.accepted, 0);
    assert.equal(f.store.listGoalPreferences().length, 0);

    const written = await f.tool(f.admin.id, adminKey, "goal_write_preferences", {
      items: [{ text: "删除前先备份并说明回滚方式", scope: "delete", evidenceDecisionIds: [d1, d2] }],
    });
    assert.equal(written.body.ok, true);
    assert.equal(written.body.accepted, 1);
    const saved = f.store.listGoalPreferences()[0];
    assert.equal(saved?.status, "active");

    // Preferences appear only in the supervisor guidance and only while the switch is on.
    const seeded = f.store.beginSubmission({
      submissionId: "sub-pref",
      conversationId: conversation.id,
      botId: f.admin.id,
      message: "继续",
      hiddenInput: true,
    });
    f.store.put("runs", {
      id: "run-pref",
      taskId: seeded.task.id,
      sessionKey: adminKey,
      generation: 1,
      state: "completed",
      lastSequence: 0,
      createdAt: 1,
    });
    assert.match(goalTurnGuidance(f.store, "run-pref"), /审批偏好/);
    const listed = await f.user("/api/goal-preferences");
    assert.equal(listed.body.enabled, true);
    assert.equal(listed.body.items.length, 1);
    const hidden = await f.user(`/api/goal-preferences/${saved!.id}`, "PATCH", { status: "hidden" });
    assert.equal(hidden.body.preference.status, "hidden");
    const removed = await f.user(`/api/goal-preferences/${saved!.id}`, "DELETE");
    assert.equal(removed.body.preference.status, "deleted");
    assert.equal(f.store.listGoalPreferences().filter((item) => item.status === "active").length, 0);
    void taskId;
  } finally {
    await f.cleanup();
  }
});

test("recruitment is the last resort: a card, user approval, then a real Bot is created", async () => {
  const f = await fixture();
  try {
    const created = await f.user("/api/goals", "POST", { intent: "做一份年度财务分析" });
    const goal = created.body.goal as Goal;
    const conversation = created.body.conversation as Conversation;
    const adminKey = f.store.engineSessionKey(conversation.id, f.admin.id);
    const requested = await f.tool(f.admin.id, adminKey, "goal_request_recruit", {
      need: "需要能做财务报表分析的 Bot",
      whyExistingUnsuitable: "现有 Bot 都没有财务技能",
      triedExistingAlternatives: "试过让通用助手做，口径不专业",
      proposedBot: { name: "财务分析师", role: "财务分析", description: "看财报", identity: "严谨的财务" },
    });
    assert.equal(requested.body.ok, true, JSON.stringify(requested.body));
    const recruitmentId = requested.body.recruitmentId as string;
    assert.ok(f.store.get<Message>("messages", `goal-card:recruitment:${recruitmentId}`));

    const approved = await f.user(`/api/goals/${goal.id}/recruitments/${recruitmentId}/approve`, "POST");
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const record = f.store.goalRecruitments(goal.id)[0];
    assert.equal(record?.status, "created");
    assert.ok(record?.createdBotId);
    const bot = f.store.get<Bot>("bots", record!.createdBotId!);
    assert.equal(bot?.name, "财务分析师");
    assert.ok(f.wakes.some((w) => /财务分析师/.test(w.message) && w.botId === f.admin.id));
  } finally {
    await f.cleanup();
  }
});

test("brief revision and plan rejection loops keep the supervisor and executor in sync", async () => {
  const f = await fixture();
  try {
    const created = await f.user("/api/goals", "POST", { intent: "把周报自动整理好" });
    const goal = created.body.goal as Goal;
    const conversation = created.body.conversation as Conversation;
    const adminKey = f.store.engineSessionKey(conversation.id, f.admin.id);

    // Aligning goal cannot hold tasks until the brief is confirmed.
    const brief = await f.tool(f.admin.id, adminKey, "goal_propose_brief", {
      summary: "每周五自动生成周报",
      metrics: [{ id: "m1", name: "周报准时率", unit: "%", direction: "gte", target: 100, measure: "统计周五前提交次数" }],
      constraints: [],
      acceptance: "连续两周周五 18:00 前生成",
    });
    assert.equal(brief.body.ok, true);
    await f.user(`/api/goals/${goal.id}/brief/${brief.body.briefId}/revise`, "POST", { note: "改成每周四晚上" });
    assert.equal(f.store.goalBrief(brief.body.briefId)?.status, "withdrawn");
    assert.equal(f.store.goal(goal.id)?.interviewRounds, 1);
    assert.ok(f.wakes.some((w) => /修改意见/.test(w.message)));

    const second = await f.tool(f.admin.id, adminKey, "goal_propose_brief", {
      summary: "每周四晚自动生成周报",
      metrics: [{ id: "m1", name: "周报准时率", unit: "%", direction: "gte", target: 100, measure: "统计周四 22:00 前提交次数" }],
      constraints: [],
      acceptance: "连续两周周四 22:00 前生成",
    });
    assert.equal(second.body.version, 2);
    await f.user(`/api/goals/${goal.id}/brief/${second.body.briefId}/confirm`, "POST");

    const taskResult = await f.tool(f.admin.id, adminKey, "goal_create_task", { title: "搭周报流水线", brief: "汇总一周消息" });
    const taskId = taskResult.body.taskId as string;
    const assigned = await f.tool(f.admin.id, adminKey, "goal_assign", { taskId, botId: f.executor.id });
    assert.equal(assigned.body.ok, true, JSON.stringify(assigned.body));
    const execKey = f.store.engineSessionKey(conversation.id, f.executor.id);
    const plan = await f.tool(f.executor.id, execKey, "goal_submit_plan", {
      what: { steps: ["收集消息", "生成周报"], touches: ["/tmp/weekly"] },
      actions: [
        {
          tool: "write",
          kind: "update",
          target: "/tmp/weekly/report.md",
          canonicalTargets: ["/tmp/weekly/report.md"],
          risk: "reversible",
        },
      ],
      risk: { reversible: true, backups: ["无"], rollback: "删除新文件" },
      objective: {
        metricId: "m1",
        statement: "周报准时率 100%",
        target: 100,
        measure: "统计周四 22:00 前提交次数",
        howToProve: "提交日志",
      },
      budget: { quotedCny: 1, basis: "一轮", estimatedRuns: 1 },
      durationDays: 7,
      checkpoints: [],
      stopAndAsk: [],
    });
    assert.equal(plan.body.ok, true, JSON.stringify(plan.body));
    await f.tool(f.admin.id, adminKey, "goal_review_plan", {
      planId: plan.body.planId,
      recommendation: "revise",
      note: "缺回滚说明",
    });
    const rejected = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/plan/${plan.body.planId}/reject`, "POST", {
      mode: "revise",
      note: "请补全回滚方式",
    });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(f.store.goalTask(taskId)?.status, "assigned");
    assert.equal(f.store.goalPlan(plan.body.planId)?.status, "revision_requested");
    assert.ok(f.wakes.some((w) => w.goalTaskId === taskId && /新版本方案/.test(w.message)));

    // Reassigning returns the task to open so a different executor can be assigned.
    const secondPlan = await f.tool(f.executor.id, execKey, "goal_submit_plan", {
      what: { steps: ["收集消息", "生成周报"], touches: ["/tmp/weekly"] },
      actions: [],
      risk: { reversible: true, backups: ["无"], rollback: "删除新文件" },
      objective: {
        metricId: "m1",
        statement: "周报准时率 100%",
        target: 100,
        measure: "统计周四 22:00 前提交次数",
        howToProve: "提交日志",
      },
      budget: { quotedCny: 1, basis: "一轮", estimatedRuns: 1 },
      durationDays: 7,
      checkpoints: [],
      stopAndAsk: [],
    });
    assert.equal(secondPlan.body.ok, true, JSON.stringify(secondPlan.body));
    await f.tool(f.admin.id, adminKey, "goal_review_plan", {
      planId: secondPlan.body.planId,
      recommendation: "reject",
      note: "预算没写清",
    });
    const reshuffled = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/plan/${secondPlan.body.planId}/reject`, "POST", {
      mode: "reassign",
      note: "换个执行 Bot",
    });
    assert.equal(reshuffled.status, 200, JSON.stringify(reshuffled.body));
    assert.equal(f.store.goalTask(taskId)?.status, "open");
    assert.equal(f.store.goalTask(taskId)?.assigneeBotId, undefined);
    assert.ok(f.wakes.some((w) => w.botId === f.admin.id && /重新指派/.test(w.message)));
  } finally {
    await f.cleanup();
  }
});

test("ledger spending raises one 80% notice and blocks the task at 100%", async () => {
  const f = await fixture();
  try {
    const { goal, conversation, taskId } = await approvedGoal(f);
    f.store.recordRunUsage({
      id: "run-w1",
      goalId: goal.id,
      taskId,
      runId: "run-w1",
      role: "executor",
      amountCny: 1.7,
      priced: true,
      at: Date.now(),
    });
    await f.user(`/api/goals/${goal.id}`);
    const warn = f.store.get<Message>("messages", `goal-line:budget80:${taskId}`);
    assert.ok(warn);
    const block = warn.blocks[0];
    assert.match(block?.kind === "text" ? block.text : "", /85%|接近上限/);
    assert.equal(f.store.goalTask(taskId)?.status, "authorized");

    // Repeated reads do not repeat the 80% notice.
    await f.user(`/api/goals/${goal.id}`);
    assert.equal(
      f.store.messages(conversation.id).filter((message) => message.id.startsWith("goal-line:budget80:")).length,
      1,
    );

    f.store.recordRunUsage({
      id: "run-w2",
      goalId: goal.id,
      taskId,
      runId: "run-w2",
      role: "executor",
      amountCny: 0.4,
      priced: true,
      at: Date.now(),
    });
    await f.user(`/api/goals/${goal.id}`);
    assert.equal(f.store.goalTask(taskId)?.status, "blocked");
    assert.equal(f.store.goalTask(taskId)?.suspendedOn, "budget");
    assert.ok(f.store.messages(conversation.id).some((message) => message.id.startsWith("goal-card:budget:")));

    // Top-up resumes the task and a later read does not re-block it.
    const topUp = await f.user(`/api/goals/${goal.id}/tasks/${taskId}/topup`, "POST", { amountCny: 3 });
    assert.equal(topUp.status, 200, JSON.stringify(topUp.body));
    await f.user(`/api/goals/${goal.id}`);
    assert.equal(f.store.goalTask(taskId)?.status, "authorized");
  } finally {
    await f.cleanup();
  }
});

test("scheduler merges due wakeups for the same supervisor turn and never repeats them", async () => {
  const f = await fixture();
  try {
    const created = await f.user("/api/goals", "POST", { intent: "把系统盘清出 50GB" });
    const goal = created.body.goal as Goal;
    const conversation = created.body.conversation as Conversation;
    f.store.saveGoal({ ...goal, status: "active" });
    const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
    f.store.saveGoalTask({
      id: "gt-stale-plan",
      goalId: goal.id,
      title: "一直在等方案",
      brief: "x",
      status: "assigned",
      reworkCount: 0,
      dueAt: old + 86_400_000,
      createdAt: old,
      updatedAt: old,
    });
    f.store.saveGoalTask({
      id: "gt-overdue-recheck",
      goalId: goal.id,
      title: "交了证据没人复测",
      brief: "y",
      status: "submitted",
      reworkCount: 0,
      createdAt: old,
      updatedAt: old,
    });
    const before = f.wakes.length;
    const ticked = await f.user("/api/goals/tick", "POST");
    assert.equal(ticked.status, 200);
    const fresh = f.wakes.slice(before).filter((wake) => wake.botId === f.admin.id);
    assert.equal(fresh.length, 1);
    assert.match(fresh[0]!.message, /催办/);
    assert.match(fresh[0]!.message, /复测/);
    assert.ok(f.store.messages(conversation.id).some((message) => message.role === "system"));

    // A second tick does not raise the same wakeups again.
    await f.user("/api/goals/tick", "POST");
    assert.equal(f.wakes.slice(before).filter((wake) => wake.botId === f.admin.id).length, 1);
  } finally {
    await f.cleanup();
  }
});

test("goal home: CEO gives a plan draft in its private chat, confirm creates the goal and project group", async () => {
  const f = await fixture();
  try {
    const home = f.store.privateConversation(f.admin.id);
    const homeKey = f.store.engineSessionKey(home.id, f.admin.id);
    const planArgs = {
      title: "给系统盘腾出空间",
      summary: "把系统盘可用空间清到 50GB 以上，先清可再生缓存，再清旧安装包。",
      kind: "outcome",
      metrics: [
        {
          id: "m1",
          name: "系统盘可用空间",
          unit: "GB",
          direction: "gte",
          target: 50,
          measure: PLAN_MEASURE,
        },
      ],
      constraints: ["不删除用户文档"],
      acceptance: "df 读到的可用空间不低于 50GB",
      steps: ["盘点占用最大的目录", "清理可再生缓存", "清理旧安装包并复测"],
      budget: { items: [{ label: "清理脚本", amountCny: 20 }, { label: "复测", amountCny: 5 }], note: "按两轮估算" },
    };

    // A project group cannot carry a home draft; another bot's private chat is not the CEO home either.
    const stray = await f.tool(f.admin.id, "agent:super:livingbot:group:no-such-conv", "goal_propose_plan", planArgs);
    assert.equal(stray.body.ok, false);
    const helperPrivate = f.store.privateConversation(f.other.id);
    const notCeo = await f.tool(f.other.id, f.store.engineSessionKey(helperPrivate.id, f.other.id), "goal_propose_plan", planArgs);
    assert.equal(notCeo.body.ok, false);
    assert.equal(notCeo.body.error, "not_goal_session");

    // CEO in its private main chat may propose the plan; no goal or project group exists yet.
    const proposed = await f.tool(f.admin.id, homeKey, "goal_propose_plan", planArgs);
    assert.equal(proposed.body.ok, true, JSON.stringify(proposed.body));
    const draftId = proposed.body.draftId as string;
    assert.equal(proposed.body.totalCny, 25);
    const draft = f.store.goalDraft(draftId)!;
    assert.equal(draft.status, "pending_user");
    assert.equal(draft.conversationId, home.id);
    assert.equal(draft.steps.length, 3);
    assert.equal(draft.budget.totalCny, 25);
    assert.ok(f.store.get("messages", `goal-card:draft:${draftId}`));
    assert.equal(f.store.listGoals().length, 0);

    // Other goal tools stay refused in the home chat.
    const otherTool = await f.tool(f.admin.id, homeKey, "goal_create_task", { title: "x", brief: "y" });
    assert.equal(otherTool.body.ok, false);
    assert.equal(otherTool.body.error, "not_goal_session");

    // A newer plan withdraws the older pending one: only the latest draft waits for the user.
    const revised = await f.tool(f.admin.id, homeKey, "goal_propose_plan", { ...planArgs, title: "系统盘腾出 60GB" });
    assert.equal(revised.body.ok, true, JSON.stringify(revised.body));
    const revisedId = revised.body.draftId as string;
    assert.equal(f.store.goalDraft(draftId)!.status, "withdrawn");
    assert.equal(f.store.goalDraft(revisedId)!.status, "pending_user");

    const listed = await f.user(`/api/goal-drafts?conversationId=${home.id}`);
    assert.equal(listed.status, 200);
    assert.equal((listed.body.drafts as unknown[]).length, 2);
    // The frontend finds the goal home (the CEO's own private chat) without knowing who the CEO is.
    const homeInfo = await f.user("/api/goal-home");
    assert.equal(homeInfo.status, 200);
    assert.equal(homeInfo.body.botId, f.admin.id);
    assert.equal(homeInfo.body.conversationId, home.id);
    const single = await f.user(`/api/goal-drafts/${revisedId}`);
    assert.equal(single.status, 200);
    assert.equal((single.body.draft as { title: string }).title, "系统盘腾出 60GB");

    const wakesBefore = f.wakes.length;
    const confirmed = await f.user(`/api/goal-drafts/${revisedId}/confirm`, "POST");
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const goal = confirmed.body.goal as Goal;
    const conversation = confirmed.body.conversation as Conversation;
    assert.equal(goal.status, "active");
    assert.equal(goal.title, "系统盘腾出 60GB");
    assert.equal(goal.brief?.status, "confirmed");
    assert.equal(goal.brief?.metrics.length, 1);
    assert.equal(conversation.kind, "group");
    assert.equal(conversation.goalId, goal.id);
    assert.deepEqual(conversation.botIds, [f.admin.id]);
    assert.equal(f.store.goalDraft(revisedId)!.status, "confirmed");
    assert.equal(f.store.goalDraft(revisedId)!.confirmedGoalId, goal.id);
    assert.equal(f.store.goalDraft(revisedId)!.confirmedConversationId, conversation.id);
    // Home chat gets an "opened" card pointing at the new project; the project group wakes the CEO.
    const opened = f.store.get<Message>("messages", `goal-card:opened:${goal.id}`);
    assert.equal(opened?.conversationId, home.id);
    assert.equal(opened?.cardType, "opened");
    const wakes = f.wakes.slice(wakesBefore).filter((wake) => wake.botId === f.admin.id && wake.conversationId === conversation.id);
    assert.equal(wakes.length, 1);
    assert.match(wakes[0]!.message, /goal_create_task/);

    // Confirming or withdrawing twice is refused.
    const again = await f.user(`/api/goal-drafts/${revisedId}/confirm`, "POST");
    assert.equal(again.status, 409);
    const withdrawConfirmed = await f.user(`/api/goal-drafts/${revisedId}/withdraw`, "POST");
    assert.equal(withdrawConfirmed.status, 409);

    // Withdrawing a pending draft keeps the home clean.
    const third = await f.tool(f.admin.id, homeKey, "goal_propose_plan", { ...planArgs, title: "再给一份" });
    const thirdId = third.body.draftId as string;
    const withdrawn = await f.user(`/api/goal-drafts/${thirdId}/withdraw`, "POST");
    assert.equal(withdrawn.status, 200);
    assert.equal(f.store.goalDraft(thirdId)!.status, "withdrawn");
    const missing = await f.user("/api/goal-drafts/no-such-draft");
    assert.equal(missing.status, 404);
  } finally {
    await f.cleanup();
  }
});

test("goal home: the CEO turn gets home guidance listing the pending draft", async () => {
  const f = await fixture();
  try {
    const home = f.store.privateConversation(f.admin.id);
    const homeKey = f.store.engineSessionKey(home.id, f.admin.id);
    const seedRun = (id: string, conversationId: string, botId: string) => {
      const taskId = `task-${id}`;
      f.store.put("tasks", { id: taskId, conversationId, botId, status: "completed" });
      f.store.put("runs", { id, taskId, sessionKey: homeKey, generation: 1, state: "completed", lastSequence: 0, createdAt: 1 });
    };

    seedRun("run-home-empty", home.id, f.admin.id);
    const intro = goalTurnGuidance(f.store, "run-home-empty");
    assert.match(intro, /目标模式 · 目标首页/);
    assert.match(intro, /goal_propose_plan/);
    assert.match(intro, /不要谈钱、不要报预算/);

    const proposed = await f.tool(f.admin.id, homeKey, "goal_propose_plan", {
      title: "给系统盘腾出空间",
      summary: "清出 50GB 可用空间",
      steps: ["盘点", "清理", "复测"],
      budget: { items: [{ label: "清理", amountCny: 10 }] },
    });
    assert.equal(proposed.body.ok, true, JSON.stringify(proposed.body));
    assert.match(goalTurnGuidance(f.store, "run-home-empty"), /待老板确认的实施方案/);
    assert.match(goalTurnGuidance(f.store, "run-home-empty"), /给系统盘腾出空间/);
    assert.match(goalTurnGuidance(f.store, "run-home-empty"), /¥10/);

    // A run in another bot's private chat gets no goal guidance.
    const helperPrivate = f.store.privateConversation(f.other.id);
    seedRun("run-other", helperPrivate.id, f.other.id);
    assert.equal(goalTurnGuidance(f.store, "run-other"), "");
  } finally {
    await f.cleanup();
  }
});
