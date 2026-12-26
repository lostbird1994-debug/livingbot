/** A Feishu app already connected to a Bot through the channel connector. */
export type ConnectedFeishuApp = {
  botId: string;
  botName: string;
  appId: string;
  appSecret: string;
};

export type FeishuBotApp = {
  botId: string;
  botName: string;
  appId: string;
};

/** The account id a Bot's own channel account uses; same rule as the channel connector. */
export function feishuBotAccountId(botId: string): string {
  return `bot-${botId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 10)
    .toLowerCase()}`;
}

/**
 * Feishu apps a Bot already connected via Bot settings → 渠道: read the kernel config
 * (`channels.feishu.accounts`) and tie each account to the Bot that owns it, either through
 * the configured binding's `agentId` or the Bot's own account id.
 */
export function connectedFeishuApps(
  config: unknown,
  bots: Array<{ id: string; name: string; agentId?: string }>,
): ConnectedFeishuApp[] {
  const root = (config && typeof config === "object" ? config : {}) as Record<string, any>;
  const accounts = root.channels?.feishu?.accounts;
  if (!accounts || typeof accounts !== "object") return [];
  const bindings: any[] = Array.isArray(root.bindings) ? root.bindings : [];
  const agentByAccount = new Map<string, string>();
  for (const binding of bindings) {
    const accountId = binding?.match?.accountId;
    const agentId = binding?.agentId;
    if (
      binding?.match?.channel === "feishu" &&
      typeof accountId === "string" &&
      typeof agentId === "string" &&
      !agentByAccount.has(accountId)
    ) {
      agentByAccount.set(accountId, agentId);
    }
  }
  const apps: ConnectedFeishuApp[] = [];
  for (const [accountId, account] of Object.entries(accounts as Record<string, any>)) {
    if (!account || typeof account !== "object" || account.enabled === false) continue;
    const appId = typeof account.appId === "string" ? account.appId.trim() : "";
    const appSecret = typeof account.appSecret === "string" ? account.appSecret.trim() : "";
    if (!appId || !appSecret) continue;
    const agentId = agentByAccount.get(accountId);
    const bot =
      (agentId ? bots.find((entry) => entry.agentId === agentId) : undefined) ??
      bots.find((entry) => feishuBotAccountId(entry.id) === accountId);
    if (!bot) continue;
    apps.push({ botId: bot.id, botName: bot.name, appId, appSecret });
  }
  return apps;
}
