/**
 * 让私聊里的 Bot 通过工具管理提示词库（全局一份）。
 *
 *   POST /api/kernel/prompts   { operation, agentId, sessionKey, runId, ... }
 *     list    { query? }            → { prompts: [{ id, name, pinned, uses, updatedAt, preview }] }
 *     get     { promptId }          → { prompt }
 *     create  { body, name?, pinned? } → { prompt }
 *     update  { promptId, name?, body?, pinned? } → { prompt }
 *     delete  { promptId }          → { ok: true }
 *
 * 只对某个 Bot 的私聊开放：群聊、共享群、语音通话的会话都不认。
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { Bot, Conversation } from "../../../packages/workbench/src/contracts.ts";
import {
  PromptInputError,
  cleanPromptName,
  patchPrompt,
  readPromptBody,
  sortPrompts,
  type Prompt,
} from "../../../packages/workbench/src/prompts.ts";

export type PromptsKernelHttpDeps = {
  store: WorkbenchStore;
  token: string | undefined;
  authenticate(request: IncomingMessage, token: string): void;
  input(request: IncomingMessage): Promise<Record<string, unknown>>;
  send(response: ServerResponse, status: number, value: unknown): void;
  fail(status: number, message: string, code?: string): Error;
};

const PRIVATE_SESSION = /^agent:[^:]+:explicit:livingbot-([a-zA-Z0-9-]+)$/;

function preview(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

export function createPromptsKernelHttp(deps: PromptsKernelHttpDeps) {
  const { store, authenticate, input, send, fail } = deps;

  const findPrompt = (id: string): Prompt => {
    const prompt = store.get<Prompt>("prompts", id);
    if (!prompt) throw fail(404, "提示词不存在");
    return prompt;
  };

  /** 与待办工具同一条口径：只有某个 Bot 自己的私聊会话能管理提示词库。 */
  function requirePrivateBot(agentId: string, sessionKey: string): Bot {
    const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
    const match = PRIVATE_SESSION.exec(sessionKey);
    const conversation = match ? store.get<Conversation>("conversations", match[1]!) : undefined;
    if (!bot || conversation?.kind !== "private" || !conversation.botIds.includes(bot.id))
      throw fail(403, "提示词库只能在 Bot 的私聊里管理");
    return bot;
  }

  function guard<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof PromptInputError) throw fail(400, error.message);
      throw error;
    }
  }

  return async function promptsKernelHttp(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<boolean> {
    if (url.pathname !== "/api/kernel/prompts") return false;
    if (!deps.token) throw fail(404, "Prompt library tools are unavailable");
    if (method !== "POST") throw fail(404, "Not found");
    authenticate(request, deps.token);

    const payload = await input(request);
    const agentId = typeof payload.agentId === "string" ? payload.agentId : "";
    const sessionKey = typeof payload.sessionKey === "string" ? payload.sessionKey : "";
    requirePrivateBot(agentId, sessionKey);

    const operation = typeof payload.operation === "string" ? payload.operation : "";
    const allPrompts = () => sortPrompts(store.list<Prompt>("prompts", -1));

    if (operation === "list") {
      const query = typeof payload.query === "string" ? payload.query.trim().toLowerCase() : "";
      const prompts = allPrompts()
        .filter(
          (prompt) =>
            !query ||
            prompt.name.toLowerCase().includes(query) ||
            prompt.body.toLowerCase().includes(query),
        )
        .map((prompt) => ({
          id: prompt.id,
          name: prompt.name,
          pinned: prompt.pinned,
          uses: prompt.uses,
          updatedAt: prompt.updatedAt,
          preview: preview(prompt.body),
        }));
      send(response, 200, { prompts });
      return true;
    }

    if (operation === "get") {
      const promptId = typeof payload.promptId === "string" ? payload.promptId : "";
      if (!promptId) throw fail(400, "Missing promptId");
      send(response, 200, { prompt: findPrompt(promptId) });
      return true;
    }

    if (operation === "create") {
      const now = Date.now();
      const prompt = guard(() => {
        const body = readPromptBody(payload.body);
        if (payload.pinned !== undefined && typeof payload.pinned !== "boolean")
          throw new PromptInputError("置顶状态格式不对");
        const created: Prompt = {
          id: randomUUID(),
          name: cleanPromptName(payload.name, body),
          body,
          pinned: payload.pinned === true,
          uses: 0,
          createdAt: now,
          updatedAt: now,
        };
        return store.put("prompts", created);
      });
      send(response, 201, { prompt });
      return true;
    }

    if (operation === "update") {
      const promptId = typeof payload.promptId === "string" ? payload.promptId : "";
      if (!promptId) throw fail(400, "Missing promptId");
      const current = findPrompt(promptId);
      const prompt = guard(() =>
        store.put(
          "prompts",
          patchPrompt(
            current,
            { name: payload.name, body: payload.body, pinned: payload.pinned },
            Date.now(),
          ),
        ),
      );
      send(response, 200, { prompt });
      return true;
    }

    if (operation === "delete") {
      const promptId = typeof payload.promptId === "string" ? payload.promptId : "";
      if (!promptId) throw fail(400, "Missing promptId");
      if (!store.remove("prompts", promptId)) throw fail(404, "提示词不存在");
      send(response, 200, { ok: true });
      return true;
    }

    throw fail(400, "Unknown prompt operation");
  };
}
