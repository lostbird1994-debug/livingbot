import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WorkbenchStore } from "./store.ts";
import {
  type FeishuOAuthCallback,
  type FeishuOAuthHost,
  type FeishuOAuthReply,
  scanFeishu,
  WarehouseFail,
  WarehouseService,
} from "./warehouse/index.ts";
import type { FeishuClient } from "./warehouse/scanners/feishu.ts";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type MockState = {
  apiCalls: Array<{ path: string; search: string; auth: string }>;
  tokenCalls: Array<Record<string, string>>;
  accessToken: string;
  refreshToken: string;
  refreshCount: number;
  tenantCalls: number;
  tokenError: { status: number; body: unknown } | null;
  apiError: { status: number; code?: number; msg?: string } | null;
  failNext: { status: number; code?: number; msg?: string } | null;
  docText: string;
};

function createFeishuMock(): { fetch: typeof fetch; state: MockState } {
  const state: MockState = {
    apiCalls: [],
    tokenCalls: [],
    accessToken: "u-1",
    refreshToken: "r-1",
    refreshCount: 0,
    tenantCalls: 0,
    tokenError: null,
    apiError: null,
    failNext: null,
    docText: "年度计划\n第一章 目标\n收入增长 20%\n第二章 风险\n现金流紧张\n",
  };

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "accounts.feishu.cn") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
      state.tokenCalls.push(body);
      if (state.tokenError) return jsonResponse(state.tokenError.body, state.tokenError.status);
      if (body.grant_type === "refresh_token") {
        state.refreshCount += 1;
        state.accessToken = `u-refreshed-${state.refreshCount}`;
        state.refreshToken = `r-${state.refreshCount + 1}`;
        return jsonResponse({
          code: 0,
          access_token: state.accessToken,
          refresh_token: state.refreshToken,
          expires_in: 7200,
          refresh_expires_in: 31_536_000,
        });
      }
      return jsonResponse({
        code: 0,
        access_token: state.accessToken,
        refresh_token: state.refreshToken,
        expires_in: 7200,
        refresh_expires_in: 31_536_000,
        scope: "docx:document:readonly bitable:app:readonly offline_access",
      });
    }
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return jsonResponse({ code: 0, data: { name: "张三", open_id: "ou_1" } });
    }
    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      state.tenantCalls += 1;
      return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
    }
    const rawHeaders = init?.headers;
    const auth =
      rawHeaders instanceof Headers
        ? (rawHeaders.get("authorization") ?? "")
        : String((rawHeaders as Record<string, string> | undefined)?.authorization ?? "");
    state.apiCalls.push({ path: url.pathname, search: url.search, auth });

    if (state.failNext) {
      const failure = state.failNext;
      state.failNext = null;
      return jsonResponse({ code: failure.code ?? 0, msg: failure.msg ?? "error" }, failure.status);
    }
    if (state.apiError) {
      return jsonResponse(
        { code: state.apiError.code ?? 0, msg: state.apiError.msg ?? "error" },
        state.apiError.status,
      );
    }

    // Bitable tables / fields / records
    const bitable =
      /^\/open-apis\/bitable\/v1\/apps\/([^/]+)\/tables(?:\/([^/]+)\/(fields|records))?$/.exec(
        url.pathname,
      );
    if (bitable) {
      const tableId = bitable[2];
      const kind = bitable[3];
      if (!tableId) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              { table_id: "tbl_1", name: "明细" },
              { table_id: "tbl_2", name: "汇总" },
            ],
            has_more: false,
          },
        });
      }
      if (kind === "fields") {
        const items =
          tableId === "tbl_1"
            ? ["名称", "金额", "状态"].map((field_name) => ({ field_name }))
            : ["项目", "负责人"].map((field_name) => ({ field_name }));
        return jsonResponse({ code: 0, data: { items, has_more: false } });
      }
      if (kind === "records") {
        if (tableId === "tbl_2") {
          return jsonResponse({
            code: 0,
            data: {
              items: [{ record_id: "s1", fields: { 项目: "甲", 负责人: "张三" } }],
              total: 1,
              has_more: false,
            },
          });
        }
        if (url.searchParams.get("page_token") === "p2") {
          return jsonResponse({
            code: 0,
            data: {
              items: [{ record_id: "rec3", fields: { 名称: "项目C", 金额: 300 } }],
              total: 3,
              has_more: false,
            },
          });
        }
        return jsonResponse({
          code: 0,
          data: {
            items: [
              { record_id: "rec1", fields: { 名称: "项目A", 金额: 100, 状态: "进行中" } },
              { record_id: "rec2", fields: { 名称: "项目B", 金额: 200, 状态: "完成" } },
            ],
            total: 3,
            has_more: true,
            page_token: "p2",
          },
        });
      }
    }

    // Wiki node resolution
    if (url.pathname === "/open-apis/wiki/v2/spaces/get_node") {
      return jsonResponse({
        code: 0,
        data: { node: { obj_type: "bitable", obj_token: "base1" } },
      });
    }

    // Docx
    const docx = /^\/open-apis\/docx\/v1\/documents\/([^/]+)(\/blocks|\/raw_content)?$/.exec(
      url.pathname,
    );
    if (docx) {
      if (docx[2] === "/blocks") {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              { heading1: { elements: [{ text_run: { content: "第一章 目标" } }] } },
              { heading1: { elements: [{ text_run: { content: "第二章 风险" } }] } },
            ],
            has_more: false,
          },
        });
      }
      if (docx[2] === "/raw_content") {
        return jsonResponse({ code: 0, data: { content: state.docText } });
      }
      return jsonResponse({ code: 0, data: { document: { title: "年度计划" } } });
    }

    return jsonResponse({ code: 404, msg: `unhandled ${url.pathname}` }, 404);
  }) as typeof fetch;

  return { fetch: fetchImpl, state };
}

function createFakeHost() {
  let onCallback: ((query: FeishuOAuthCallback) => Promise<FeishuOAuthReply>) | undefined;
  let stops = 0;
  const host: FeishuOAuthHost = {
    start: async (options) => {
      onCallback = options.onCallback;
      return { redirectUri: "http://127.0.0.1:17890/callback" };
    },
    stop: () => {
      stops += 1;
      onCallback = undefined;
    },
    active: () => Boolean(onCallback),
  };
  return {
    host,
    fire: (query: FeishuOAuthCallback) => {
      if (!onCallback) throw new Error("没有等待中的授权回调");
      return onCallback(query);
    },
    stops: () => stops,
  };
}

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "livingbot-feishu-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  const mock = createFeishuMock();
  const fake = createFakeHost();
  let now = 1_760_000_000_000;
  const service = new WarehouseService(store, {
    fetch: mock.fetch,
    oauthHost: fake.host,
    now: () => now,
    readKernelConfig: () => ({}),
  });
  const cleanup = async () => {
    fake.host.stop();
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  };
  return {
    store,
    mock,
    host: fake,
    service,
    advance: (ms: number) => {
      now += ms;
    },
    cleanup,
  };
}

async function connectUser(
  service: WarehouseService,
  host: ReturnType<typeof createFakeHost>,
): Promise<void> {
  service.saveFeishuCredentials({ appId: "cli_app", appSecret: "sec" });
  const started = await service.startFeishuOAuth();
  const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
  const reply = await host.fire({ code: "auth-code", state });
  assert.equal(reply.ok, true, reply.message);
  await service.waitForFeishuRescan();
}

function isFail(
  error: unknown,
  status: number,
  code?: string,
  message?: RegExp,
): error is WarehouseFail {
  return (
    error instanceof WarehouseFail &&
    error.status === status &&
    (code === undefined || error.code === code) &&
    (message === undefined || message.test(error.message))
  );
}

function lastApiCall(
  calls: MockState["apiCalls"],
  match: (call: MockState["apiCalls"][number]) => boolean,
): MockState["apiCalls"][number] | undefined {
  for (let index = calls.length - 1; index >= 0; index--) {
    if (match(calls[index]!)) return calls[index];
  }
  return undefined;
}

test("feishu OAuth: start, state once-only, denial, connect, rescan and disconnect", async () => {
  const ctx = await setup();
  try {
    const { service, mock, host } = ctx;

    // No app credentials yet → cannot even start (and no source can be added).
    await assert.rejects(
      () =>
        service.addSource({ kind: "feishu_bitable", locator: "https://acme.feishu.cn/base/base1" }),
      (error: unknown) =>
        isFail(error, 400, undefined, /还没有连接飞书，先连接我的飞书（只读）再添加飞书来源/),
    );
    await assert.rejects(
      () => service.startFeishuOAuth(),
      (error: unknown) => isFail(error, 400, "feishu_app_missing"),
    );

    // App identity is configured, but the app cannot see this base.
    service.saveFeishuCredentials({ appId: "cli_app", appSecret: "sec" });
    mock.state.apiError = { status: 403, code: 131006, msg: "permission denied" };
    const added = await service.addSource({
      kind: "feishu_bitable",
      locator: "https://acme.feishu.cn/base/base1",
      botIds: ["bot_1"],
    });
    const failed = await service.refresh(added.id);
    assert.equal(failed.status, "partial");
    assert.equal(failed.meta.feishuError, "feishu_no_permission");
    assert.match(failed.error ?? "", /飞书应用没有这个文档的权限/);
    const before = service.feishuIntegration();
    assert.equal(before.configured, true);
    assert.equal(before.canAuthorize, true);
    assert.equal(before.identity, "app");
    assert.deepEqual(before.user, { connected: false, status: "none" });

    // Start OAuth: URL carries state + PKCE; state only works once.
    const started = await service.startFeishuOAuth();
    const url = new URL(started.authorizeUrl);
    assert.equal(url.searchParams.get("client_id"), "cli_app");
    assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:17890/callback");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const state = url.searchParams.get("state") ?? "";
    assert.ok(state.length >= 16);

    const wrongState = await host.fire({ code: "c", state: "not-this" });
    assert.equal(wrongState.ok, false);
    assert.equal(wrongState.title, "授权链接已失效");

    const denied = await host.fire({ error: "access_denied", state });
    assert.equal(denied.ok, false);
    assert.match(denied.message, /取消了授权/);

    // The state was consumed by the denial; replaying it fails.
    await assert.rejects(
      () => service.completeFeishuOAuth({ code: "c", state }),
      (error: unknown) => isFail(error, 400, "feishu_oauth_state"),
    );

    // A fresh start succeeds; the app can see the base now.
    const second = await service.startFeishuOAuth();
    const state2 = new URL(second.authorizeUrl).searchParams.get("state") ?? "";
    const challenge = new URL(second.authorizeUrl).searchParams.get("code_challenge") ?? "";
    mock.state.apiError = null;
    const reply = await host.fire({ code: "auth-code-2", state: state2 });
    assert.equal(reply.ok, true);
    assert.match(reply.title ?? "", /连接成功/);

    const exchange = mock.state.tokenCalls[0] ?? {};
    assert.equal(exchange.grant_type, "authorization_code");
    assert.equal(exchange.client_id, "cli_app");
    assert.equal(exchange.client_secret, "sec");
    assert.equal(exchange.code, "auth-code-2");
    assert.equal(exchange.code_verifier?.length, 43);
    assert.ok(!JSON.stringify(exchange).includes(challenge));

    const status = service.feishuUserStatus();
    assert.equal(status.connected, true);
    assert.equal(status.status, "ok");
    assert.equal(status.name, "张三");
    const integration = service.feishuIntegration();
    assert.equal(integration.identity, "user");
    assert.equal(integration.user.name, "张三");
    const serialized = JSON.stringify(integration);
    assert.ok(!serialized.includes("u-1"));
    assert.ok(!serialized.includes("r-1"));

    // Partial source is re-scanned with the user token and the stale error is cleared.
    await service.waitForFeishuRescan();
    const healed = service.getSource(added.id);
    assert.equal(healed.status, "ok");
    assert.equal(healed.meta.feishuError, undefined);
    assert.equal(healed.error, undefined);
    assert.ok(mock.state.apiCalls.some((call) => call.auth === "Bearer u-1"));

    // Disconnect drops the token and closes the callback listener; reads say "not connected".
    service.disconnectFeishuOAuth();
    assert.ok(host.stops() >= 1);
    assert.deepEqual(service.feishuUserStatus(), { connected: false, status: "none" });
    await assert.rejects(
      () => service.readForBot("bot_1", added.id, "明细"),
      (error: unknown) => isFail(error, 409, "feishu_not_connected"),
    );

    // An expired login with no app credentials left explains what to do on add.
    ctx.store.put("settings", {
      id: "warehouse",
      feishuIdentity: "user",
      feishuUserToken: {
        accessToken: "stale",
        refreshToken: "stale-r",
        expiresAt: 1,
        connectedAt: "2026-01-01T00:00:00.000Z",
        status: "expired",
      },
    });
    await assert.rejects(
      () => service.addSource({ kind: "feishu_doc", locator: "https://acme.feishu.cn/docx/doc1" }),
      (error: unknown) =>
        isFail(error, 400, undefined, /飞书登录已过期，请重新连接我的飞书后再添加/),
    );
  } finally {
    await ctx.cleanup();
  }
});

test("feishu OAuth requires an oauth host and expires the pending state after five minutes", async () => {
  const ctx = await setup();
  try {
    const mock = createFeishuMock();
    const noHost = new WarehouseService(ctx.store, { fetch: mock.fetch, now: () => 0 });
    noHost.saveFeishuCredentials({ appId: "cli_app", appSecret: "sec" });
    await assert.rejects(
      () => noHost.startFeishuOAuth(),
      (error: unknown) => isFail(error, 503, "feishu_oauth_unavailable"),
    );

    ctx.service.saveFeishuCredentials({ appId: "cli_app", appSecret: "sec" });
    const started = await ctx.service.startFeishuOAuth();
    const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
    ctx.advance(5 * 60_000 + 1);
    const expired = await ctx.host.fire({ code: "c", state });
    assert.equal(expired.ok, false);
    assert.equal(expired.title, "授权链接已失效");
    await assert.rejects(
      () => ctx.service.completeFeishuOAuth({ code: "c", state }),
      (error: unknown) => isFail(error, 400, "feishu_oauth_state"),
    );
  } finally {
    await ctx.cleanup();
  }
});

test("feishu user token refreshes once for concurrent reads, rotates refresh_token, expires on failure", async () => {
  const ctx = await setup();
  try {
    const { service, mock } = ctx;
    await connectUser(service, ctx.host);
    const source = await service.addSource({
      kind: "feishu_bitable",
      locator: "https://acme.feishu.cn/base/base1",
      botIds: ["bot_1"],
    });
    const scanned = await service.refresh(source.id);
    assert.equal(scanned.status, "ok");

    // Inside the 5-minute window two concurrent reads share one refresh.
    ctx.advance(7200 * 1000 - 4 * 60_000);
    const [first, second] = await Promise.all([
      service.readForBot("bot_1", source.id, "明细", { fields: ["名称"] }),
      service.readForBot("bot_1", source.id, "明细", { fields: ["名称"] }),
    ]);
    assert.equal(first.kind, "feishu_bitable");
    assert.equal(second.kind, "feishu_bitable");
    const refreshes = mock.state.tokenCalls.filter((call) => call.grant_type === "refresh_token");
    assert.equal(refreshes.length, 1);
    assert.equal(refreshes[0]?.refresh_token, "r-1");
    assert.equal(mock.state.refreshToken, "r-2");
    assert.ok(
      mock.state.apiCalls.some(
        (call) => call.path.includes("/records") && call.auth === "Bearer u-refreshed-1",
      ),
    );

    // Next refresh must use the rotated refresh token stored in settings.
    ctx.advance(7200 * 1000 - 4 * 60_000);
    await service.readForBot("bot_1", source.id, "明细", { fields: ["名称"] });
    const rotates = mock.state.tokenCalls.filter((call) => call.grant_type === "refresh_token");
    assert.equal(rotates.length, 2);
    assert.equal(rotates[1]?.refresh_token, "r-2");
    assert.equal(mock.state.refreshToken, "r-3");

    // A failed refresh marks the login expired and never falls back to the app identity.
    ctx.advance(7200 * 1000 - 4 * 60_000);
    mock.state.tokenError = {
      status: 400,
      body: { error: "invalid_grant", error_description: "refresh token expired" },
    };
    const callsBefore = mock.state.tokenCalls.length;
    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "明细"),
      (error: unknown) => isFail(error, 401, "feishu_token_expired", /飞书登录已过期/),
    );
    assert.equal(service.feishuUserStatus().status, "expired");
    assert.equal(mock.state.tenantCalls, 0);
    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "明细"),
      (error: unknown) => isFail(error, 401, "feishu_token_expired"),
    );
    // No retry storm: only the one failed refresh was attempted, and the expired login stays offline.
    assert.equal(mock.state.tokenCalls.length, callsBefore + 1);
  } finally {
    await ctx.cleanup();
  }
});

test("feishu read retries once after an auth error by force-refreshing the user token", async () => {
  const ctx = await setup();
  try {
    const { service, mock } = ctx;
    await connectUser(service, ctx.host);
    const source = await service.addSource({
      kind: "feishu_bitable",
      locator: "https://acme.feishu.cn/base/base1",
      botIds: ["bot_1"],
    });
    await service.refresh(source.id);
    const refreshesBefore = mock.state.tokenCalls.length;
    mock.state.failNext = { status: 401, code: 99991663, msg: "token invalid" };
    const result = await service.readForBot("bot_1", source.id, "明细", { fields: ["名称"] });
    assert.equal(result.kind, "feishu_bitable");
    assert.equal(mock.state.tokenCalls.length, refreshesBefore + 1);
    const last = mock.state.apiCalls[mock.state.apiCalls.length - 1];
    assert.equal(last?.auth, "Bearer u-refreshed-1");
  } finally {
    await ctx.cleanup();
  }
});

test("feishu bitable read: fields, selection, pagination, total and error codes", async () => {
  const ctx = await setup();
  try {
    const { service, mock } = ctx;
    await connectUser(service, ctx.host);
    const source = await service.addSource({
      kind: "feishu_bitable",
      locator: "https://acme.feishu.cn/base/base1",
      botIds: ["bot_1"],
    });
    const scanned = await service.refresh(source.id);
    assert.equal(scanned.status, "ok");
    const map = service.mapForHuman(source.id);
    const detail = map.nodes.find((node) => node.path === "明细");
    assert.equal(detail?.kind, "table");
    assert.equal(detail?.meta?.table_id, "tbl_1");
    assert.deepEqual(
      map.nodes.filter((node) => node.kind === "field").map((node) => node.path),
      ["明细.名称", "明细.金额", "明细.状态", "汇总.项目", "汇总.负责人"],
    );

    // Another Bot (not granted) gets the usual 404.
    await assert.rejects(
      () => service.readForBot("bot_2", source.id, "明细"),
      (error: unknown) => isFail(error, 404, undefined, /没有这个来源，或者还没授权给你/),
    );

    // Several tables and no ref → ask which one.
    await assert.rejects(
      () => service.readForBot("bot_1", source.id),
      (error: unknown) => isFail(error, 400, undefined, /要看哪张表/),
    );

    const page1 = await service.readForBot("bot_1", source.id, "明细", { fields: ["名称"] });
    assert.equal(page1.kind, "feishu_bitable");
    if (page1.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.deepEqual(page1.readAs, { via: "user", name: "张三" });
    assert.equal(page1.table, "明细");
    assert.deepEqual(page1.fields, ["名称", "金额", "状态"]);
    assert.deepEqual(page1.selectedFields, ["名称"]);
    assert.equal(page1.total, 3);
    assert.equal(page1.records.length, 2);
    assert.deepEqual(page1.records[0], { recordId: "rec1", fields: { 名称: "项目A" } });
    assert.ok(!("金额" in page1.records[0]!.fields));
    assert.equal(page1.nextCursor, "p2");
    assert.match(page1.note ?? "", /还有更多记录/);
    const recordsCall = lastApiCall(mock.state.apiCalls, (call) => call.path.includes("/records"));
    assert.match(recordsCall?.search ?? "", /page_size=50/);

    const page2 = await service.readForBot("bot_1", source.id, "明细", {
      fields: ["名称"],
      cursor: "p2",
    });
    if (page2.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.equal(page2.nextCursor, undefined);
    assert.equal(page2.records.length, 1);
    assert.equal(page2.records[0]?.recordId, "rec3");
    assert.match(page2.note ?? "", /这次返回了 1 条，表里共有 3 条/);

    // Field node defaults to that single field; partial unknown fields are noted.
    const fieldOnly = await service.readForBot("bot_1", source.id, "明细.金额");
    if (fieldOnly.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.deepEqual(fieldOnly.selectedFields, ["金额"]);
    assert.deepEqual(fieldOnly.records[0]?.fields, { 金额: 100 });

    const partialFields = await service.readForBot("bot_1", source.id, "明细", {
      fields: ["名称", "不存在"],
      limit: 1,
    });
    if (partialFields.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.deepEqual(partialFields.selectedFields, ["名称"]);
    assert.match(partialFields.note ?? "", /已忽略：不存在/);
    const limitedCall = lastApiCall(mock.state.apiCalls, (call) => call.path.includes("/records"));
    assert.match(limitedCall?.search ?? "", /page_size=1/);

    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "明细", { fields: ["不存在", "也木有"] }),
      (error: unknown) =>
        isFail(
          error,
          400,
          undefined,
          /表里没有这些字段：不存在、也木有（现有字段：名称、金额、状态）/,
        ),
    );
    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "没有这张表"),
      (error: unknown) => isFail(error, 404, undefined, /地图里没有这一项/),
    );

    // Curator and super admin may read sources no Bot was granted.
    await service.updateSource(source.id, { botIds: [] });
    const curatorRead = await service.readForCurator(source.id, "汇总");
    assert.equal(curatorRead.kind, "feishu_bitable");
    if (curatorRead.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.deepEqual(curatorRead.selectedFields, ["项目", "负责人"]);
    assert.equal(curatorRead.records[0]?.fields.项目, "甲");
    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "汇总"),
      (error: unknown) => isFail(error, 404),
    );

    // Feishu errors map to product codes.
    mock.state.apiError = { status: 403, code: 131006, msg: "permission denied" };
    await assert.rejects(
      () => service.readForCurator(source.id, "汇总"),
      (error: unknown) =>
        isFail(error, 403, "feishu_no_permission", /你的飞书账号（张三）看不到这份资料/),
    );
    mock.state.apiError = { status: 503, msg: "busy" };
    await assert.rejects(
      () => service.readForCurator(source.id, "汇总"),
      (error: unknown) => isFail(error, 503, "feishu_unavailable"),
    );
    mock.state.apiError = null;
  } finally {
    await ctx.cleanup();
  }
});

test("feishu doc read: headings slice the text, chunks continue with cursor, and map is required", async () => {
  const ctx = await setup();
  try {
    const { service, mock } = ctx;
    await connectUser(service, ctx.host);
    const source = await service.addSource({
      kind: "feishu_doc",
      locator: "https://acme.feishu.cn/docx/doc1",
      botIds: ["bot_1"],
    });
    const scanned = await service.refresh(source.id);
    assert.equal(scanned.status, "ok");
    const map = service.mapForHuman(source.id);
    assert.deepEqual(
      map.nodes.map((node) => [node.path, node.title]),
      [
        ["heading-1", "第一章 目标"],
        ["heading-2", "第二章 风险"],
      ],
    );

    const whole = await service.readForBot("bot_1", source.id);
    assert.equal(whole.kind, "feishu_doc");
    if (whole.kind !== "feishu_doc") throw new Error("expected doc read");
    assert.equal(whole.title, "年度计划");
    assert.equal(whole.text, mock.state.docText);
    assert.deepEqual(whole.readAs, { via: "user", name: "张三" });
    assert.equal(whole.nextCursor, undefined);

    const section = await service.readForBot("bot_1", source.id, "第一章 目标");
    if (section.kind !== "feishu_doc") throw new Error("expected doc read");
    assert.equal(section.text, "第一章 目标\n收入增长 20%\n");

    const secondSection = await service.readForBot("bot_1", source.id, "heading-2");
    if (secondSection.kind !== "feishu_doc") throw new Error("expected doc read");
    assert.equal(secondSection.text, "第二章 风险\n现金流紧张\n");

    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "找不到的标题"),
      (error: unknown) => isFail(error, 404, undefined, /地图里没有这一项/),
    );

    // Long documents come back in ~15k-character chunks.
    mock.state.docText = `${"第一行\n".repeat(4000)}结尾`;
    const chunk1 = await service.readForBot("bot_1", source.id);
    if (chunk1.kind !== "feishu_doc") throw new Error("expected doc read");
    assert.ok(chunk1.text.length <= 15_000);
    assert.ok(chunk1.nextCursor);
    assert.match(chunk1.note ?? "", /后面还有内容/);
    const chunk2 = await service.readForBot("bot_1", source.id, "", { cursor: chunk1.nextCursor });
    if (chunk2.kind !== "feishu_doc") throw new Error("expected doc read");
    assert.ok(chunk2.text.endsWith("结尾"));
    assert.equal(chunk1.text + chunk2.text, mock.state.docText);

    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "", { cursor: "abc" }),
      (error: unknown) => isFail(error, 400, undefined, /cursor 不对/),
    );
    await assert.rejects(
      () => service.readForBot("bot_1", source.id, "", { cursor: "999999" }),
      (error: unknown) => isFail(error, 400, undefined, /cursor 超出了正文范围/),
    );

    // Refresh failed with a permission error → source carries the feishuError code.
    mock.state.apiError = { status: 403, code: 131006, msg: "permission denied" };
    const failed = await service.refresh(source.id);
    assert.equal(failed.status, "partial");
    assert.equal(failed.meta.feishuError, "feishu_no_permission");
    mock.state.apiError = null;
    const healed = await service.refresh(source.id);
    assert.equal(healed.status, "ok");
    assert.equal(healed.meta.feishuError, undefined);
  } finally {
    await ctx.cleanup();
  }
});

test("feishu wiki links resolve to bitable, app identity stays explicit, and non-Feishu sources refuse", async () => {
  const ctx = await setup();
  try {
    const { service, mock } = ctx;
    await connectUser(service, ctx.host);
    const wiki = await service.addSource({
      kind: "feishu_doc",
      locator: "https://acme.feishu.cn/wiki/wikiTok",
      botIds: ["bot_1"],
    });
    const scanned = await service.refresh(wiki.id);
    assert.equal(scanned.kind, "feishu_bitable");
    assert.equal(scanned.status, "ok");
    const read = await service.readForBot("bot_1", wiki.id, "汇总");
    assert.equal(read.kind, "feishu_bitable");

    // Explicit app identity uses the tenant token and never the user token.
    service.saveFeishuCredentials({ appId: "cli_app2", appSecret: "sec2" });
    assert.equal(service.feishuIntegration().identity, "app");
    const appRead = await service.readForBot("bot_1", wiki.id, "汇总");
    assert.equal(appRead.kind, "feishu_bitable");
    if (appRead.kind !== "feishu_bitable") throw new Error("expected bitable read");
    assert.deepEqual(appRead.readAs, { via: "app" });
    assert.equal(mock.state.tenantCalls, 1);
    const lastCall = mock.state.apiCalls[mock.state.apiCalls.length - 1];
    assert.equal(lastCall?.auth, "Bearer t-1");

    // App identity permission failures use the app wording.
    mock.state.apiError = { status: 403, code: 131006, msg: "permission denied" };
    await assert.rejects(
      () => service.readForBot("bot_1", wiki.id, "汇总"),
      (error: unknown) => isFail(error, 403, "feishu_no_permission", /飞书应用没有这个文档的权限/),
    );
    mock.state.apiError = null;

    // Local sources are not readable through warehouse_read.
    const dir = await mkdtemp(join(tmpdir(), "livingbot-local-"));
    try {
      const local = await service.addSource({ kind: "local_dir", locator: dir, botIds: ["bot_1"] });
      await assert.rejects(
        () => service.readForBot("bot_1", local.id, "a.txt"),
        (error: unknown) => isFail(error, 400, "not_feishu"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    await ctx.cleanup();
  }
});

test("scanFeishu gives duplicate table names numbered paths and keeps their table ids", async () => {
  const client: FeishuClient = {
    bitable: async () => [
      { id: "t_1", name: "明细", fields: ["名称"], rows: 2 },
      { id: "t_2", name: "明细", fields: ["金额"], rows: 1 },
    ],
    doc: async () => ({ title: "", headings: [] }),
    resolveWiki: async () => ({ type: "bitable", token: "" }),
    listTables: async () => [],
    listFields: async () => [],
    listRecords: async () => ({ records: [], total: 0, hasMore: false }),
    docContent: async () => ({ title: "", text: "" }),
    identity: async () => ({ via: "app" }),
  };
  const result = await scanFeishu("feishu_bitable", "https://acme.feishu.cn/base/abc", client);
  const tables = result.nodes.filter((node) => node.kind === "table");
  assert.deepEqual(
    tables.map((node) => [node.path, node.meta?.table_id]),
    [
      ["明细", "t_1"],
      ["明细 (2)", "t_2"],
    ],
  );
  assert.ok(
    result.nodes.some((node) => node.path === "明细 (2).金额" && node.parent === "明细 (2)"),
  );
});
