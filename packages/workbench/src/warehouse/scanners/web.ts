import { normalizeUrl } from "../links.ts";
import type { MapNode, ScanResult } from "../types.ts";

export type FetchText = (url: string) => Promise<{ status: number; body: string }>;

function cleanText(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Build a page skeleton from raw HTML: the title, its small headings as sections, and
 * same-origin links in page order. The body text itself is never stored.
 */
export function parseWebPage(
  baseUrl: string,
  html: string,
  now: () => number = Date.now,
): { title: string; nodes: MapNode[]; stats: Record<string, number> } {
  const stamp = new Date(now()).toISOString();
  const base = new URL(baseUrl);
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? "";
  const title = cleanText(titleTag) || cleanText(h1) || base.hostname;

  const nodes: MapNode[] = [];
  const headings: string[] = [];
  for (const match of html.matchAll(/<h([123])[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const text = cleanText(match[2] ?? "");
    if (text && !headings.includes(text)) headings.push(text);
    if (headings.length >= 40) break;
  }
  headings.forEach((text, index) => {
    nodes.push({
      path: `section-${index + 1}`,
      parent: "",
      kind: "page",
      title: text.slice(0, 120),
      updatedAt: stamp,
    });
  });

  const self = normalizeUrl(baseUrl);
  const seen = new Set<string>();
  let links = 0;
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let target: URL;
    try {
      target = new URL(match[1]!, base);
    } catch {
      continue;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") continue;
    if (target.origin !== base.origin) continue;
    let url: string;
    try {
      url = normalizeUrl(target.toString());
    } catch {
      continue;
    }
    if (url === self || seen.has(url)) continue;
    seen.add(url);
    const label = cleanText(match[2] ?? "") || url;
    links++;
    nodes.push({
      path: `link-${links}`,
      parent: "",
      kind: "link",
      title: label.slice(0, 120),
      meta: { url },
      updatedAt: stamp,
    });
    if (links >= 30) break;
  }
  return { title, nodes, stats: { headings: headings.length, links } };
}

/** A Feishu login page served in place of the page that was asked for. */
export function looksLikeFeishuLogin(html: string): boolean {
  return (
    /suite-passport/i.test(html) ||
    /passport\.feishu\.cn/i.test(html) ||
    /accounts\.feishu\.cn\/oauth/i.test(html) ||
    /open\.feishu\.cn\/open-apis\/authen\/v1\/authorize/i.test(html)
  );
}

/** Fetch one page and return its skeleton; a failed fetch is a partial scan with a reason. */
export async function scanWeb(
  locator: string,
  fetchText: FetchText,
  now: () => number = Date.now,
): Promise<ScanResult> {
  let response: Awaited<ReturnType<FetchText>>;
  try {
    response = await fetchText(locator);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      nodes: [],
      stats: { headings: 0, links: 0 },
      missed: 1,
      error: `打不开这个网页：${message}`,
    };
  }
  if (response.status < 200 || response.status >= 400) {
    return {
      nodes: [],
      stats: { headings: 0, links: 0 },
      missed: 1,
      error: `网页返回 ${response.status}`,
    };
  }
  if (looksLikeFeishuLogin(response.body)) {
    return {
      nodes: [],
      stats: { headings: 0, links: 0 },
      missed: 1,
      error: "这个网页需要登录飞书才能看，资料仓库读不到里面的内容",
    };
  }
  const parsed = parseWebPage(locator, response.body, now);
  return {
    nodes: parsed.nodes,
    stats: parsed.stats,
    meta: { title: parsed.title },
    missed: 0,
  };
}

/** Plain fetch fallback (SSRF-guarded fetcher is wired by the app). Capped at 5 MB and 15 s. */
export async function defaultFetchText(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
  const text = await response.text();
  return { status: response.status, body: text.slice(0, 5 * 1024 * 1024) };
}
