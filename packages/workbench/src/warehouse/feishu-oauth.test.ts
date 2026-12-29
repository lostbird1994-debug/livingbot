import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  buildAuthorizeUrl,
  createOAuthState,
  createPkcePair,
  describeFeishuOAuthError,
  exchangeAuthorizationCode,
  FEISHU_OAUTH_SCOPES,
  FEISHU_OAUTH_TOKEN_URL,
  FEISHU_USER_INFO_URL,
  FeishuOAuthError,
  fetchFeishuUserInfo,
  refreshFeishuUserToken,
} from "./feishu-oauth.ts";

type Call = { url: string; init?: RequestInit };

function fakeFetch(payload: unknown, status = 200): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

test("authorize URL carries client, redirect, readonly scopes, state and PKCE", () => {
  const state = createOAuthState();
  const pkce = createPkcePair();
  assert.equal(state.length, 32);
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/);
  assert.equal(pkce.challenge, createHash("sha256").update(pkce.verifier).digest("base64url"));
  assert.notEqual(createOAuthState(), state);

  const url = new URL(
    buildAuthorizeUrl({
      clientId: "cli_aa1c",
      redirectUri: "http://127.0.0.1:17890/callback",
      state,
      codeChallenge: pkce.challenge,
    }),
  );
  assert.equal(
    url.origin + url.pathname,
    "https://accounts.feishu.cn/open-apis/authen/v1/authorize",
  );
  assert.equal(url.searchParams.get("client_id"), "cli_aa1c");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:17890/callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), state);
  assert.equal(url.searchParams.get("code_challenge"), pkce.challenge);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const scopes = (url.searchParams.get("scope") ?? "").split(" ");
  assert.deepEqual(scopes, [...FEISHU_OAUTH_SCOPES]);
  assert.ok(scopes.includes("offline_access"));
  assert.ok(
    scopes.every((scope) => !scope || scope.endsWith(":readonly") || scope === "offline_access"),
  );
});

test("exchangeAuthorizationCode posts the code to the v2 token endpoint", async () => {
  const { fetch, calls } = fakeFetch({
    code: 0,
    access_token: "u-abc",
    refresh_token: "r-1",
    expires_in: 7200,
    refresh_token_expires_in: 31536000,
    scope: "docx:document:readonly offline_access",
  });
  const tokens = await exchangeAuthorizationCode(
    { appId: "cli_aa1c", appSecret: "shh" },
    { code: "code-1", redirectUri: "http://127.0.0.1:17890/callback", codeVerifier: "verifier-1" },
    fetch,
  );
  assert.equal(FEISHU_OAUTH_TOKEN_URL, "https://open.feishu.cn/open-apis/authen/v2/oauth/token");
  assert.equal(calls[0]?.url, FEISHU_OAUTH_TOKEN_URL);
  assert.equal(calls[0]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    grant_type: "authorization_code",
    client_id: "cli_aa1c",
    client_secret: "shh",
    code: "code-1",
    redirect_uri: "http://127.0.0.1:17890/callback",
    code_verifier: "verifier-1",
  });
  assert.deepEqual(tokens, {
    accessToken: "u-abc",
    refreshToken: "r-1",
    expiresIn: 7200,
    refreshExpiresIn: 31536000,
    scope: "docx:document:readonly offline_access",
  });
});

test("token responses in a nested data field are accepted and expires_in defaults sensibly", async () => {
  const { fetch } = fakeFetch({
    code: 0,
    data: { access_token: "u-nested", refresh_token: "r-2" },
  });
  const tokens = await exchangeAuthorizationCode(
    { appId: "cli", appSecret: "s" },
    { code: "c", redirectUri: "http://127.0.0.1:17890/callback" },
    fetch,
  );
  assert.equal(tokens.accessToken, "u-nested");
  assert.equal(tokens.refreshToken, "r-2");
  assert.equal(tokens.expiresIn, 7200);
});

test("token endpoint failures become readable FeishuOAuthError codes", async () => {
  const expired = fakeFetch({ code: 20003, msg: "code is invalid" });
  await assert.rejects(
    () =>
      exchangeAuthorizationCode(
        { appId: "cli", appSecret: "s" },
        { code: "bad", redirectUri: "http://127.0.0.1:17890/callback" },
        expired.fetch,
      ),
    (error: unknown) =>
      error instanceof FeishuOAuthError && error.code === 20003 && /授权码无效/.test(error.message),
  );

  const invalidGrant = fakeFetch(
    { error: "invalid_grant", error_description: "refresh token is invalid" },
    400,
  );
  await assert.rejects(
    () => refreshFeishuUserToken({ appId: "cli", appSecret: "s" }, "old", invalidGrant.fetch),
    (error: unknown) =>
      error instanceof FeishuOAuthError &&
      error.code === 20026 &&
      /刷新凭证已失效/.test(error.message),
  );

  const network = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      exchangeAuthorizationCode(
        { appId: "cli", appSecret: "s" },
        { code: "c", redirectUri: "r" },
        network,
      ),
    /连不上飞书授权服务/,
  );
  assert.match(describeFeishuOAuthError(20071), /回调地址不匹配/);
  assert.match(describeFeishuOAuthError(99999, "weird"), /99999.*weird/);
});

test("refreshFeishuUserToken sends the rotated grant type and refresh token", async () => {
  const { fetch, calls } = fakeFetch({
    code: 0,
    access_token: "u-new",
    refresh_token: "r-new",
    expires_in: 7200,
  });
  const tokens = await refreshFeishuUserToken({ appId: "cli", appSecret: "s" }, "r-old", fetch);
  assert.equal(calls[0]?.url, FEISHU_OAUTH_TOKEN_URL);
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    grant_type: "refresh_token",
    client_id: "cli",
    client_secret: "s",
    refresh_token: "r-old",
  });
  assert.equal(tokens.accessToken, "u-new");
  assert.equal(tokens.refreshToken, "r-new");
});

test("fetchFeishuUserInfo reads the name and never blocks on failure", async () => {
  const ok = fakeFetch({
    code: 0,
    data: { name: "张三", open_id: "ou_1", avatar_url: "https://a" },
  });
  assert.deepEqual(await fetchFeishuUserInfo("u-abc", ok.fetch), {
    name: "张三",
    openId: "ou_1",
    avatarUrl: "https://a",
  });
  assert.equal(ok.calls[0]?.url, FEISHU_USER_INFO_URL);
  const headers = ok.calls[0]?.init?.headers as Record<string, string> | undefined;
  assert.equal(headers?.authorization, "Bearer u-abc");

  const denied = fakeFetch({ code: 99991663, msg: "invalid token" }, 401);
  assert.deepEqual(await fetchFeishuUserInfo("u-abc", denied.fetch), {});

  const broken = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchFeishuUserInfo("u-abc", broken), {});
});
