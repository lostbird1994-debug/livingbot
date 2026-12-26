export type LinkKind = "feishu_bitable" | "feishu_doc" | "web" | "miaoda";

/** Shown wherever a 妙搭 app cannot be read: it needs a Feishu login, not an app token. */
export const MIAODA_UNREADABLE = "妙搭应用需要登录飞书才能打开，资料仓库读不到里面的内容";

export type LinkClassification = { kind: LinkKind; locator: string };

function isFeishuHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn") ||
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com")
  );
}

/** Drop the fragment and trailing slash so the same page pasted twice is one locator. */
export function normalizeUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }
  return url.toString();
}

/** 妙搭 (Miaoda) apps are served on the tenant's feishuapp.com subdomain. */
export function isMiaodaHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "feishuapp.com" ||
    host.endsWith(".feishuapp.com") ||
    host === "feishuapp.cn" ||
    host.endsWith(".feishuapp.cn")
  );
}

/** Whether an already stored locator points at a 妙搭 app (heals sources saved as web). */
export function isMiaodaLink(locator: string): boolean {
  try {
    return isMiaodaHost(new URL(locator).hostname);
  } catch {
    return false;
  }
}

/** Literal localhost / LAN / link-local hosts, refused before any card is created. */
export function isLocalAddress(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!parts) return false;
  const a = Number(parts[1]);
  const b = Number(parts[2]);
  return (
    a === 0 ||
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

/**
 * Decide what a pasted link is. Feishu document and bitable links keep their kind;
 * every other web page is a generic `web` source the scanner builds a skeleton for.
 */
export function classifyLink(raw: string): LinkClassification | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: "链接是空的" };
  let url: URL;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    url = new URL(withScheme);
  } catch {
    return { error: "这不是一个有效的链接" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { error: "只支持 http 或 https 链接" };
  }
  if (isFeishuHost(url.hostname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    for (let index = 0; index < parts.length - 1; index++) {
      const section = parts[index];
      if (section === "base")
        return { kind: "feishu_bitable", locator: normalizeUrl(url.toString()) };
      if (section === "wiki") return { kind: "feishu_doc", locator: normalizeUrl(url.toString()) };
      if (section === "docx" || section === "docs") {
        return { kind: "feishu_doc", locator: normalizeUrl(url.toString()) };
      }
    }
    return { error: "先支持飞书文档和多维表格的链接" };
  }
  if (isLocalAddress(url.hostname)) {
    return { error: "这个地址是本机或内网地址，收不进来" };
  }
  if (isMiaodaHost(url.hostname)) {
    return { kind: "miaoda", locator: normalizeUrl(url.toString()) };
  }
  return { kind: "web", locator: normalizeUrl(url.toString()) };
}

/** Which Feishu object a link points at: a bitable app, a docx doc, or a wiki node. */
export function feishuTarget(
  locator: string,
): { type: "base" | "docx" | "wiki"; token: string } | null {
  let url: URL;
  try {
    url = new URL(locator);
  } catch {
    return null;
  }
  if (!isFeishuHost(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  for (let index = 0; index < parts.length - 1; index++) {
    const section = parts[index];
    const token = parts[index + 1]!;
    if (section === "base") return { type: "base", token };
    if (section === "wiki") return { type: "wiki", token };
    if (section === "docx" || section === "docs") return { type: "docx", token };
  }
  return null;
}
