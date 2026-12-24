/**
 * Shared-group collaboration for remote groups.
 *
 * A Bot answering in a shared group runs as itself (its own agent, workspace, persona,
 * memory and skills). This plugin adds `livingbot_group_files` (list/read the group's
 * read-only folders, write files to the outbox) and enforces the shared-group fence in
 * `before_tool_call`: reads/writes inside the allowed roots pass, reads outside and
 * browser/web/external tools ask the group owner for approval, and writes outside (or
 * writes to memory files) are refused outright.
 */
import {
  classifyToolCall,
  GROUP_TOOL,
  isSharedGroupSession,
  namesGroupTool,
} from "./shared-group-guard.mjs";

const TOOL_NAME = GROUP_TOOL;
const POLICY_TTL_MS = 15_000;

export { isSharedGroupSession };

export function registerSharedGroupFiles(api, target, token) {
  api.registerTool(
    {
      contextVersion: 2,
      create(context) {
        if (!context.agentId || !context.sessionKey || !context.runId) return null;
        if (!isSharedGroupSession(context.sessionKey)) return null;
        return {
          name: TOOL_NAME,
          label: "群资料与输出",
          description:
            "群协作工具。operation=list 查看目录（path 省略则列出 read/0… 与 outbox）；operation=read 读取只读资料区或输出区的文本文件（path 例如 read/0/报价单.md）；operation=write 把新文件写入输出区并发到群里（path 例如 outbox/报告.md，content 是完整文件内容）。只读资料区不能修改；要读取群资料区外的路径或使用浏览器等能力，系统会请群主审批。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["operation"],
            properties: {
              operation: { type: "string", enum: ["list", "read", "write"] },
              path: {
                type: "string",
                description: "相对路径：read/<编号>/... 或 outbox/<文件名>；list 时可省略。",
              },
              content: {
                type: "string",
                description: "write 时的完整文本文件内容。",
              },
            },
          },
          async execute(toolCallId, args, signal) {
            context.assertInvocationCurrent();
            const response = await fetch(new URL("/api/kernel/shared-group-files", target), {
              method: "POST",
              redirect: "error",
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
                : AbortSignal.timeout(30_000),
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify({
                operation: args.operation,
                path: args.path,
                content: args.content,
                toolCallId,
                agentId: context.agentId,
                sessionKey: context.sessionKey,
                runId: context.runId,
              }),
            });
            const result = await response.json().catch(() => ({}));
            context.assertInvocationCurrent();
            if (!response.ok) throw new Error(result.error ?? "群资料操作失败");
            return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
          },
        };
      },
    },
    { name: TOOL_NAME, workspaceAccess: false },
  );

  const policyCache = new Map();
  // "Allow for this session" lives only in this process: one set of tool categories
  // per shared-group session key, cleared on restart and never persisted.
  const sessionGrants = new Map();

  async function fetchPolicy(agentId, sessionKey, runId) {
    const cached = policyCache.get(sessionKey);
    if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.policy;
    const response = await fetch(new URL("/api/kernel/shared-group-policy", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId, sessionKey, runId }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.workspace !== "string") {
      throw new Error(result.error ?? "shared group policy unavailable");
    }
    policyCache.set(sessionKey, { at: Date.now(), policy: result });
    if (policyCache.size > 200) {
      const oldest = policyCache.keys().next().value;
      if (oldest !== undefined) policyCache.delete(oldest);
    }
    return result;
  }

  async function reportDenied(sessionKey, toolName, reason) {
    try {
      await fetch(new URL("/api/kernel/shared-group-denied", target), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ sessionKey, toolName, reason }),
      });
    } catch {
      // Audit is best effort; the block itself never depends on the network.
    }
  }

  function grantFor(sessionKey) {
    let set = sessionGrants.get(sessionKey);
    if (!set) {
      set = new Set();
      sessionGrants.set(sessionKey, set);
      if (sessionGrants.size > 200) {
        const oldest = sessionGrants.keys().next().value;
        if (oldest !== undefined) sessionGrants.delete(oldest);
      }
    }
    return set;
  }

  function approvalRequest(sessionKey, decision) {
    const category = decision.category ?? "unknown";
    return {
      title: decision.title,
      description: decision.description,
      severity: decision.severity ?? "warning",
      timeoutMs: 120_000,
      timeoutReason:
        "群主在 2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
      allowedDecisions: ["allow-once", "allow-always", "deny"],
      pluginId: "livingbot",
      onResolution(resolved) {
        if (resolved === "allow-always") grantFor(sessionKey).add(category);
      },
    };
  }

  /**
   * Only a user-initiated turn can surface an approval prompt. Gateway-restart
   * resume runs (and other automatic triggers) have no approving surface, so the
   * kernel would reject the approval immediately and the Bot would retry other
   * tools in a loop. Tell the model plainly instead.
   */
  function nonInteractiveBlock(context) {
    const trigger = typeof context?.trigger === "string" ? context.trigger.trim() : "";
    if (!trigger || trigger === "user") return undefined;
    return {
      block: true,
      blockReason:
        "当前是网关重启后的自动续跑回合，无法弹出群主审批窗。请直接告诉用户：请重新发一条消息让我继续；不要改用其它工具重试。",
    };
  }

  api.on("before_tool_call", async (event, context) => {
    const sessionKey = context?.sessionKey;
    if (!isSharedGroupSession(sessionKey)) return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (toolName === TOOL_NAME || toolName.endsWith(`:${TOOL_NAME}`)) return undefined;
    // OpenClaw may hide plugin tools behind its tool-search surface; allow the
    // read-only discovery helpers, and only let the dispatcher reach our tool.
    if (toolName === "tool_search" || toolName === "tool_describe") return undefined;
    if (toolName === "dispatch_action" && namesGroupTool(event?.params)) return undefined;

    const agentId = context?.agentId;
    const runId = context?.runId ?? event?.runId ?? "";
    if (!agentId) {
      await reportDenied(sessionKey, toolName, "会话身份缺失");
      return { block: true, blockReason: "共享群会话身份缺失，无法确认权限。" };
    }
    let policy;
    try {
      policy = await fetchPolicy(agentId, sessionKey, runId);
    } catch (error) {
      // Fail closed: without the allowed roots the call needs the owner's approval.
      const decision = {
        action: "approve",
        category: "unknown",
        title: "共享群工具调用待确认",
        description: `无法读取共享群允许范围（${String(error?.message ?? error)}），请群主确认是否允许 ${toolName}。`,
        severity: "warning",
      };
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      const request = approvalRequest(sessionKey, decision);
      return {
        requireApproval: {
          title: decision.title.slice(0, 80),
          description: decision.description.slice(0, 512),
          severity: "warning",
          timeoutMs: request.timeoutMs,
          timeoutReason: request.timeoutReason,
          allowedDecisions: request.allowedDecisions,
          pluginId: request.pluginId,
          onResolution: request.onResolution,
        },
      };
    }

    const decision = classifyToolCall({
      toolName,
      params: event?.params,
      policy,
      derivedPaths: event?.derivedPaths,
    });
    if (decision.action === "allow") {
      return decision.params ? { params: decision.params } : undefined;
    }
    if (decision.action === "block") {
      await reportDenied(sessionKey, toolName, decision.reason);
      return { block: true, blockReason: decision.reason };
    }
    if (decision.action === "approve") {
      if (sessionGrants.get(sessionKey)?.has(decision.category)) {
        return decision.params ? { params: decision.params } : undefined;
      }
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      const request = approvalRequest(sessionKey, decision);
      return {
        ...(decision.params ? { params: decision.params } : {}),
        requireApproval: {
          title: request.title,
          description: request.description,
          severity: request.severity,
          timeoutMs: request.timeoutMs,
          timeoutReason: request.timeoutReason,
          allowedDecisions: request.allowedDecisions,
          pluginId: request.pluginId,
          onResolution: request.onResolution,
        },
      };
    }
    return undefined;
  });
}
