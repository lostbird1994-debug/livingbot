import { createHash } from "node:crypto";
import type { GatewayRequests, KernelFrame, RuntimeObservation } from "../../kernel-runtime/src/contracts.ts";
import type { Bot, Conversation, Interaction, InteractionAnswer, QuestionField, Run, Task } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

export interface InteractionGateway extends GatewayRequests {
  generation: number;
}

export type { InteractionAnswer } from "./contracts.ts";

/** Audit hook for shared-group (plugin) approvals; wired by the workbench host. */
export type PluginApprovalAudit =
  | { action: "requested"; sessionKey: string; toolName: string; title: string; description: string }
  | { action: "resolved"; sessionKey: string; toolName: string; decision: string; elapsedMs: number };

type ResolutionReceipt = {
  id: string; interactionId: string; digest: string; state: "pending" | "confirmed";
};
const open = new Set<Interaction["status"]>(["pending", "answering"]);
const terminalTask = new Set(["completed", "failed", "cancelled", "interrupted"]);

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function storedAnswer(result: Record<string, unknown>, id: string): boolean {
  const values = object(object(result.answers).answers)[id];
  return Array.isArray(values) && values.length === 1 && values[0] === "stored";
}

/** Native human-input ownership; no model turn is started by answering here. */
export class Interactions {
  private readonly store: WorkbenchStore;
  private readonly gateway: InteractionGateway;
  private readonly resolving = new Map<string, Promise<Interaction>>();
  private approvalAudit?: (event: PluginApprovalAudit) => void;

  constructor(store: WorkbenchStore, gateway: InteractionGateway) {
    this.store = store;
    this.gateway = gateway;
  }

  setApprovalAudit(listener: (event: PluginApprovalAudit) => void): void {
    this.approvalAudit = listener;
  }

  private audit(event: PluginApprovalAudit): void {
    try {
      this.approvalAudit?.(event);
    } catch {
      // Audit never blocks the approval flow.
    }
  }

  observe(observation: RuntimeObservation): void {
    if (observation.type === "frame") this.frame(observation.frame, observation.generation);
    if (observation.type === "exit") {
      for (const prompt of this.store.list<Interaction>("interactions")) {
        if (prompt.generation === observation.generation && open.has(prompt.status)) {
          this.store.put("interactions", { ...prompt, status: "unavailable" });
        }
      }
    }
  }

  frame(frame: KernelFrame, generation: number): void {
    const kind = frame.event.startsWith("question.") ? "question" :
      frame.event.startsWith("exec.approval.") ? "approval" :
      frame.event.startsWith("plugin.approval.") ? "plugin-approval" : undefined;
    if (!kind) return;
    const payload = frame.payload ?? {};
    const engineId = text(payload.id);
    if (!engineId) return;
    const id = `${kind}:${engineId}`;
    if (frame.event.endsWith(".removed")) {
      const existing = this.store.get<Interaction>("interactions", id);
      if (!existing || existing.generation !== generation || !open.has(existing.status)) return;
      this.store.transaction(() => {
        this.store.put("interactions", { ...existing, status: "expired" });
        this.resumeIfClear(existing.taskId);
      });
      if (existing.kind === "plugin-approval") {
        this.audit({
          action: "resolved", sessionKey: existing.sessionKey,
          toolName: existing.pluginApproval?.toolName ?? "unknown",
          decision: "timeout", elapsedMs: Date.now() - existing.createdAt,
        });
      }
      return;
    }
    if (frame.event.endsWith(".resolved")) {
      const existing = this.store.get<Interaction>("interactions", id);
      if (!existing || existing.generation !== generation || !open.has(existing.status)) return;
      const state = text(payload.status);
      const status: Interaction["status"] = state === "cancelled" ? "cancelled" :
        state === "expired" || ((kind === "approval" || kind === "plugin-approval") && payload.decision == null) ? "expired" : "answered";
      const confirmedStatus = existing.secureInput && status === "answered" &&
        !storedAnswer(payload, existing.questions[0]!.id) ? "unavailable" : status;
      const answer = this.answerSummary(existing, payload);
      this.store.transaction(() => {
        this.store.put("interactions", { ...existing, status: confirmedStatus, answer });
        this.resumeIfClear(existing.taskId);
      });
      if (existing.kind === "plugin-approval") {
        this.audit({
          action: "resolved", sessionKey: existing.sessionKey,
          toolName: existing.pluginApproval?.toolName ?? "unknown",
          decision: text(answer?.decision) || (status === "expired" ? "timeout" : status),
          elapsedMs: Date.now() - existing.createdAt,
        });
      }
      return;
    }
    if (!frame.event.endsWith(".requested")) return;
    const request = kind === "approval" || kind === "plugin-approval" ? object(payload.request) : payload;
    const sessionKey = text(request.sessionKey);
    const runId = text(request.runId);
    if (!sessionKey) return; // Never guess among active/queued tasks.
    let run: Run | undefined;
    if (runId) {
      const requestedAt = Number(payload.createdAtMs);
      run = this.store.get<Run>("runs", runId) ??
        this.store.ensureRun(runId, sessionKey, generation) ??
        this.store.adoptContinuation(runId, sessionKey, generation,
          Number.isFinite(requestedAt) && requestedAt > 0 ? requestedAt : undefined);
    } else if (kind === "plugin-approval") {
      // Plugin approval requests carry the session key but no run id; bind to the
      // live run of that session so the approval shows on the right task.
      run = this.store
        .list<Run>("runs")
        .filter((candidate) => candidate.sessionKey === sessionKey && !terminalTask.has(candidate.state))
        .sort((a, b) => b.createdAt - a.createdAt)[0];
    }
    if (!run) {
      if (runId) {
        this.store.retainUnassociatedFrame(this.store.engineIdentity(generation, frame.event, payload), runId, generation, frame);
      }
      return;
    }
    if (run.sessionKey !== sessionKey || terminalTask.has(run.state)) return;
    const existing = this.store.get<Interaction>("interactions", id);
    if (existing && (!open.has(existing.status) || existing.generation > generation)) return;
    const questions: QuestionField[] = [];
    let secureInput: Interaction["secureInput"];
    if (kind === "question") {
      if (!Array.isArray(payload.questions) || payload.questions.length < 1 || payload.questions.length > 3) return;
      // Secret values belong in the native masked credential flow, not in
      // ordinary persistent conversation records or event payloads.
      const secretQuestions = payload.questions.filter((value) => object(value).isSecret || object(value).secretStore);
      const secret = object(object(secretQuestions[0]).secretStore);
      if (secretQuestions.length && (payload.questions.length !== 1 || secret.kind !== "secret" ||
        !/^[A-Z][A-Z0-9_]{0,127}$/u.test(text(secret.name)) ||
        !Array.isArray(secret.allowedHosts) || secret.allowedHosts.length > 128 ||
        secret.allowedHosts.some((host) => typeof host !== "string" || !host || host.length > 253))) {
        this.store.recordEvent("interaction.secure-input-required", run.taskId, { id, taskId: run.taskId });
        return;
      }
      if (secretQuestions.length) secureInput = { name: text(secret.name), allowedHosts: secret.allowedHosts as string[] };
      for (const value of payload.questions) {
        const field = object(value);
        if (!text(field.questionId) || !text(field.question)) return;
        questions.push({
          id: text(field.questionId), header: text(field.header), question: text(field.question),
          multiSelect: field.multiSelect === true, allowOther: field.isOther === true,
          options: (Array.isArray(field.options) ? field.options : []).map((option) => {
            const entry = object(option);
            return { label: text(entry.label), value: text(entry.value, text(entry.label)),
              ...(typeof entry.description === "string" ? { description: entry.description } : {}) };
          }),
        });
      }
    }
    const decisions = (Array.isArray(request.allowedDecisions) ? request.allowedDecisions : ["allow-once", "deny"])
      .filter((decision): decision is Interaction["decisions"][number] =>
        decision === "allow-once" || decision === "allow-always" || decision === "deny");
    // Native display analysis is descriptive only. Never copy env, authority
    // bindings or arbitrary request fields into the persisted UI projection.
    const analysis = object(request.commandAnalysis);
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
    const count = (value: unknown) =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const approval: Interaction["approval"] = kind === "approval" ? {
      ...(typeof request.command === "string" ? { command: request.command } : {}),
      ...(typeof request.host === "string" ? { host: request.host } : {}),
      ...(typeof request.cwd === "string" ? { cwd: request.cwd } : {}),
      ...(typeof request.warningText === "string" ? { warningText: request.warningText } : {}),
      ...(request.commandAnalysis && typeof request.commandAnalysis === "object" && !Array.isArray(request.commandAnalysis) ? {
        commandAnalysis: {
          commandCount: count(analysis.commandCount),
          nestedCommandCount: count(analysis.nestedCommandCount),
          riskKinds: strings(analysis.riskKinds),
          warningLines: strings(analysis.warningLines),
        },
      } : {}),
    } : undefined;
    const severity = ["info", "warning", "critical"].includes(text(request.severity))
      ? (text(request.severity) as "info" | "warning" | "critical") : "warning";
    const approvalTitle = text(request.title, "需要群主确认");
    const approvalDescription = text(request.description);
    const approvalToolName = text(request.toolName);
    const pluginApproval: Interaction["pluginApproval"] = kind === "plugin-approval" ? {
      title: approvalTitle,
      description: approvalDescription,
      severity,
      ...(text(request.scope) ? { scope: text(request.scope) } : {}),
      ...(approvalToolName ? { toolName: approvalToolName } : {}),
    } : undefined;
    let created = false;
    this.store.transaction(() => {
      const task = this.store.get<Task>("tasks", run.taskId);
      if (!task || terminalTask.has(task.status)) return;
      if (kind === "plugin-approval" && pluginApproval) {
        const conversation = this.store.get<Conversation>("conversations", task.conversationId);
        pluginApproval.groupTitle = conversation?.title;
        pluginApproval.sharedGroup = Boolean(conversation?.sharedGroupId);
        pluginApproval.botName = this.store.get<Bot>("bots", task.botId)?.name;
      }
      this.store.put<Interaction>("interactions", {
        id, engineId, kind, runId: run.id, sessionKey, taskId: task.id, conversationId: task.conversationId,
        generation, title: kind === "question" ? questions[0]!.question :
          kind === "plugin-approval" ? approvalTitle : text(request.commandPreview,
            text(request.command, "执行操作")),
        ...(secureInput ? { secureInput } : {}),
        ...(approval ? { approval: { ...approval, taskTitle: task.title } } : {}),
        ...(pluginApproval ? { pluginApproval } : {}),
        questions, decisions: kind === "question" ? [] : decisions,
        status: existing?.status ?? "pending",
        ...(existing?.resolutionId ? { resolutionId: existing.resolutionId } : {}),
        createdAt: Number(payload.createdAtMs) || Date.now(),
        expiresAt: Number(payload.expiresAtMs) || Date.now(),
      });
      this.store.updateTask(task.id, "waiting");
      this.store.put("runs", { ...run, state: "waiting" });
      created = !existing;
    });
    if (created && kind === "plugin-approval") {
      this.audit({
        action: "requested", sessionKey,
        toolName: approvalToolName || "unknown",
        title: approvalTitle, description: approvalDescription,
      });
    }
  }

  replayPending(runId: string): void {
    for (const pending of this.store.pendingFrames<KernelFrame>(runId)) {
      this.frame(pending.frame, pending.generation);
      if (pending.frame.event.startsWith("question.") || pending.frame.event.startsWith("exec.approval.") ||
        pending.frame.event.startsWith("plugin.approval.")) {
        this.store.associatePendingFrame(pending.identity);
      }
    }
  }

  async recover(): Promise<void> {
    // Each read is triggered by handshake/gap recovery, never a periodic loop.
    const generation = this.gateway.generation;
    const observed = this.store.list<Interaction>("interactions").filter((prompt) => open.has(prompt.status));
    const [questions, approvals, pluginApprovalList] = await Promise.all([
      this.gateway.request<{ questions: Record<string, unknown>[] }>("question.list", {}),
      this.gateway.request<Record<string, unknown>[]>("exec.approval.list", {}),
      this.gateway.request<Record<string, unknown>[]>("plugin.approval.list", {}).catch(() => []),
    ]);
    const pluginApprovals = Array.isArray(pluginApprovalList) ? pluginApprovalList : [];
    if (this.gateway.generation !== generation) return;
    for (const question of questions.questions) this.frame({ event: "question.requested", payload: question }, generation);
    for (const approval of approvals) this.frame({ event: "exec.approval.requested", payload: approval }, generation);
    for (const pluginApproval of pluginApprovals) {
      this.frame({ event: "plugin.approval.requested", payload: pluginApproval }, generation);
    }
    const pending = new Set([...questions.questions.map((record) => `question:${text(record.id)}`),
      ...approvals.map((record) => `approval:${text(record.id)}`),
      ...pluginApprovals.map((record) => `plugin-approval:${text(record.id)}`)]);
    for (const previous of observed) {
      const prompt = this.store.get<Interaction>("interactions", previous.id)!;
      if (prompt.secureInput?.connection && prompt.generation === generation) continue;
      if (open.has(prompt.status) && !pending.has(prompt.id)) {
        if (prompt.kind === "question" && prompt.generation === generation) {
          try {
            const result = await this.gateway.request<Record<string, unknown>>("question.waitAnswer", {
              id: prompt.engineId, timeoutMs: 1, includeResolutionId: true,
            });
            if (this.gateway.generation !== generation) return;
            if (["answered", "cancelled", "expired"].includes(text(result.status))) {
              this.frame({ event: "question.resolved", payload: { ...result, id: prompt.engineId } }, generation);
              continue;
            }
          } catch { /* Native terminal receipts have a bounded retention period. */ }
        }
        if (this.gateway.generation === generation && open.has(this.store.get<Interaction>("interactions", prompt.id)!.status)) {
          this.store.put("interactions", { ...prompt, status: "unavailable" });
        }
      }
    }
  }

  resolve(id: string, taskId: string, answer: InteractionAnswer): Promise<Interaction> {
    const prompt = this.store.get<Interaction>("interactions", id);
    if (!prompt || prompt.taskId !== taskId) return Promise.reject(new Error("Interaction does not belong to this task"));
    if (prompt.secureInput?.connection) return Promise.reject(new Error("Use the connection credential input"));
    if (prompt.secureInput && !("cancel" in answer)) return Promise.reject(new Error("Use the secure credential input"));
    const digest = createHash("sha256").update(JSON.stringify(answer)).digest("hex");
    const receiptId = `interaction-answer:${answer.resolutionId}`;
    const receipt = this.store.get<ResolutionReceipt>("settings", receiptId);
    if (receipt && (receipt.digest !== digest || receipt.interactionId !== id)) return Promise.reject(new Error("Answer identity conflicts"));
    if (receipt?.state === "confirmed") return Promise.resolve(prompt);
    if (!open.has(prompt.status) || prompt.generation !== this.gateway.generation) return Promise.reject(new Error("Interaction is no longer available"));
    if (prompt.expiresAt <= Date.now()) return Promise.reject(new Error("Interaction has expired"));
    const task = this.store.get<Task>("tasks", taskId);
    if (!task || terminalTask.has(task.status) || task.status === "stopping") return Promise.reject(new Error("Task is no longer awaiting an answer"));
    const inProgress = this.resolving.get(id);
    if (inProgress) {
      if (!receipt || receipt.digest !== digest) return Promise.reject(new Error("Another answer is being submitted"));
      return inProgress;
    }
    // A pending receipt left behind by a submit that already failed (it is no longer
    // in flight in this process) must not lock the prompt forever: a fresh attempt is
    // allowed and the gateway still decides which answer wins. Secret prompts keep
    // the stricter single-identity rule.
    if (prompt.secureInput && this.store.list<ResolutionReceipt>("settings").some((candidate) =>
      candidate.interactionId === id && candidate.state === "pending" && candidate.id !== receiptId)) {
      return Promise.reject(new Error("An earlier answer is awaiting confirmation"));
    }
    if (!answer.resolutionId || answer.resolutionId.length > 128) return Promise.reject(new Error("Invalid answer identity"));
    const params = this.parameters(prompt, answer);
    this.store.transaction(() => {
      this.store.put<ResolutionReceipt>("settings", { id: receiptId, interactionId: id, digest, state: "pending" }, "interaction.answer-pending");
      this.store.put("interactions", { ...prompt, status: "answering" });
    });
    const operation = this.submitAnswer(prompt, params, receiptId, digest).finally(() => this.resolving.delete(id));
    this.resolving.set(id, operation);
    return operation;
  }

  /** Raw input exists only in this call and the authenticated native write RPC. */
  resolveSecret(id: string, taskId: string, resolutionId: string, value: string): Promise<Interaction> {
    const prompt = this.store.get<Interaction>("interactions", id);
    if (!prompt?.secureInput || prompt.secureInput.connection || prompt.taskId !== taskId) {
      return Promise.reject(new Error("Credential request does not belong to this task"));
    }
    if (!resolutionId || resolutionId.length > 128 || typeof value !== "string" ||
      !value.length || value.length > 16_384 || value.includes("\0")) {
      return Promise.reject(new Error("Invalid credential input"));
    }
    // A receipt identifies the operation, never the value (not even its hash).
    const digest = `credential:${id}:${resolutionId}`;
    const receiptId = `interaction-answer:${resolutionId}`;
    const receipt = this.store.get<ResolutionReceipt>("settings", receiptId);
    if (receipt && (receipt.digest !== digest || receipt.interactionId !== id)) {
      return Promise.reject(new Error("Answer identity conflicts"));
    }
    if (receipt?.state === "confirmed") return Promise.resolve(prompt);
    if (prompt.resolutionId && prompt.resolutionId !== resolutionId) return Promise.reject(new Error("An earlier answer is awaiting confirmation"));
    const task = this.store.get<Task>("tasks", taskId);
    if (!open.has(prompt.status) || prompt.generation !== this.gateway.generation ||
      prompt.expiresAt <= Date.now() || !task || terminalTask.has(task.status) || task.status === "stopping") {
      return Promise.reject(new Error("Credential request is no longer available"));
    }
    if (this.resolving.has(id)) return Promise.reject(new Error("Credential submission is in progress"));
    this.store.transaction(() => {
      this.store.put<ResolutionReceipt>("settings", { id: receiptId, interactionId: id, digest, state: "pending" });
      this.store.put("interactions", { ...prompt, status: "answering", resolutionId });
    });
    const operation = this.submitAnswer(prompt, {
      id: prompt.engineId, resolutionId, answers: { answers: { [prompt.questions[0]!.id]: [value] } },
    }, receiptId, digest).finally(() => this.resolving.delete(id));
    this.resolving.set(id, operation);
    return operation;
  }

  private parameters(prompt: Interaction, answer: InteractionAnswer): Record<string, unknown> {
    if (prompt.kind === "approval" || prompt.kind === "plugin-approval") {
      if (!("decision" in answer) || !prompt.decisions.includes(answer.decision)) throw new Error("Decision is not available");
      return { id: prompt.engineId, decision: answer.decision };
    }
    if ("cancel" in answer) return { id: prompt.engineId, cancel: true };
    if (!("answers" in answer) || Object.keys(answer.answers).some((id) => !prompt.questions.some((field) => field.id === id))) {
      throw new Error("Unexpected question answer");
    }
    for (const field of prompt.questions) {
      const values = answer.answers[field.id];
      if (!Array.isArray(values) || values.length < 1 || (!field.multiSelect && values.length !== 1) ||
        values.some((value) => typeof value !== "string" || !value.trim() || value.length > 4096 ||
          (!field.allowOther && !field.options.some((option) => option.value === value)))) {
        throw new Error("Invalid question answer");
      }
    }
    return { id: prompt.engineId, answers: { answers: answer.answers }, resolutionId: answer.resolutionId };
  }

  private async submitAnswer(prompt: Interaction, params: Record<string, unknown>, receiptId: string, digest: string): Promise<Interaction> {
    try {
      let result: Record<string, unknown>;
      try {
        result = object(await this.gateway.request(
          prompt.kind === "question" ? "question.resolve" :
            prompt.kind === "plugin-approval" ? "plugin.approval.resolve" : "exec.approval.resolve",
          params,
          { timeoutMs: 45_000 },
        ));
      } catch (error) {
        if (prompt.kind !== "question") throw error;
        const receipt = await this.gateway.request<Record<string, unknown>>("question.waitAnswer", {
          id: prompt.engineId, timeoutMs: 1, includeResolutionId: true,
        }).catch(() => undefined);
        if (receipt?.status !== "answered" || receipt.resolutionId !== params.resolutionId) throw error;
        result = receipt;
      }
      if (prompt.secureInput && params.cancel !== true &&
        !storedAnswer(result, prompt.questions[0]!.id)) {
        throw new Error("Credential storage has not been confirmed");
      }
      let auditDecision: string | undefined;
      const updated = this.store.transaction(() => {
        this.store.put<ResolutionReceipt>("settings", { id: receiptId, interactionId: prompt.id, digest, state: "confirmed" }, "interaction.answer-confirmed");
        const current = this.store.get<Interaction>("interactions", prompt.id)!;
        const wasOpen = open.has(current.status);
        const summary = this.answerSummary(prompt, prompt.secureInput ? result : { ...params, ...result });
        this.store.put("interactions", {
          ...current,
          status: open.has(current.status) ? params.cancel === true ? "cancelled" : "answered" : current.status,
          answer: summary ?? current.answer,
        });
        this.resumeIfClear(prompt.taskId);
        if (prompt.kind === "plugin-approval" && wasOpen) {
          auditDecision = typeof params.decision === "string" ? params.decision : "deny";
        }
        return this.store.get<Interaction>("interactions", prompt.id)!;
      });
      if (auditDecision) {
        this.audit({
          action: "resolved", sessionKey: prompt.sessionKey,
          toolName: prompt.pluginApproval?.toolName ?? "unknown",
          decision: auditDecision, elapsedMs: Date.now() - prompt.createdAt,
        });
      }
      return updated;
    } catch (error) {
      // A failed submission returns the prompt to the owner so the next attempt can be
      // made; the gateway still arbitrates the outcome if it saw the first request.
      if (!prompt.secureInput) this.releaseFailedAnswer(prompt);
      // Secret prompts keep the pending identity. A lost acknowledgment is not a denial
      // and does not authorize a different answer on an uncertain operation.
      throw prompt.secureInput ? new Error("凭证提交未确认，请重试或检查原生服务状态") : error;
    }
  }

  /** Reopen a prompt whose submission failed before confirmation; never overrides a settled answer. */
  private releaseFailedAnswer(prompt: Interaction): void {
    this.store.transaction(() => {
      const current = this.store.get<Interaction>("interactions", prompt.id);
      if (!current || current.status !== "answering" || current.generation !== this.gateway.generation) return;
      if (current.expiresAt <= Date.now()) {
        this.store.put("interactions", { ...current, status: "expired" });
        this.resumeIfClear(current.taskId);
        return;
      }
      this.store.put("interactions", { ...current, status: "pending" });
    });
  }

  private answerSummary(prompt: Interaction, result: Record<string, unknown>): Interaction["answer"] {
    if (prompt.secureInput) {
      const field = prompt.questions[0]?.id;
      return field && storedAnswer(result, field)
        ? { answers: { [field]: ["stored"] } } : undefined;
    }
    if (prompt.kind === "approval" || prompt.kind === "plugin-approval") {
      const decision = result.decision;
      return decision === "allow-once" || decision === "allow-always" || decision === "deny" ? { decision } : undefined;
    }
    const values = object(object(result.answers).answers);
    const answers: Record<string, string[]> = {};
    for (const field of prompt.questions) {
      const value = values[field.id];
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) answers[field.id] = value;
    }
    return Object.keys(answers).length ? { answers } : undefined;
  }

  private resumeIfClear(taskId: string): void {
    const task = this.store.get<Task>("tasks", taskId);
    if (task?.status !== "waiting") return;
    if (this.store.list<Interaction>("interactions").some((item) => item.taskId === taskId && open.has(item.status))) return;
    this.store.updateTask(taskId, "running");
    for (const run of this.store.list<Run>("runs")) if (run.taskId === taskId && run.state === "waiting") {
      this.store.put("runs", { ...run, state: "running" });
    }
  }
}
