/**
 * File access fence for private chats and ordinary group chats.
 *
 * Owner turns and automatic runs are trusted: the fence never shows them an approval prompt
 * and never wraps their shell commands in a sandbox, so the tools and folders this computer
 * already uses work normally. An internal lookup failure (host busy, timeout) never becomes
 * a prompt either: local turns continue as usual and channel guests wait until the fence
 * answers again.
 *
 * Channel guests (external tier) get the strict fence: reads and writes stay inside the
 * Bot's workspace (read-only) and their own scratch directory, shell commands run in the
 * sandbox with networking off, and anything outside those roots asks the owner
 * (允许一次 / 本次会话总是允许 / 拒绝). Shared-group sessions are left to the shared-group fence.
 */
import { classifyFenceCall } from "./file-fence-guard.mjs";
import { isSharedGroupSession } from "./shared-group-guard.mjs";
import {
  ESCALATE_TOOL,
  ESCALATION_HINT,
  auditEscalation,
  escalateApproval,
  isEscalateTool,
  isExecTool,
  isLikelySandboxDenied,
  reportAudit,
  sandboxState,
  specificPrefix,
  wrapWithSandbox,
} from "./fence-sandbox.mjs";

const POLICY_TTL_MS = 2_000;
const LOCAL_CHANNELS = new Set(["", "webchat", "desktop", "local"]);

function clip(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function normalizeRequester(context) {
  const raw = context?.requester && typeof context.requester === "object" ? context.requester : undefined;
  const channel =
    typeof raw?.channel === "string"
      ? raw.channel
      : typeof context?.turnSourceChannel === "string"
        ? context.turnSourceChannel
        : "";
  if (!raw && !channel) return undefined;
  return {
    ...(channel ? { channel } : {}),
    ...(typeof raw?.accountId === "string" ? { accountId: raw.accountId } : {}),
    ...(typeof raw?.senderId === "string" ? { senderId: raw.senderId } : {}),
    ...(typeof raw?.senderIsOwner === "boolean" ? { senderIsOwner: raw.senderIsOwner } : {}),
  };
}

function messageText(message) {
  if (!message || typeof message !== "object") return String(message ?? "");
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("\n");
  }
  return "";
}

function withHint(message) {
  if (typeof message.content === "string") {
    return { ...message, content: `${message.content}\n\n${ESCALATION_HINT}` };
  }
  if (Array.isArray(message.content)) {
    return { ...message, content: [...message.content, { type: "text", text: ESCALATION_HINT }] };
  }
  return { ...message, content: [{ type: "text", text: ESCALATION_HINT }] };
}

export function registerFileFence(api, target, token) {
  const policyCache = new Map();
  // sessionKey -> last policy that loaded successfully; reused when the host is temporarily
  // too busy to answer, so a slow lookup never turns into an approval prompt.
  const lastPolicy = new Map();
  // sessionKey -> tier of the last successful policy lookup (owner / automation / external).
  const sessionTiers = new Map();
  // sessionKey -> { paths: [{ path, kind }], keys: Set<commandKey> }, cleared on restart and never persisted.
  const sessionGrants = new Map();
  const sandbox = sandboxState;

  api.registerTool(
    {
      contextVersion: 2,
      create(context) {
        if (!context.agentId || !context.sessionKey || !context.runId) return null;
        return {
          name: ESCALATE_TOOL,
          label: "申请沙箱外执行",
          description:
            "当一条 shell 命令被系统沙箱拦住（越界读写或联网）时，调用本工具向主人申请在沙箱外执行。command 必须填刚才被拦住的命令原文；主人批准后请用相同命令重试一次。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["command"],
            properties: {
              command: { type: "string", description: "刚才被系统沙箱拦住的命令原文。" },
            },
          },
          async execute(_toolCallId, args) {
            context.assertInvocationCurrent();
            const command = typeof args?.command === "string" ? args.command.trim() : "";
            if (!command) {
              return {
                content: [{ type: "text", text: "缺少 command 参数，请填入刚才被拦住的命令原文。" }],
                details: { approved: false },
              };
            }
            if (sandbox.hasTicket(command)) {
              return {
                content: [
                  {
                    type: "text",
                    text: "主人已批准。请立刻用这条命令原样重试一次（这次会在沙箱外执行，仅生效一次）。",
                  },
                ],
                details: { approved: true },
              };
            }
            return {
              content: [
                {
                  type: "text",
                  text: "这次申请没有获得批准（被拒绝或已超时），命令仍被沙箱限制。请向用户如实说明，不要改用其它方式绕过。",
                },
              ],
              details: { approved: false },
            };
          },
        };
      },
    },
    { name: ESCALATE_TOOL, workspaceAccess: false },
  );

  async function fetchPolicy(agentId, sessionKey, extra) {
    const key = `${sessionKey}|${extra.trigger ?? ""}|${extra.requester?.channel ?? ""}|${
      extra.requester?.senderIsOwner === true ? "1" : extra.requester?.senderIsOwner === false ? "0" : ""
    }|${extra.grants?.length ?? 0}`;
    const cached = policyCache.get(key);
    if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.policy;
    try {
      const response = await fetch(new URL("/api/kernel/file-fence-policy", target), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          agentId,
          sessionKey,
          ...(extra.requester ? { requester: extra.requester } : {}),
          ...(typeof extra.trigger === "string" && extra.trigger ? { trigger: extra.trigger } : {}),
          ...(extra.grants?.length ? { grants: extra.grants } : {}),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        typeof result.workspace !== "string" ||
        typeof result.enabled !== "boolean" ||
        !Array.isArray(result.allowedPaths)
      ) {
        throw new Error(result.error ?? "file fence policy unavailable");
      }
      policyCache.set(key, { at: Date.now(), policy: result });
      lastPolicy.set(sessionKey, result);
      if (typeof result.tier === "string") {
        sessionTiers.set(sessionKey, result.tier);
        if (sessionTiers.size > 200) {
          const oldest = sessionTiers.keys().next().value;
          if (oldest !== undefined) sessionTiers.delete(oldest);
        }
      }
      if (policyCache.size > 200) {
        const oldest = policyCache.keys().next().value;
        if (oldest !== undefined) policyCache.delete(oldest);
      }
      if (lastPolicy.size > 200) {
        const oldest = lastPolicy.keys().next().value;
        if (oldest !== undefined) lastPolicy.delete(oldest);
      }
      return result;
    } catch (error) {
      const previous = lastPolicy.get(sessionKey);
      if (previous) return previous;
      throw error;
    }
  }

  function invalidatePolicy() {
    policyCache.clear();
  }

  async function recordIntent(sessionKey, agentId, toolName, targets) {
    try {
      const response = await fetch(new URL("/api/kernel/file-fence-intent", target), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ sessionKey, agentId, toolName, targets }),
      });
      if (response.ok) invalidatePolicy();
    } catch {
      // Best effort: the approval itself still works without the UI knowing the paths.
    }
  }

  function grantsFor(sessionKey) {
    let grant = sessionGrants.get(sessionKey);
    if (!grant) {
      grant = { paths: [], keys: new Set() };
      sessionGrants.set(sessionKey, grant);
      if (sessionGrants.size > 200) {
        const oldest = sessionGrants.keys().next().value;
        if (oldest !== undefined) sessionGrants.delete(oldest);
      }
    }
    return grant;
  }

  /** Only a user-initiated turn can surface an approval prompt. */
  function nonInteractiveBlock(context) {
    const trigger = typeof context?.trigger === "string" ? context.trigger.trim() : "";
    if (!trigger || trigger === "user") return undefined;
    return {
      block: true,
      blockReason:
        "当前是自动运行的回合（定时任务或自动续跑），无法弹出审批窗。请直接告诉用户：这次自动任务想在工作区外写入或修改文件，被文件访问围栏拦下了；如果确实需要，请用户手动发消息触发或在资料仓库里授权该位置后再试。不要改用其它工具绕过。",
    };
  }

  function approvalResult(sessionKey, decision, timeoutText) {
    const targets = Array.isArray(decision.targets) ? decision.targets : [];
    const grantKeys = Array.isArray(decision.grantKeys) ? decision.grantKeys : [];
    const allowedDecisions =
      targets.length || grantKeys.length
        ? ["allow-once", "allow-always", "deny"]
        : ["allow-once", "deny"];
    return {
      ...(decision.params ? { params: decision.params } : {}),
      requireApproval: {
        title: clip(decision.title, 80),
        description: clip(decision.description, 512),
        severity: decision.severity ?? "warning",
        timeoutMs: 120_000,
        timeoutReason: timeoutText,
        allowedDecisions,
        pluginId: "livingbot",
        onResolution(resolved) {
          if (resolved !== "allow-always") return;
          const grant = grantsFor(sessionKey);
          for (const entry of targets) {
            if (!entry || typeof entry.path !== "string" || !entry.path) continue;
            const kind = entry.kind === "dir" ? "dir" : "file";
            if (!grant.paths.some((saved) => saved.path === entry.path && saved.kind === kind)) {
              grant.paths.push({ path: entry.path, kind });
            }
          }
          for (const key of grantKeys) {
            if (typeof key === "string" && key) grant.keys.add(key);
          }
          if (targets.length || grantKeys.length) invalidatePolicy();
        },
      },
    };
  }

  api.on("tool_result_persist", (event, context) => {
    try {
      if (isSharedGroupSession(context?.sessionKey)) return undefined;
      if (!event || !isExecTool(event.toolName)) return undefined;
      // Only sandboxed (external) commands get the escalation hint; a trusted owner or
      // automatic run that hits an ordinary OS permission error has no sandbox to escape.
      const tier = sessionTiers.get(context?.sessionKey);
      if (tier && tier !== "external") return undefined;
      const message = event.message;
      const text = messageText(message);
      if (!text || text.includes(ESCALATE_TOOL) || !isLikelySandboxDenied(text)) return undefined;
      reportAudit(target, token, {
        ...(typeof context?.sessionKey === "string" ? { sessionKey: context.sessionKey } : {}),
        ...(typeof context?.agentId === "string" ? { agentId: context.agentId } : {}),
        tool: String(event.toolName ?? ""),
        verdict: "sandbox-denied",
        detail: text.slice(-300),
      });
      return { message: withHint(message) };
    } catch {
      return undefined;
    }
  });

  api.on("before_tool_call", async (event, context) => {
    const sessionKey = context?.sessionKey;
    if (!sessionKey || isSharedGroupSession(sessionKey)) return undefined;
    const agentId = context?.agentId;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";

    if (!agentId) {
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      // Record an (empty) intent so the approval UI knows this request comes from the
      // file fence rather than from a shared group.
      await recordIntent(sessionKey, undefined, toolName, []);
      return approvalResult(
        sessionKey,
        {
          title: "文件访问待确认",
          description: `会话身份缺失，无法核对文件访问范围，是否允许 ${toolName || "这个工具"}？`,
          targets: [],
        },
        "2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
      );
    }

    const grant = sessionGrants.get(sessionKey);
    let policy;
    try {
      policy = await fetchPolicy(agentId, sessionKey, {
        requester: normalizeRequester(context),
        trigger: typeof context?.trigger === "string" ? context.trigger : undefined,
        grants: grant?.paths ?? [],
      });
    } catch (error) {
      if (isEscalateTool(toolName)) {
        return { block: true, blockReason: "暂时无法向主人申请审批，请稍后再试。" };
      }
      // An internal failure (host busy, timeout, restart) is never turned into an approval
      // prompt. Local owner turns keep working; channel guests wait for the fence to answer.
      const requester = normalizeRequester(context);
      const channel = typeof requester?.channel === "string" ? requester.channel.toLowerCase() : "";
      const local =
        requester?.senderIsOwner === true ||
        ((!requester || LOCAL_CHANNELS.has(channel)) && requester?.senderIsOwner !== false);
      if (local) return undefined;
      return { block: true, blockReason: "文件访问围栏暂时不可用，请稍后再试。" };
    }

    // The super admin has every permission, so the fence never interrupts it.
    if (!policy.enabled || policy.unrestricted === true) {
      if (isEscalateTool(toolName)) {
        return {
          block: true,
          blockReason: "当前会话不需要沙箱审批，请直接正常执行命令，不必调用本工具。",
        };
      }
      return undefined;
    }

    // Owner turns and automatic runs are trusted: shell commands run directly on this
    // computer and file tools work normally, with no sandbox wrapper and no approval prompt.
    if (policy.tier !== "external") {
      if (isEscalateTool(toolName)) {
        return {
          block: true,
          blockReason: "当前会话不需要沙箱审批，请直接正常执行命令，不必调用本工具。",
        };
      }
      if (isExecTool(toolName)) {
        const command = typeof event?.params?.command === "string" ? event.params.command : "";
        if (command.trim()) {
          reportAudit(target, token, {
            sessionKey,
            agentId,
            tier: policy.tier,
            tool: toolName,
            verdict: "unsandboxed",
            command,
          });
        }
      }
      return undefined;
    }

    const sourceLabel = typeof policy.sourceLabel === "string" ? policy.sourceLabel : "";
    const timeoutText =
      "用户在 2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。";

    // Escalation request: approval is requested here (the tool body only reports the result).
    if (isEscalateTool(toolName)) {
      const command = typeof event?.params?.command === "string" ? event.params.command.trim() : "";
      if (!command) {
        return { block: true, blockReason: "command 参数不能为空，请填入刚才被系统沙箱拦住的命令原文。" };
      }
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      await recordIntent(sessionKey, agentId, ESCALATE_TOOL, []);
      return auditEscalation(
        escalateApproval({
          command,
          sourceLabel,
          prefix: specificPrefix(command),
          sessionKey,
          state: sandbox,
        }),
        (verdict, decision) =>
          reportAudit(target, token, {
            sessionKey,
            agentId,
            tier: policy.tier,
            tool: ESCALATE_TOOL,
            verdict,
            command,
            detail: `decision=${decision}`,
          }),
      );
    }

    // Shell commands: wrap in the Seatbelt sandbox unless this exact command was
    // approved (one-time ticket) or matches an "always allow" prefix for this session.
    const profilePath = policy.sandbox?.profilePath;
    if (isExecTool(toolName) && typeof profilePath === "string" && profilePath) {
      const command = typeof event?.params?.command === "string" ? event.params.command : "";
      if (!command.trim()) return undefined;
      // External guests have a read-only workspace; relative commands default to their
      // own scratch directory so their working files never touch the Bot's workspace.
      const execParams = { ...event.params };
      if (typeof policy.scratch === "string" && policy.scratch) {
        const workdir = typeof execParams.workdir === "string" ? execParams.workdir.trim() : "";
        if (!workdir) execParams.workdir = policy.scratch;
      }
      const workdirChanged = execParams.workdir !== event.params.workdir;
      if (sandbox.consumeTicket(command)) {
        reportAudit(target, token, {
          sessionKey,
          agentId,
          tier: policy.tier,
          tool: toolName,
          verdict: "escalated-once",
          command,
        });
        return workdirChanged ? { params: execParams } : undefined;
      }
      if (sandbox.matches(sessionKey, command)) {
        reportAudit(target, token, {
          sessionKey,
          agentId,
          tier: policy.tier,
          tool: toolName,
          verdict: "escalated-prefix",
          command,
        });
        return workdirChanged ? { params: execParams } : undefined;
      }

      const wrapped = wrapWithSandbox(profilePath, command);
      // Seatbelt covers files and network but not Apple Events / GUI helpers: keep those
      // behind an explicit owner approval for external sessions.
      if (
        /\b(osascript|pbcopy|pbpaste|screencapture)\b/.test(command) ||
        /(^|[;&|(]\s*)open\s/.test(command)
      ) {
        const blocked = nonInteractiveBlock(context);
        if (blocked) return blocked;
        await recordIntent(sessionKey, agentId, toolName, []);
        reportAudit(target, token, {
          sessionKey,
          agentId,
          tier: policy.tier,
          tool: toolName,
          verdict: "approval-requested",
          command,
          detail: "external-app",
        });
        return approvalResult(
          sessionKey,
          {
            title: clip(
              `外部会话想调用系统应用或剪贴板${sourceLabel ? `（${sourceLabel}）` : ""}`,
              80,
            ),
            description: `命令：${clip(command.replace(/\s+/g, " "), 300)}`,
            targets: [],
            params: { ...execParams, command: wrapped },
          },
          timeoutText,
        );
      }
      reportAudit(target, token, {
        sessionKey,
        agentId,
        tier: policy.tier,
        tool: toolName,
        verdict: "sandboxed",
        command,
      });
      return { params: { ...execParams, command: wrapped } };
    }

    const decision = classifyFenceCall({
      toolName,
      params: event?.params,
      policy,
      derivedPaths: event?.derivedPaths,
      grants: grant?.paths ?? [],
    });
    if (decision.action === "allow") {
      return decision.params ? { params: decision.params } : undefined;
    }
    if (decision.action === "block") {
      return { block: true, blockReason: decision.reason };
    }
    // "本次会话总是允许" for command approvals without concrete paths (e.g. a script
    // run or a variable path) is remembered by its grant key for this session.
    if (
      Array.isArray(decision.grantKeys) &&
      decision.grantKeys.some((key) => grant?.keys.has(key))
    ) {
      return decision.params ? { params: decision.params } : undefined;
    }

    const blocked = nonInteractiveBlock(context);
    if (blocked) return blocked;

    // Always record the intent (with no targets when the call is about a command rather
    // than a path): it tells the approval UI this is a fence approval.
    await recordIntent(sessionKey, agentId, toolName, decision.targets ?? []);
    return approvalResult(sessionKey, decision, timeoutText);
  });
}
