/**
 * Lets the owner bind their own chat account once, from the chat itself.
 *
 * The desktop channel card shows a short-lived code; the owner sends `/bindowner <code>` from
 * their own account. The workbench records that account as the owner (kernel owner list plus a
 * local decision) and everyone else stays an external guest without being interrupted.
 */
export function registerChannelOwnerBind(api, target, token) {
  api.registerCommand({
    name: "bindowner",
    description: "把当前聊天账号绑定为 Bot 的主人（发送电脑端显示的 6 位绑定码）。",
    acceptsArgs: true,
    requireAuth: false,
    handler: async (ctx) => {
      const channel = typeof ctx?.channel === "string" ? ctx.channel.trim() : "";
      const senderId = typeof ctx?.senderId === "string" ? ctx.senderId.trim() : "";
      const code = typeof ctx?.args === "string" ? ctx.args.trim() : "";
      if (!channel || !senderId) {
        return { text: "无法识别当前聊天账号，请在私聊里发送绑定码。" };
      }
      if (!code) return { text: "请带上电脑端显示的 6 位绑定码，例如：/bindowner 123456" };
      try {
        const response = await fetch(new URL("/api/kernel/channel-owner-bind", target), {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ channel, senderId, code }),
        });
        if (!response.ok) return { text: "绑定失败，请在电脑端重新获取绑定码。" };
        const result = await response.json().catch(() => ({}));
        if (result?.ok) return { text: "已绑定：以后这个账号按主人身份处理。" };
        return {
          text:
            typeof result?.error === "string" && result.error
              ? result.error
              : "绑定失败，请在电脑端重新获取绑定码。",
        };
      } catch {
        return { text: "无法连接本机 LivingBot，请确认电脑端正在运行后重试。" };
      }
    },
  });
}
