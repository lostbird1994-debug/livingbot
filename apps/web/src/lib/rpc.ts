import type { AppContract, ProductEvent } from "@livingbot/contracts";
import { displayIdentityEvent, displayIdentityResult } from "@livingbot/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { localConnection, localRpc, localThreadSubscription } from "./local-workbench";
import { i18n } from "./i18n";
import { identityLabels } from "./identity-display";

const SPACE_STORAGE_KEY = "livingbot:space-id";

type RpcClientContext = { spaceId?: string | null };

export function selectedSpaceId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function selectSpace(id: string): boolean {
  try {
    window.localStorage.setItem(SPACE_STORAGE_KEY, id);
    return true;
  } catch {
    try {
      // Write failed but the desired selection is already durable — treat as success.
      return window.localStorage.getItem(SPACE_STORAGE_KEY) === id;
    } catch {
      return false;
    }
  }
}

export function clearSpaceSelection(): void {
  try {
    window.localStorage.removeItem(SPACE_STORAGE_KEY);
  } catch {
    // Ignore storage failures on sign-out / reset paths.
  }
}

/** Adds `x-livingbot-space-id` when a space is selected. */
export function withSpaceHeaders(
  init?: HeadersInit,
  spaceId: string | null = selectedSpaceId(),
): Headers {
  const headers = new Headers(init);
  if (spaceId) headers.set("x-livingbot-space-id", spaceId);
  else headers.delete("x-livingbot-space-id");
  return headers;
}

const responseListeners = new Set<(response: Response) => void>();

/** Every API reply, for the build handshake; RPC callers still get their own result. */
export function onRpcResponse(listener: (response: Response) => void): () => void {
  responseListeners.add(listener);
  return () => {
    responseListeners.delete(listener);
  };
}

const link = new RPCLink<RpcClientContext>({
  url: () =>
    typeof window === "undefined" ? "http://127.0.0.1:5173/rpc" : `${window.location.origin}/rpc`,
  fetch: async (input, init, options) => {
    const request = new Request(input, init);
    const spaceId =
      options.context.spaceId === undefined ? selectedSpaceId() : options.context.spaceId;
    const procedure = new URL(request.url).pathname.replace(/^\/rpc\/?/, "");
    if (!procedure) throw new Error("无效的接口路径");
    // The desktop service is the only API: every procedure is answered by the local
    // service, and anything it does not implement fails with LOCAL_UNSUPPORTED.
    const url = new URL(request.url);
    const payload =
      request.method === "GET"
        ? (() => {
            const data = url.searchParams.get("data");
            return data ? (JSON.parse(data) as unknown) : undefined;
          })()
        : request.body
          ? await request.clone().json().catch(() => undefined)
          : undefined;
    let reply: Response;
    try {
      const output = await localRpc(
        procedure,
        (payload as { json?: unknown } | undefined)?.json ?? payload,
        spaceId,
      );
      reply = new Response(JSON.stringify({ json: output }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      reply = new Response(
        JSON.stringify({ json: { defined: false, code: "LOCAL_UNSUPPORTED", status: 501, message } }),
        { status: 501, headers: { "content-type": "application/json" } },
      );
    }
    for (const listener of responseListeners) listener(reply);
    return reply;
  },
});

/**
 * Kept as the single place a 401 is observed before callers react. The local
 * service is the only authority behind the app, so there is no hosted session to recheck.
 */
export function recheckSessionOnUnauthorized(status: number): void {
  void status;
}

export type RpcClient = ContractRouterClient<AppContract, RpcClientContext>;

const displayLink = {
  call: async (...args: Parameters<typeof link.call>) => {
    const [path, input, options] = args;
    // A task session's chat subscribes over the same local journal as the main chat;
    // there is no second transport to keep in sync.
    if (path.join("/") === "threads/subscribe") {
      const local = await localConnection().catch(() => null);
      if (local) {
        const controller = new AbortController();
        options?.signal?.addEventListener("abort", () => controller.abort(), { once: true });
        const events = localThreadSubscription(
          (input ?? {}) as Parameters<typeof localThreadSubscription>[0],
          controller.signal,
        );
        return (async function* () {
          for await (const event of events) {
            yield displayIdentityEvent(event, identityLabels());
          }
        })();
      }
    }
    const result = await link.call(path, input, options);
    if (path.join("/") === "threads/subscribe") {
      return (async function* () {
        for await (const event of result as AsyncIterable<ProductEvent>) {
          yield displayIdentityEvent(event, identityLabels());
        }
      })();
    }
    // Bootstrap can be prefetched before the locale catalog is ready. Its consumer projects it.
    return i18n.locale ? displayIdentityResult(path, result, identityLabels()) : result;
  },
};

export const rpc: RpcClient = createORPCClient(displayLink);

/** Keep late async follow-up requests in the shell's original auth boundary. */
export function createSpaceRpc(spaceId: string | null): typeof rpc {
  return createORPCClient({
    call: (path, input, options) =>
      displayLink.call(path, input, {
        ...options,
        // A call that names its own space (e.g. renaming another space's section) keeps it.
        context: {
          ...options.context,
          spaceId: options.context.spaceId === undefined ? spaceId : options.context.spaceId,
        },
      }),
  });
}

const spaceClients = new Map<string, RpcClient>();

/** Reuse a client for settings without changing the selected space. */
export function rpcForSpace(spaceId: string): RpcClient {
  let client = spaceClients.get(spaceId);
  if (!client) {
    client = createSpaceRpc(spaceId);
    spaceClients.set(spaceId, client);
  }
  return client;
}
