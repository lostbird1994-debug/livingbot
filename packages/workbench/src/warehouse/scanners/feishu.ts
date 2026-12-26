import { feishuTarget } from "../links.ts";
import type { FeishuCredentials, MapNode, ScanResult } from "../types.ts";
import { MissingSourceError } from "../types.ts";

export type FeishuTable = { name: string; fields: string[]; rows: number };
export type FeishuDoc = { title: string; headings: string[] };
export type FeishuWikiNode = { type: "bitable" | "docx"; token: string };

export type FeishuClient = {
  bitable(appToken: string): Promise<FeishuTable[]>;
  doc(docToken: string): Promise<FeishuDoc>;
  resolveWiki(nodeToken: string): Promise<FeishuWikiNode>;
};

const FEISHU_ORIGIN = "https://open.feishu.cn";

/** Talks to the Feishu open API with a tenant access token derived from the app credentials. */
export function createFeishuClient(
  credentials: FeishuCredentials,
  fetchImpl: typeof fetch = fetch,
): FeishuClient {
  let cached: { token: string; expiresAt: number } | undefined;

  const token = async (): Promise<string> => {
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const response = await fetchImpl(
      `${FEISHU_ORIGIN}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const payload = (await response.json()) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (!response.ok || payload.code !== 0 || !payload.tenant_access_token) {
      throw new Error(`飞书应用凭证未通过校验：${payload.msg ?? response.status}`);
    }
    cached = {
      token: payload.tenant_access_token,
      expiresAt: Date.now() + (payload.expire ?? 7200) * 1000,
    };
    return cached.token;
  };

  const request = async <T>(path: string): Promise<T> => {
    const response = await fetchImpl(`${FEISHU_ORIGIN}${path}`, {
      headers: { authorization: `Bearer ${await token()}` },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json()) as { code?: number; msg?: string; data?: T };
    if (!response.ok || payload.code !== 0) {
      if (response.status === 403 || payload.code === 91402 || payload.code === 91403) {
        throw new Error("飞书应用没有这个文档的权限");
      }
      throw new Error(`飞书接口报错：${payload.msg ?? response.status}`);
    }
    return payload.data as T;
  };

  return {
    async bitable(appToken) {
      const tables: FeishuTable[] = [];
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
          const fieldsData = await request<{ items?: { field_name?: string }[] }>(
            `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(item.table_id)}/fields?page_size=100`,
          );
          const records = await request<{ total?: number }>(
            `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(item.table_id)}/records?page_size=1`,
          );
          tables.push({
            name: item.name ?? item.table_id,
            fields: (fieldsData.items ?? []).map((field) => field.field_name ?? "").filter(Boolean),
            rows: records.total ?? 0,
          });
        }
        if (!data.has_more || !data.page_token) break;
        pageToken = data.page_token;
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
    for (const table of tables) {
      rows += table.rows;
      fields += table.fields.length;
      nodes.push({
        path: table.name,
        parent: "",
        kind: "table",
        title: table.name,
        meta: { rows: table.rows, fields: table.fields.length },
        updatedAt: stamp,
      });
      for (const field of table.fields) {
        nodes.push({
          path: `${table.name}.${field}`,
          parent: table.name,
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
