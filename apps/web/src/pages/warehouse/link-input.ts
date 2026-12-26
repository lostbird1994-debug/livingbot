import type { SourceKind } from "./types";

export type LinkGuess =
  | { ok: true; kind: "web" | "feishu_bitable" | "feishu_doc" | "miaoda"; name: string }
  | { ok: false; error: string };

function isFeishuHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn") ||
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com")
  );
}

function isMiaodaHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "feishuapp.com" ||
    host.endsWith(".feishuapp.com") ||
    host === "feishuapp.cn" ||
    host.endsWith(".feishuapp.cn")
  );
}

function isLocalAddress(hostname: string): boolean {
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
 * Front-end preview of what the backend will decide for a pasted link, so the
 * add dialog can reject broken / local links before showing the small form.
 */
export function classifyLinkInput(raw: string): LinkGuess {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "链接是空的" };
  let url: URL;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: "这不是一个有效的链接" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "只支持 http 或 https 链接" };
  }
  if (isFeishuHost(url.hostname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    for (let index = 0; index < parts.length - 1; index++) {
      const section = parts[index];
      if (section === "base") return { ok: true, kind: "feishu_bitable", name: "新多维表格" };
      if (section === "wiki" || section === "docx" || section === "docs") {
        return { ok: true, kind: "feishu_doc", name: "新飞书文档" };
      }
    }
    return { ok: false, error: "先支持飞书文档和多维表格的链接" };
  }
  if (isLocalAddress(url.hostname)) {
    return { ok: false, error: "这个地址是本机或内网地址，收不进来" };
  }
  const host = url.hostname.replace(/^www\./i, "");
  if (isMiaodaHost(url.hostname)) return { ok: true, kind: "miaoda", name: host || "妙搭应用" };
  return { ok: true, kind: "web", name: host || "新网页" };
}

export function linkKindLabel(kind: SourceKind): string {
  if (kind === "feishu_bitable") return "飞书表格";
  if (kind === "feishu_doc") return "飞书文档";
  if (kind === "miaoda") return "妙搭应用";
  return "网页";
}
