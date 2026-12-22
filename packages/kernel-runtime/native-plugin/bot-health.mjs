// Native lifecycle/authority and the existing authenticated loopback tool bridge.
export function registerBotHealth(api, target, token) {
  const call = async (path, context, args = {}, signal) => {
    const response = await fetch(new URL(path, target), {
      method: "POST",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(60000)])
        : AbortSignal.timeout(60000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        ...args,
        agentId: context.agentId,
        sessionKey: context.sessionKey,
        runId: context.runId,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Bot 体检暂不可用");
    return result;
  };
  api.registerTool(
    {
      contextVersion: 2,
      create(context) {
        if (!context.agentId || !context.sessionKey || !context.runId) return null;
        return {
          name: "livingbot_health_check",
          label: "Bot 体检",
          description:
            "Read your loaded context, workspace files, tasks and exclusive skills, write a text file while keeping a verified backup, and move one workspace file to the macOS Trash. write_file and trash_file need the digest from read_file or file_info, or absent for a new file; write_file returns the full text before and after, trash_file returns the Trash recovery path. Relative paths use your workspace.",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["operation"],
            properties: {
              operation: {
                type: "string",
                enum: [
                  "context",
                  "list_files",
                  "read_file",
                  "file_info",
                  "tasks",
                  "skills",
                  "read_skill",
                  "write_file",
                  "trash_file",
                ],
              },
              path: { type: "string" },
              skillKey: { type: "string" },
              digest: { type: "string" },
              content: { type: "string" },
            },
          },
          async execute(_toolCallId, args, signal) {
            context.assertInvocationCurrent();
            const result = await call("/api/kernel/bot-health", context, args, signal);
            context.assertInvocationCurrent();
            return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
          },
        };
      },
    },
    { name: "livingbot_health_check", workspaceAccess: false },
  );
}
