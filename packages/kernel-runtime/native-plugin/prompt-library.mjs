/**
 * 提示词库：让私聊里的 Bot 在用户明确要求时查看、新建、修改、删除用户收藏的提示词。
 *
 * 工具只在 Bot 的私聊会话里出现（与 livingbot_scratchpad 同一口径），群聊与共享群拿不到；
 * 真正的权限判定在后端 /api/kernel/prompts 再做一次。修改和删除在真正执行前由
 * before_tool_call 拦下，弹宿主现有的确认卡，只给「允许一次 / 拒绝」。
 */
export const PROMPT_TOOL = "livingbot_prompts";
const APPROVAL_TIMEOUT_MS = 120_000;

function record(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function clip(value, limit) {
  const text = String(value ?? "").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * 只认真正要执行的那次工具调用。
 *
 * 内核把原生工具挂在 dispatch_action 后面转发；如果连外层 dispatch_action 也拦一次，
 * 一次修改会连着弹两张确认卡（外层的通过后才轮到内层，内层再等一次）。内层调用一定会
 * 再经过这个钩子，所以只在这里确认一次就够。
 */
function namedCall(event) {
  const toolName = typeof event?.toolName === "string" ? event.toolName : "";
  if (toolName === PROMPT_TOOL || toolName.endsWith(`:${PROMPT_TOOL}`)) {
    return record(event?.params) ?? {};
  }
  return undefined;
}

export function registerPromptLibrary(api, target, token) {
  api.registerTool(
    {
      contextVersion: 2,
      create(context) {
        if (!context.agentId || !context.sessionKey || !context.runId) return null;
        // 与待办工具一致：只在这个 Bot 的私聊会话里出现。
        if (!/^agent:[^:]+:explicit:livingbot-[a-zA-Z0-9-]+$/.test(context.sessionKey)) return null;
        return {
          name: PROMPT_TOOL,
          label: "管理提示词库",
          description:
            "管理用户的提示词库——用户收藏的常用提问片段，全局一份，用户在任意界面按 ⌥⌘P（Windows 为 Ctrl+Alt+P）呼出面板取用。只在用户明确要求时才调用：用户让你把某段内容存成提示词、查找提示词、修改或删除某条提示词；不要主动保存，也不要自己猜着改。operation：list 查看和搜索（query 可选，按标题和正文匹配，只返回摘要）；get 读取某条全文（promptId）；create 新建（body 必填，name 可省，pinned 可选）；update 修改标题、正文或置顶（promptId 加要改的字段）；delete 删除（promptId）。新建直接成功；修改和删除会先弹确认卡给用户，用户拒绝就没有改动，照实告诉用户。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["operation"],
            properties: {
              operation: {
                type: "string",
                enum: ["list", "get", "create", "update", "delete"],
              },
              promptId: { type: "string", description: "get/update/delete 时要操作的提示词 id，先用 list 找到。" },
              query: { type: "string", maxLength: 100, description: "list 时按关键词筛选标题和正文。" },
              name: { type: "string", maxLength: 60, description: "提示词标题，不填则由正文自动起名。" },
              body: { type: "string", maxLength: 20_000, description: "提示词正文，create 时必填。" },
              pinned: { type: "boolean", description: "是否置顶。" },
            },
          },
          async execute(toolCallId, args, signal) {
            context.assertInvocationCurrent();
            const response = await fetch(new URL("/api/kernel/prompts", target), {
              method: "POST",
              redirect: "error",
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
                : AbortSignal.timeout(15_000),
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify({
                ...args,
                toolCallId,
                agentId: context.agentId,
                sessionKey: context.sessionKey,
                runId: context.runId,
              }),
            });
            const result = await response.json().catch(() => ({}));
            context.assertInvocationCurrent();
            if (!response.ok) throw new Error(result.error ?? "提示词库操作失败");
            return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
          },
        };
      },
    },
    { name: PROMPT_TOOL, workspaceAccess: false },
  );

  async function readPrompt(context, promptId) {
    const response = await fetch(new URL("/api/kernel/prompts", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        operation: "get",
        promptId,
        agentId: context?.agentId,
        sessionKey: context?.sessionKey,
        runId: context?.runId,
      }),
    });
    const result = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, prompt: result.prompt, error: result.error };
  }

  api.on("before_tool_call", async (event, context) => {
    const params = namedCall(event);
    if (!params) return undefined;
    const operation = params.operation;
    if (operation !== "update" && operation !== "delete") return undefined;

    const trigger = typeof context?.trigger === "string" ? context.trigger.trim() : "";
    if (trigger && trigger !== "user") {
      return {
        block: true,
        blockReason:
          "这一轮不是用户发起的，无法弹出确认卡。修改或删除提示词需要用户在私聊里确认，请直接告诉用户：请亲自发消息再让我改或删。",
      };
    }

    const promptId = typeof params.promptId === "string" ? params.promptId : "";
    if (!promptId) {
      return { block: true, blockReason: "缺少 promptId，请先用 list 找到要操作的提示词。" };
    }
    let found;
    try {
      found = await readPrompt(context, promptId);
    } catch (error) {
      return {
        block: true,
        blockReason: `无法读取提示词库（${String(error?.message ?? error)}），本次操作没有执行，请告诉用户稍后再试。`,
      };
    }
    if (!found.ok || !found.prompt) {
      return {
        block: true,
        blockReason: found.error ?? "提示词不存在，可能已经被删除；请先用 list 查看最新列表。",
      };
    }
    const current = found.prompt;
    const name = clip(current.name, 24);

    if (operation === "delete") {
      return {
        requireApproval: {
          title: clip(`删除提示词《${name}》`, 80),
          description: clip(
            `Bot 想从提示词库删除这条提示词：\n《${current.name}》\n${clip(current.body, 200)}\n删除后无法恢复。`,
            512,
          ),
          severity: "warning",
          timeoutMs: APPROVAL_TIMEOUT_MS,
          timeoutReason: "超时未确认，本次删除已取消，提示词没有改动。",
          allowedDecisions: ["allow-once", "deny"],
        },
      };
    }

    const changes = [];
    if (params.name !== undefined && params.name !== current.name) {
      changes.push(`标题：「${current.name}」→「${clip(params.name, 40)}」`);
    }
    if (params.pinned !== undefined && params.pinned !== current.pinned) {
      changes.push(`置顶：${params.pinned ? "是" : "否"}`);
    }
    if (params.body !== undefined && params.body !== current.body) {
      changes.push(`正文改为：\n${clip(params.body, 180)}`);
    }
    if (!changes.length) {
      return { block: true, blockReason: "没有给出任何要改的字段（name、body 或 pinned），无需修改。" };
    }
    return {
      requireApproval: {
        title: clip(`修改提示词《${name}》`, 80),
        description: clip(`Bot 想修改提示词库里的《${current.name}》：\n${changes.join("\n")}`, 512),
        severity: "warning",
        timeoutMs: APPROVAL_TIMEOUT_MS,
        timeoutReason: "超时未确认，本次修改已取消，提示词没有改动。",
        allowedDecisions: ["allow-once", "deny"],
      },
    };
  });
}
