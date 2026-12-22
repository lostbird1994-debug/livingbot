/**
 * Guest agents of a shared group (remote collaboration) only ever see one tool:
 * `livingbot_group_files`, which can list and read the host's read-only folders
 * and write new files into the group's outbox. Everything is enforced again on
 * the host (`RemoteGroups.guestTool`); this plugin is only the typed bridge.
 */
const SHARED_SESSION =
  /^agent:sg[a-f0-9]{16}:livingbot:shared:[a-zA-Z0-9-]+:[a-zA-Z0-9-]+:e\d+$/;

const TOOL_NAME = "livingbot_group_files";

export function isSharedGroupSession(sessionKey) {
  return typeof sessionKey === "string" && SHARED_SESSION.test(sessionKey);
}

function namesGroupTool(params) {
  const candidate =
    typeof params?.id === "string"
      ? params.id
      : typeof params?.name === "string"
        ? params.name
        : "";
  return candidate === TOOL_NAME || candidate.endsWith(`:${TOOL_NAME}`) || candidate.includes(TOOL_NAME);
}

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
            "唯一可用的工具。operation=list 查看目录（path 省略则列出 read/0… 与 outbox）；operation=read 读取只读资料区或输出区的文本文件（path 例如 read/0/报价单.md）；operation=write 把新文件写入输出区并发到群里（path 例如 outbox/报告.md，content 是完整文件内容）。只读资料区不能修改；不能访问其它路径。",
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

  api.on("before_tool_call", async (event, context) => {
    const sessionKey = context?.sessionKey;
    if (!isSharedGroupSession(sessionKey)) return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (toolName === TOOL_NAME || toolName.endsWith(`:${TOOL_NAME}`)) return undefined;
    // OpenClaw may hide plugin tools behind its tool-search surface; allow the
    // read-only discovery helpers, and only let the dispatcher reach our tool.
    if (toolName === "tool_search" || toolName === "tool_describe") return undefined;
    if (toolName === "dispatch_action" && namesGroupTool(event?.params)) return undefined;
    try {
      await fetch(new URL("/api/kernel/shared-group-denied", target), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          sessionKey,
          toolName,
          reason: "共享群只允许 livingbot_group_files",
        }),
      });
    } catch {
      // Audit is best effort; the block itself never depends on the network.
    }
    return { block: true, blockReason: "共享群只允许使用 livingbot_group_files 工具。" };
  });
}
