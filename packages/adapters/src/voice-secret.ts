/**
 * Connection secret for hosted voice providers.
 *
 * A provider normally needs only its API key and speaks to a fixed vendor address. When the
 * user sets a custom Base URL (a proxy, another region, a self-hosted gateway) the stored
 * secret carries both: the adapters receive `apiKey` exactly as before, and read the key and
 * address back through `parseVoiceConnection`. With no Base URL the stored value is the
 * plain key, so existing credentials keep working unchanged.
 */
export type VoiceConnection = { apiKey: string; baseUrl?: string };

const MARK = "livingbot-voice-connection";

export function normalizeVoiceBaseUrl(
  value: string | undefined,
  options: { webSocket?: boolean } = {},
): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.length > 300) throw new Error("Base URL 过长");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(
      options.webSocket
        ? "请输入有效的 Base URL（以 http(s):// 或 ws(s):// 开头）"
        : "请输入有效的 Base URL（以 http:// 或 https:// 开头）",
    );
  }
  const allowed = options.webSocket
    ? ["http:", "https:", "ws:", "wss:"]
    : ["http:", "https:"];
  if (!allowed.includes(url.protocol)) {
    throw new Error(
      options.webSocket
        ? "Base URL 只支持 http(s):// 或 ws(s):// 地址"
        : "Base URL 只支持 http:// 或 https:// 开头",
    );
  }
  if (url.username || url.password) throw new Error("Base URL 不要包含账号或密码");
  return trimmed.replace(/\/+$/, "");
}

export function serializeVoiceConnection(
  apiKey: string,
  baseUrl?: string,
  options: { webSocket?: boolean } = {},
): string {
  const address = normalizeVoiceBaseUrl(baseUrl, options);
  const key = apiKey.trim();
  if (!address) return key;
  return JSON.stringify({ [MARK]: 1, apiKey: key, baseUrl: address });
}

export function parseVoiceConnection(secret: string): VoiceConnection {
  const text = (secret ?? "").trim();
  if (text.startsWith("{")) {
    try {
      const value = JSON.parse(text) as Record<string, unknown>;
      if (value[MARK] === 1 && typeof value.apiKey === "string") {
        return {
          apiKey: value.apiKey,
          baseUrl: typeof value.baseUrl === "string" && value.baseUrl ? value.baseUrl : undefined,
        };
      }
    } catch {
      // Not our envelope: treat it as a plain key.
    }
  }
  return { apiKey: text };
}

/** The Base URL a connection points at, or the vendor default when none was set. */
export function voiceApiBase(secret: string, fallback: string): string {
  return parseVoiceConnection(secret).baseUrl || fallback;
}

/**
 * A WebSocket endpoint derived from a service address. Accepts an already-complete ws(s) URL,
 * or an http(s) origin whose path is replaced with `path`.
 */
export function voiceSocketUrl(secret: string, path: string, fallback = ""): string {
  const base = parseVoiceConnection(secret).baseUrl || fallback;
  if (!base) return fallback;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return fallback;
  }
  if (url.protocol === "ws:" || url.protocol === "wss:") {
    const known = url.pathname && url.pathname !== "/";
    return known ? base : `${url.protocol}//${url.host}${path}`;
  }
  const scheme = url.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${url.host}${path}`;
}
