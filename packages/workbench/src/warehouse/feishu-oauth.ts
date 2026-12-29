import { createHash, randomBytes } from "node:crypto";

/** 飞书用户身份授权页（国内版）。 */
export const FEISHU_OAUTH_AUTHORIZE_URL =
  "https://accounts.feishu.cn/open-apis/authen/v1/authorize";

/**
 * 换取/刷新 user_access_token 的端点（v2）。
 * 飞书 v3 端点（https://accounts.feishu.cn/oauth/v3/token）目前对合法的 S256 PKCE 会稳定返回
 * 20049「PKCE code challenge failed」，官方文档注明使用 PKCE 时要搭配 v2 端点换取 token；
 * refresh_token 也只在自己的签发端点有效，所以换取与刷新必须成对使用 v2。
 */
export const FEISHU_OAUTH_TOKEN_URL = "https://open.feishu.cn/open-apis/authen/v2/oauth/token";

/** 读取用户本人信息（姓名）用；只用于展示「已连接为 张三」。 */
export const FEISHU_USER_INFO_URL = "https://open.feishu.cn/open-apis/authen/v1/user_info";

/** 只读 scope：文档、知识库、多维表格、云空间，外加 offline_access 换 refresh_token。 */
export const FEISHU_OAUTH_SCOPES = [
  "docx:document:readonly",
  "wiki:wiki:readonly",
  "bitable:app:readonly",
  "drive:drive:readonly",
  "offline_access",
] as const;

export type FeishuOAuthClient = { appId: string; appSecret: string };

export type FeishuOAuthTokens = {
  accessToken: string;
  refreshToken: string;
  /** 秒；以飞书响应为准，不假设固定为 7200。 */
  expiresIn: number;
  refreshExpiresIn?: number;
  scope?: string;
};

export type FeishuOAuthUserInfo = { name?: string; openId?: string; avatarUrl?: string };

const OAUTH_ERROR_TEXT: Record<number, string> = {
  20001: "飞书授权请求缺少参数",
  20002: "飞书应用凭证校验失败，请检查 App ID 和 App Secret",
  20003: "飞书授权码无效或已经用过，请重新连接我的飞书",
  20004: "飞书授权码已过期，请重新连接我的飞书",
  20008: "这个飞书账号不存在或已停用",
  20009: "应用还没有安装到你的飞书组织",
  20010: "你的飞书账号没有使用这个应用的权限",
  20024: "授权使用的应用和发起授权的应用不一致",
  20026: "飞书刷新凭证已失效，请重新连接",
  20036: "飞书不支持这种授权方式",
  20037: "飞书登录已过期，请重新连接",
  20048: "飞书应用不存在，请检查 App ID",
  20049: "飞书授权校验失败，请重新连接我的飞书",
  20050: "飞书服务暂时出错，稍后再试",
  20063: "飞书授权请求格式不对",
  20071: "飞书授权回调地址不匹配，请检查应用的重定向 URL 配置",
};

export function describeFeishuOAuthError(code: number, fallback?: string): string {
  const known = OAUTH_ERROR_TEXT[code];
  if (known) return known;
  if (fallback) return `飞书授权失败（${code}）：${fallback}`;
  return `飞书授权失败（${code}）`;
}

export class FeishuOAuthError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** 一次性 state；与回调里的 state 精确比对。 */
export function createOAuthState(): string {
  return randomBytes(16).toString("hex");
}

/** PKCE（S256）：authorize 带 code_challenge，换 token 带 code_verifier。 */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes?: readonly string[];
  codeChallenge?: string;
  prompt?: string;
}): string {
  const pairs: Array<[string, string]> = [
    ["client_id", input.clientId],
    ["redirect_uri", input.redirectUri],
    ["response_type", "code"],
    ["scope", (input.scopes ?? FEISHU_OAUTH_SCOPES).join(" ")],
    ["state", input.state],
  ];
  if (input.codeChallenge) {
    pairs.push(["code_challenge", input.codeChallenge], ["code_challenge_method", "S256"]);
  }
  if (input.prompt) pairs.push(["prompt", input.prompt]);
  const query = pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  return `${FEISHU_OAUTH_AUTHORIZE_URL}?${query}`;
}

type TokenResponsePayload = {
  code?: number;
  msg?: string;
  error?: string;
  error_description?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_expires_in?: number;
  refresh_token_expires_in?: number;
  scope?: string;
  data?: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_expires_in?: number;
    refresh_token_expires_in?: number;
    scope?: string;
  };
};

async function postToken(
  url: string,
  body: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<FeishuOAuthTokens> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("连不上飞书授权服务，请检查网络后再试");
  }
  const payload = (await response.json().catch(() => ({}))) as TokenResponsePayload;
  const source = payload.data?.access_token ? payload.data : payload;
  const numeric = typeof payload.code === "number" ? payload.code : undefined;
  const failed = !response.ok || (numeric !== undefined && numeric !== 0) || !source?.access_token;
  if (failed) {
    const detail = payload.error_description ?? payload.msg ?? payload.error;
    if (numeric !== undefined && numeric !== 0) {
      throw new FeishuOAuthError(numeric, describeFeishuOAuthError(numeric, detail));
    }
    if (detail) {
      // OAuth-style failures put the reason in `error` (e.g. invalid_grant) and a sentence
      // in `error_description`; inspect both so a dead refresh token maps to 20026.
      if (/invalid_grant/i.test(`${payload.error ?? ""} ${detail}`)) {
        throw new FeishuOAuthError(20026, describeFeishuOAuthError(20026));
      }
      throw new FeishuOAuthError(-1, `飞书授权没有通过：${detail}`);
    }
    throw new FeishuOAuthError(-1, "飞书授权没有通过，请重新连接我的飞书");
  }
  if (!source.access_token) {
    throw new FeishuOAuthError(-1, "飞书授权没有返回登录凭证");
  }
  const refreshExpiresIn = source.refresh_expires_in ?? source.refresh_token_expires_in;
  return {
    accessToken: source.access_token,
    refreshToken: source.refresh_token ?? "",
    expiresIn:
      typeof source.expires_in === "number" &&
      Number.isFinite(source.expires_in) &&
      source.expires_in > 0
        ? source.expires_in
        : 7200,
    ...(typeof refreshExpiresIn === "number" && Number.isFinite(refreshExpiresIn)
      ? { refreshExpiresIn }
      : {}),
    ...(typeof source.scope === "string" ? { scope: source.scope } : {}),
  };
}

/** 授权码换用户 token（含 refresh_token 轮换）。 */
export function exchangeAuthorizationCode(
  client: FeishuOAuthClient,
  input: { code: string; redirectUri: string; codeVerifier?: string },
  fetchImpl: typeof fetch = fetch,
  tokenUrl: string = FEISHU_OAUTH_TOKEN_URL,
): Promise<FeishuOAuthTokens> {
  return postToken(
    tokenUrl,
    {
      grant_type: "authorization_code",
      client_id: client.appId,
      client_secret: client.appSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
      ...(input.codeVerifier ? { code_verifier: input.codeVerifier } : {}),
    },
    fetchImpl,
  );
}

/** 用 refresh_token 换新 token；飞书会轮换 refresh_token，调用方必须回写新值。 */
export function refreshFeishuUserToken(
  client: FeishuOAuthClient,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
  tokenUrl: string = FEISHU_OAUTH_TOKEN_URL,
): Promise<FeishuOAuthTokens> {
  return postToken(
    tokenUrl,
    {
      grant_type: "refresh_token",
      client_id: client.appId,
      client_secret: client.appSecret,
      refresh_token: refreshToken,
    },
    fetchImpl,
  );
}

/** 取授权用户的姓名/open_id；失败不阻断连接，只少了显示名。 */
export async function fetchFeishuUserInfo(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FeishuOAuthUserInfo> {
  try {
    const response = await fetchImpl(FEISHU_USER_INFO_URL, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await response.json()) as {
      code?: number;
      data?: { name?: string; open_id?: string; avatar_url?: string };
    };
    if (!response.ok || payload.code !== 0 || !payload.data) return {};
    return {
      ...(payload.data.name ? { name: payload.data.name } : {}),
      ...(payload.data.open_id ? { openId: payload.data.open_id } : {}),
      ...(payload.data.avatar_url ? { avatarUrl: payload.data.avatar_url } : {}),
    };
  } catch {
    return {};
  }
}
