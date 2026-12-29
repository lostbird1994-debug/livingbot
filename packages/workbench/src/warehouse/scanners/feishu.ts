import { feishuTarget } from "../links.ts";
import type { FeishuCredentials, FeishuReadIdentity, MapNode, ScanResult } from "../types.ts";
import { MissingSourceError } from "../types.ts";

export type FeishuTable = { id: string; name: string; fields: string[]; rows: number };
export type FeishuDoc = { title: string; headings: string[] };
export type FeishuWikiNode = { type: "bitable" | "docx"; token: string };
export type FeishuTableInfo = { id: string; name: string };
export type FeishuRecord = { recordId: string; fields: Record<string, unknown> };
export type FeishuRecordPage = {
  records: FeishuRecord[];
  total: number;
  hasMore: boolean;
  pageToken?: string;
};
export type FeishuDocContent = { title: string; text: string };

/** What the scanner could not do, in terms the service maps to a product-level error. */
export type FeishuErrorKind =
  | "permission"
  | "not_found"
  | "rate_limit"
  | "unavailable"
  | "auth"
  | "unknown";

export class FeishuApiError extends Error {
  readonly kind: FeishuErrorKind;
  readonly code?: number;
  readonly httpStatus?: number;
  constructor(
    kind: FeishuErrorKind,
    message: string,
    options: { code?: number; httpStatus?: number } = {},
  ) {
    super(message);
    this.name = "FeishuApiError";
    this.kind = kind;
    this.code = options.code;
    this.httpStatus = options.httpStatus;
  }
}

/** One access token plus the identity it belongs to (so reads can say who read). */
export type FeishuAccess = { accessToken: string; via: "user" | "app"; name?: string };

export type FeishuAuth = {
  /** Returns a usable token; `forceRefresh` is used after the API rejected the current one. */
  accessToken(forceRefresh?: boolean): Promise<FeishuAccess>;
};

export type FeishuClient = {
  bitable(appToken: string): Promise<FeishuTable[]>;
  doc(docToken: string): Promise<FeishuDoc>;
  resolveWiki(nodeToken: string): Promise<FeishuWikiNode>;
  listTables(appToken: string): Promise<FeishuTableInfo[]>;
  listFields(appToken: string, tableId: string): Promise<string[]>;
  listRecords(
    appToken: string,
    tableId: string,
    options?: { limit?: number; pageToken?: string },
  ): Promise<FeishuRecordPage>;
  docContent(docToken: string): Promise<FeishuDocContent>;
  identity(): Promise<FeishuReadIdentity>;
};

const FEISHU_ORIGIN = "https://open.feishu.cn";

const AUTH_CODES = new Set([99991661, 99991663, 99991664, 99991665, 10003, 10014]);
const RATE_CODES = new Set([99991400]);
const PERMISSION_CODES = new Set([131006, 99991672, 99991679, 91402, 91403, 1770032, 1061007]);
const NOT_FOUND_CODES = new Set([131005, 1770002, 91404, 1254043]);

function classifyFeishuError(
  status: number,
  code: number | undefined,
  msg: string,
): FeishuApiError {
  const options = { ...(code !== undefined ? { code } : {}), httpStatus: status };
  if (code !== undefined && AUTH_CODES.has(code)) {
    return new FeishuApiError("auth", `飞书登录已失效（${code}）`, options);
  }
  if (status === 401) return new FeishuApiError("auth", "飞书登录已失效", options);
  if ((code !== undefined && RATE_CODES.has(code)) || status === 429) {
    return new FeishuApiError("rate_limit", "飞书接口请求太频繁，请稍后再试", options);
  }
  if (status >= 500) {
    return new FeishuApiError("unavailable", `飞书服务暂时不可用：${msg}`, options);
  }
  if (status === 403 || (code !== undefined && PERMISSION_CODES.has(code))) {
    return new FeishuApiError("permission", `飞书拒绝访问：${msg}`, options);
  }
  if (status === 404 || (code !== undefined && NOT_FOUND_CODES.has(code))) {
    return new FeishuApiError("not_found", `飞书里找不到这份内容：${msg}`, options);
  }
  return new FeishuApiError("unknown", `飞书接口报错：${msg}`, options);
}

function createTenantAuth(credentials: FeishuCredentials, fetchImpl: typeof fetch): FeishuAuth {
  let cached: { token: string; expiresAt: number } | undefined;
  return {
    async accessToken(forceRefresh = false): Promise<FeishuAccess> {
      if (!forceRefresh && cached && cached.expiresAt > Date.now() + 60_000) {
        return { accessToken: cached.token, via: "app" };
      }
      let response: Response;
      try {
        response = await fetchImpl(
          `${FEISHU_ORIGIN}/open-apis/auth/v3/tenant_access_token/internal`,
          {
            method: "POST",
            headers: { "content-type": "application/json; charset=utf-8" },
            body: JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }),
            signal: AbortSignal.timeout(10_000),
          },
        );
      } catch {
        throw new FeishuApiError("unavailable", "连不上飞书，请检查网络后再试");
      }
      const payload = (await response.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        tenant_access_token?: string;
        expire?: number;
      };
      if (!response.ok || payload.code !== 0 || !payload.tenant_access_token) {
        const detail = payload.msg ?? String(response.status);
        throw new FeishuApiError(
          response.status === 400 ? "auth" : "unavailable",
          `飞书应用凭证未通过校验：${detail}`,
          {
            ...(payload.code !== undefined ? { code: payload.code } : {}),
            httpStatus: response.status,
          },
        );
      }
      cached = {
        token: payload.tenant_access_token,
        expiresAt: Date.now() + (payload.expire ?? 7200) * 1000,
      };
      return { accessToken: cached.token, via: "app" };
    },
  };
}

/**
 * Talks to the Feishu open API. Pass app credentials for the tenant token (the older app
 * identity) or a token provider so user-identity tokens can be used transparently.
 */
export function createFeishuClient(
  credentials: FeishuCredentials,
  fetchImpl?: typeof fetch,
): FeishuClient;
export function createFeishuClient(auth: FeishuAuth, fetchImpl?: typeof fetch): FeishuClient;
export function createFeishuClient(
  source: FeishuCredentials | FeishuAuth,
  fetchImpl: typeof fetch = fetch,
): FeishuClient {
  const auth: FeishuAuth =
    "appId" in source ? createTenantAuth(source, fetchImpl) : (source as FeishuAuth);

  const request = async <T>(path: string): Promise<T> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const access = await auth.accessToken(attempt > 0);
      let response: Response;
      try {
        response = await fetchImpl(`${FEISHU_ORIGIN}${path}`, {
          headers: { authorization: `Bearer ${access.accessToken}` },
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new FeishuApiError("unavailable", "连不上飞书，请检查网络后再试");
      }
      const payload = (await response.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: T;
      };
      if (response.ok && payload.code === 0) return payload.data as T;
      const failure = classifyFeishuError(
        response.status,
        payload.code,
        payload.msg ?? String(response.status),
      );
      // A token can expire a moment before our clock says so: refresh once and retry.
      if (failure.kind === "auth" && attempt === 0) continue;
      throw failure;
    }
    throw new FeishuApiError("auth", "飞书登录已过期");
  };

  const listTables = async (appToken: string): Promise<FeishuTableInfo[]> => {
    const tables: FeishuTableInfo[] = [];
    let pageToken = "";
    for (let page = 0; page < 20; page++) {
      const data = await request<{
        items?: { table_id?: string; name?: string }[];
        has_more?: boolean;
        page_token?: string;
      }>(
        `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables?page_size=100${
          pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""
        }`,
      );
      for (const item of data.items ?? []) {
        if (!item.table_id) continue;
        tables.push({ id: item.table_id, name: item.name ?? item.table_id });
      }
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    return tables;
  };

  const listFields = async (appToken: string, tableId: string): Promise<string[]> => {
    const fields: string[] = [];
    let pageToken = "";
    for (let page = 0; page < 10; page++) {
      const data = await request<{
        items?: { field_name?: string }[];
        has_more?: boolean;
        page_token?: string;
      }>(
        `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields?page_size=100${
          pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""
        }`,
      );
      for (const item of data.items ?? []) {
        if (item.field_name) fields.push(item.field_name);
      }
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    return fields;
  };

  const listRecords = async (
    appToken: string,
    tableId: string,
    options: { limit?: number; pageToken?: string } = {},
  ): Promise<FeishuRecordPage> => {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const query = [
      `page_size=${limit}`,
      ...(options.pageToken ? [`page_token=${encodeURIComponent(options.pageToken)}`] : []),
    ].join("&");
    const data = await request<{
      items?: Array<{ record_id?: string; fields?: Record<string, unknown> }>;
      total?: number;
      has_more?: boolean;
      page_token?: string;
    }>(
      `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records?${query}`,
    );
    const records = (data.items ?? [])
      .filter((item) => typeof item.record_id === "string")
      .map((item) => ({ recordId: item.record_id!, fields: item.fields ?? {} }));
    return {
      records,
      total: typeof data.total === "number" ? data.total : records.length,
      hasMore: Boolean(data.has_more),
      ...(data.page_token ? { pageToken: data.page_token } : {}),
    };
  };

  return {
    listTables,
    listFields,
    listRecords,

    async bitable(appToken) {
      const tables: FeishuTable[] = [];
      for (const info of await listTables(appToken)) {
        const fields = await listFields(appToken, info.id);
        const records = await request<{ total?: number }>(
          `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(info.id)}/records?page_size=1`,
        );
        tables.push({
          id: info.id,
          name: info.name,
          fields,
          rows: records.total ?? 0,
        });
      }
      return tables;
    },

    async doc(docToken) {
      const info = await request<{ document?: { title?: string } }>(
        `/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}`,
      );
      const headings: string[] = [];
      let pageToken = "";
      for (let page = 0; page < 20; page++) {
        const blocks = await request<{
          items?: {
            block_type?: number;
            heading1?: { elements?: { text_run?: { content?: string } }[] };
            heading2?: { elements?: { text_run?: { content?: string } }[] };
          }[];
          has_more?: boolean;
          page_token?: string;
        }>(
          `/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}/blocks?page_size=500${
            pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""
          }`,
        );
        for (const item of blocks.items ?? []) {
          const heading = item.heading1 ?? item.heading2;
          const text = (heading?.elements ?? [])
            .map((element) => element.text_run?.content ?? "")
            .join("")
            .trim();
          if (text) headings.push(text);
        }
        if (!blocks.has_more || !blocks.page_token || headings.length >= 200) break;
        pageToken = blocks.page_token;
      }
      return { title: info.document?.title ?? "飞书文档", headings: headings.slice(0, 200) };
    },

    async docContent(docToken) {
      const info = await request<{ document?: { title?: string } }>(
        `/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}`,
      );
      const content = await request<{ content?: string }>(
        `/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}/raw_content`,
      );
      return { title: info.document?.title ?? "飞书文档", text: content.content ?? "" };
    },

    async resolveWiki(nodeToken) {
      const data = await request<{ node?: { obj_type?: string; obj_token?: string } }>(
        `/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(nodeToken)}`,
      );
      const type = data.node?.obj_type;
      const objToken = data.node?.obj_token;
      if (!objToken || (type !== "bitable" && type !== "docx")) {
        throw new Error("这个飞书知识库节点不是文档或多维表格");
      }
      return { type, token: objToken };
    },

    async identity() {
      const access = await auth.accessToken();
      return access.via === "user"
        ? { via: "user", ...(access.name ? { name: access.name } : {}) }
        : { via: "app" };
    },
  };
}

/** Scan a Feishu bitable or document into table/field or heading nodes. */
export async function scanFeishu(
  kind: "feishu_bitable" | "feishu_doc",
  locator: string,
  client: FeishuClient,
  now: () => number = Date.now,
): Promise<ScanResult> {
  const target = feishuTarget(locator);
  if (!target) throw new MissingSourceError("这个飞书链接认不出来");
  let resolvedKind: "feishu_bitable" | "feishu_doc" = kind;
  let token = target.token;
  if (target.type === "wiki") {
    const node = await client.resolveWiki(target.token);
    resolvedKind = node.type === "bitable" ? "feishu_bitable" : "feishu_doc";
    token = node.token;
  } else if (target.type === "base") {
    resolvedKind = "feishu_bitable";
  } else {
    resolvedKind = "feishu_doc";
  }
  const stamp = new Date(now()).toISOString();
  const nodes: MapNode[] = [];

  if (resolvedKind === "feishu_bitable") {
    const tables = await client.bitable(token);
    let rows = 0;
    let fields = 0;
    const seen = new Map<string, number>();
    for (const table of tables) {
      rows += table.rows;
      fields += table.fields.length;
      // Duplicate table names get a numbered path so each maps to its own table_id.
      const count = (seen.get(table.name) ?? 0) + 1;
      seen.set(table.name, count);
      const tablePath = count === 1 ? table.name : `${table.name} (${count})`;
      nodes.push({
        path: tablePath,
        parent: "",
        kind: "table",
        title: table.name,
        meta: { rows: table.rows, fields: table.fields.length, table_id: table.id },
        updatedAt: stamp,
      });
      for (const field of table.fields) {
        nodes.push({
          path: `${tablePath}.${field}`,
          parent: tablePath,
          kind: "field",
          title: field,
          updatedAt: stamp,
        });
      }
    }
    return {
      nodes,
      stats: { tables: tables.length, rows, fields },
      meta: { kind: "feishu_bitable" },
    };
  }

  const doc = await client.doc(token);
  doc.headings.forEach((heading, index) => {
    nodes.push({
      path: `heading-${index + 1}`,
      parent: "",
      kind: "page",
      title: heading.slice(0, 120),
      updatedAt: stamp,
    });
  });
  return {
    nodes,
    stats: { headings: doc.headings.length },
    meta: { kind: "feishu_doc", title: doc.title },
  };
}
