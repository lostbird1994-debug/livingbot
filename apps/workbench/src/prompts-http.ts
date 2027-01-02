/**
 * 提示词库 HTTP 接口（全局一份，不跟 Bot 走）。
 *
 *   GET    /api/prompts              → { prompts }
 *   POST   /api/prompts              → 201 { prompt }          body / name 可省名
 *   PATCH  /api/prompts/:id          → { prompt }              body / name / pinned
 *   DELETE /api/prompts/:id          → { ok: true }
 *   POST   /api/prompts/:id/used     → { prompt }              使用次数 +1
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import {
  PromptInputError,
  cleanPromptName,
  countPromptUse,
  patchPrompt,
  readPromptBody,
  sortPrompts,
  type Prompt,
} from "../../../packages/workbench/src/prompts.ts";

export type PromptsHttpDeps = {
  store: WorkbenchStore;
  token: string;
  authenticate(request: IncomingMessage, token: string): void;
  input(request: IncomingMessage): Promise<Record<string, unknown>>;
  send(response: ServerResponse, status: number, value: unknown): void;
  fail(status: number, message: string, code?: string): Error;
};

export function createPromptsHttp(deps: PromptsHttpDeps) {
  const { store, authenticate, input, send, fail } = deps;

  const allPrompts = () => sortPrompts(store.list<Prompt>("prompts", -1));

  function findPrompt(id: string): Prompt {
    const prompt = store.get<Prompt>("prompts", id);
    if (!prompt) throw fail(404, "提示词不存在");
    return prompt;
  }

  /** Input errors become 400s with the user-facing message; everything else bubbles up. */
  async function readInput(request: IncomingMessage): Promise<Record<string, unknown>> {
    const payload = await input(request);
    return payload && typeof payload === "object" ? payload : {};
  }

  function guard<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof PromptInputError) throw fail(400, error.message);
      throw error;
    }
  }

  return async function promptsHttp(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<boolean> {
    const path = url.pathname;
    if (path !== "/api/prompts" && !path.startsWith("/api/prompts/")) return false;
    authenticate(request, deps.token);

    if (path === "/api/prompts") {
      if (method === "GET") {
        send(response, 200, { prompts: allPrompts() });
        return true;
      }
      if (method === "POST") {
        const payload = await readInput(request);
        const now = Date.now();
        const prompt = guard(() => {
          const body = readPromptBody(payload.body);
          const prompt: Prompt = {
            id: randomUUID(),
            name: cleanPromptName(payload.name, body),
            body,
            pinned: false,
            uses: 0,
            createdAt: now,
            updatedAt: now,
          };
          return store.put("prompts", prompt);
        });
        send(response, 201, { prompt });
        return true;
      }
    }

    const match = /^\/api\/prompts\/([^/]+)(?:\/(used))?$/.exec(path);
    if (match) {
      const id = decodeURIComponent(match[1]!);
      const action = match[2];
      if (method === "PATCH" && !action) {
        const payload = await readInput(request);
        const current = findPrompt(id);
        const prompt = guard(() =>
          store.put(
            "prompts",
            patchPrompt(current, { name: payload.name, body: payload.body, pinned: payload.pinned }, Date.now()),
          ),
        );
        send(response, 200, { prompt });
        return true;
      }
      if (method === "DELETE" && !action) {
        if (!store.remove("prompts", id)) throw fail(404, "提示词不存在");
        send(response, 200, { ok: true });
        return true;
      }
      if (method === "POST" && action === "used") {
        const prompt = store.put("prompts", countPromptUse(findPrompt(id), Date.now()));
        send(response, 200, { prompt });
        return true;
      }
    }

    throw fail(404, "Not found");
  };
}
