import { createHash } from "node:crypto";
import type { ServiceConnections } from "../../kernel-runtime/src/connections.ts";
import { serviceName } from "../../kernel-runtime/src/connections.ts";
import type { NativeAuthority } from "./authority.ts";
import { nativeTask } from "./authority.ts";
import type { Interaction } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";

/**
 * Places one account sign-in card in the conversation. The sign-in itself is a
 * user action: it stops the kernel, so it cannot run inside the turn that asks
 * for it. The card therefore outlives the turn and starts the native flow only
 * when the user presses it.
 */
export class ConnectionSignIn {
  private readonly store: WorkbenchStore;
  private readonly connections: ServiceConnections;
  private readonly generation: () => number;
  constructor(store: WorkbenchStore, connections: ServiceConnections, generation: () => number) {
    this.store = store;
    this.connections = connections;
    this.generation = generation;
  }

  async request(
    authority: NativeAuthority,
    input: Record<string, unknown>,
  ): Promise<{ id: string; status: string }> {
    const { bot, task } = nativeTask(this.store, authority);
    if (bot.agentId !== SUPER_ADMIN_AGENT_ID || bot.archivedAt || task.routine) {
      throw new Error("只有用户会话中的超级管理员可以发起连接登录");
    }
    const name = serviceName(input.connection);
    const toolCallId = input.toolCallId;
    if (typeof toolCallId !== "string" || !toolCallId || toolCallId.length > 256) {
      throw new Error("登录请求格式不正确");
    }
    const connection = (await this.connections.list()).find((item) => item.name === name);
    // Recheck after I/O: a cancelled tool cannot leave a sign-in card behind.
    nativeTask(this.store, authority);
    if (!connection) throw new Error("找不到这个连接，请刷新连接列表");
    if (connection.auth !== "oauth") throw new Error("这个连接不使用账号登录，请改为配置凭证");
    const id = `signin:${createHash("sha256")
      .update(JSON.stringify([authority.runId, toolCallId]))
      .digest("hex")}`;
    const existing = this.store.get<Interaction>("interactions", id);
    if (existing) {
      if (existing.signIn?.name !== name) throw new Error("登录请求标识冲突");
      return { id, status: existing.status };
    }
    const now = Date.now();
    // The task keeps running: the user signs in after the reply, when the kernel
    // is idle and can be stopped for the native login.
    this.store.put<Interaction>("interactions", {
      id,
      engineId: id,
      kind: "question",
      ...authority,
      taskId: task.id,
      conversationId: task.conversationId,
      generation: this.generation(),
      title: `登录 ${name}`,
      signIn: { name },
      questions: [],
      decisions: [],
      status: "pending",
      createdAt: now,
      expiresAt: now + 24 * 60 * 60_000,
    });
    return { id, status: "pending" };
  }
}
