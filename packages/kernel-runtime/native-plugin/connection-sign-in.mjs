/**
 * Places an account sign-in card in the conversation. Signing in stops the
 * kernel, so it can only happen after this turn ends: the card is the place the
 * user presses, and the assistant never runs the native login itself.
 */
export function registerConnectionSignIn(api, target, token) {
  api.registerTool({
    contextVersion: 2,
    create(context) {
      if (context.agentId !== "system-super-admin" || !context.sessionKey || !context.runId) return null;
      return {
        name: "livingbot_sign_in_connection", label: "发起账号登录",
        description: "Place a sign-in card in this conversation for an EXISTING shared MCP connection that uses account sign-in (OAuth). Check the exact connection name against the latest abilities result first. The card appears in the chat; the user presses it after your reply, because signing in stops the assistant. After placing it, say in one or two sentences what pressing it does: the assistant pauses, the browser opens the provider's authorization page, and the assistant resumes when it finishes; if the browser does not complete on its own, the code from its address bar goes into the card. Never run openclaw commands, read authorization logs, ask for passwords or codes in chat, or tell the user to restart the gateway or quit the app.",
        parameters: {
          type: "object", additionalProperties: false, required: ["connection"],
          properties: { connection: { type: "string", minLength: 1, maxLength: 100 } },
        },
        async execute(toolCallId, args, signal) {
          signal?.throwIfAborted();
          context.assertInvocationCurrent();
          const response = await fetch(new URL("/api/kernel/connection-sign-in", target), {
            method: "POST", redirect: "error",
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({
              connection: args.connection, toolCallId,
              agentId: context.agentId, sessionKey: context.sessionKey, runId: context.runId,
            }),
          });
          const result = await response.json().catch(() => ({}));
          context.assertInvocationCurrent();
          if (!response.ok) throw new Error(result?.error ?? "登录卡片没有显示出来");
          const details = { status: "shown", connection: args.connection };
          return { content: [{ type: "text", text: JSON.stringify(details) }], details };
        },
      };
    },
  }, { name: "livingbot_sign_in_connection", workspaceAccess: false });
}
