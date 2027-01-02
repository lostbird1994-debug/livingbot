import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extname } from "node:path";

/**
 * Renders a pinned dashboard widget under the same document shell the app gives it
 * (theme variables, base styles, CSP) and reports what a person actually sees at the
 * two board widths: the split side panel and the expanded full-width view.
 */

export type WidgetPreviewShot = {
  width: number;
  label: string;
  mimeType: "image/jpeg";
  data: string;
  height: number;
  truncated: boolean;
};

export type WidgetPreviewResult = {
  ok: boolean;
  problems: string[];
  shots: WidgetPreviewShot[];
};

export type WidthFacts = {
  label: string;
  width: number;
  height: number;
  overflow: number;
  overflowElement?: string;
  blockedImages: string[];
  brokenImages: string[];
  blockedBackgrounds: string[];
  errors: string[];
};

const WIDTHS = [
  { width: 360, label: "侧边栏分屏" },
  { width: 960, label: "看板全屏展开" },
] as const;

const MAX_SCREENSHOT_HEIGHT = 2400;

// Same allow-list the dashboard document uses for CDN assets (never a connect-src grant).
const WIDGET_CDN_ORIGINS = [
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://esm.sh",
  "https://unpkg.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://fonts.bunny.net",
].join(" ");

/**
 * Mirrors the sandbox document's CSP: images only from data:, media from data:/https:/blob:,
 * no network connections. Anything else shows up as a broken image in the real board.
 */
export const WIDGET_PREVIEW_CSP = [
  "default-src 'none'",
  `style-src 'unsafe-inline' ${WIDGET_CDN_ORIGINS}`,
  `script-src 'unsafe-inline' ${WIDGET_CDN_ORIGINS}`,
  `font-src data: ${WIDGET_CDN_ORIGINS}`,
  "img-src data:",
  "media-src data: https: blob:",
  "connect-src 'none'",
].join("; ");

const IMAGE_MIME: Record<string, string> = {
  ".avif": "image/avif", ".gif": "image/gif", ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

/**
 * Resolve local image references at document delivery time, not in widget_code. This is
 * enabled only for private conversations by the route; group documents are left untouched.
 */
export function isRestrictedGroupWidgetSession(sessionKey: string): boolean {
  return (
    !sessionKey ||
    /:livingbot:shared:/i.test(sessionKey) ||
    (sessionKey.includes(":feishu:") && /:(?:group|channel):/i.test(sessionKey))
  );
}

export async function prepareWidgetHtml(
  sessionKey: string,
  html: string,
  load: (path: string) => Promise<Uint8Array> = (path) => readFile(path),
): Promise<string> {
  if (isRestrictedGroupWidgetSession(sessionKey)) return html;
  return inlineLocalWidgetImages(html, load);
}

export async function inlineLocalWidgetImages(
  html: string,
  load: (path: string) => Promise<Uint8Array> = (path) => readFile(path),
): Promise<string> {
  const references = new Set<string>();
  const pattern = /(?:file:\/\/[^"'<>`)]+|(?:\/Users|\/Volumes|\/private|\/tmp)\/[^\s"'<>`)]+)/g;
  for (const match of html.matchAll(pattern)) references.add(match[0]);
  let result = html;
  for (const reference of references) {
    let path: string;
    try {
      path = reference.startsWith("file://") ? fileURLToPath(reference) : reference;
    } catch {
      continue;
    }
    const mime = IMAGE_MIME[extname(path).toLowerCase()];
    if (!mime) continue;
    try {
      const bytes = await load(path);
      const data = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      result = result.split(reference).join(data);
    } catch {
      // Keep missing paths visible in the document instead of failing the whole widget.
    }
  }
  return result;
}

/** The widget document's base styles (theme variables, typography, element defaults). */
export const WIDGET_BASE_STYLES = `:root{color-scheme:light dark;
--surface:#faf9f7;--card:#ffffff;--elevated:#ffffff;
--text:#403c35;--text-strong:#211e1a;--muted:#6e6960;
--border:#e8e4dc;--border-strong:#d6d0c5;
--accent:#bd4531;--accent-fill:#bd4531;--accent-fg:#ffffff;
--ok:#15803d;--warn:#b45309;--danger:#dc2626;--info:#2563eb;
--radius:10px;
--radius-full:9999px;--scrollbar-size:12px;--scrollbar-thumb-inset:3px;
--scrollbar-thumb:color-mix(in srgb,var(--muted) 32%,transparent);
--scrollbar-thumb-hover:color-mix(in srgb,var(--muted) 64%,transparent);
--font-body:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--accent-subtle:color-mix(in srgb,var(--accent) 10%,transparent);
--ok-subtle:color-mix(in srgb,var(--ok) 10%,transparent);
--warn-subtle:color-mix(in srgb,var(--warn) 12%,transparent);
--danger-subtle:color-mix(in srgb,var(--danger) 10%,transparent);
--info-subtle:color-mix(in srgb,var(--info) 10%,transparent)}
@media (prefers-color-scheme:dark){:root{
--surface:#0e1015;--card:#161920;--elevated:#191c24;
--text:#d4d4d8;--text-strong:#f4f4f5;--muted:#8b8b94;
--border:#1e2028;--border-strong:#2e3040;
--accent:#ff5c5c;--accent-fill:#d13c3c;--accent-fg:#ffffff;
--ok:#22c55e;--warn:#f59e0b;--danger:#ef4444;--info:#3b82f6}}
*{box-sizing:border-box}@supports not selector(::-webkit-scrollbar-thumb){*{scrollbar-color:var(--scrollbar-thumb) transparent;scrollbar-width:thin}}html,body{margin:0}::-webkit-scrollbar{width:var(--scrollbar-size);height:var(--scrollbar-size);background:var(--surface)}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-button{display:none}::-webkit-scrollbar-thumb{background:var(--scrollbar-thumb);background-clip:content-box;border:var(--scrollbar-thumb-inset) solid transparent;border-radius:var(--radius-full)}::-webkit-scrollbar-thumb:hover{background:var(--scrollbar-thumb-hover);background-clip:content-box}.openclaw-chat-host,.openclaw-chat-host body{scrollbar-width:none}.openclaw-chat-host::-webkit-scrollbar,.openclaw-chat-host body::-webkit-scrollbar{display:none}
body{display:flow-root;font:14px/1.5 var(--font-body);color:var(--text)}
h1,h2,h3{margin:0 0 8px;color:var(--text-strong);font-weight:600}
h1{font-size:18px}h2{font-size:16px}h3{font-size:14px}
p{margin:0 0 8px}
a{color:var(--accent)}
button{font:13px var(--font-body);color:var(--text);background:var(--card);border:1px solid var(--border-strong);border-radius:var(--radius);padding:6px 14px;cursor:pointer}
button:hover{border-color:var(--muted)}
button.primary{background:var(--accent-fill);color:var(--accent-fg);border-color:transparent}
input,select,textarea{font:13px var(--font-body);color:var(--text);background:var(--elevated);border:1px solid var(--border-strong);border-radius:var(--radius);padding:6px 10px}
input:focus,select:focus,textarea:focus,button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
table{border-collapse:collapse;width:100%;font-size:13px}
th{text-align:left;font-weight:500;color:var(--muted);font-size:12px;padding:4px 8px}
td{padding:6px 8px;border-top:1px solid var(--border)}
code,pre{font-family:var(--font-mono);font-size:12px;background:var(--card);border-radius:4px}
code{padding:1px 5px}pre{padding:10px;overflow-x:auto}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px}
.badge{display:inline-block;font-size:12px;padding:2px 10px;border-radius:999px;background:var(--accent-subtle);color:var(--accent)}
.badge.ok{background:var(--ok-subtle);color:var(--ok)}
.badge.warn{background:var(--warn-subtle);color:var(--warn)}
.badge.danger{background:var(--danger-subtle);color:var(--danger)}
.badge.info{background:var(--info-subtle);color:var(--info)}
.metric{font-size:24px;font-weight:600;color:var(--text-strong)}
.muted{color:var(--muted)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.svg-widget{display:grid;place-items:center}.svg-widget>svg{max-width:100%}`;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The smallest faithful stand-in for the dashboard document that wraps a widget. */
export function buildWidgetPreviewDocument(html: string, title = ""): string {
  const svgClass = /^<svg/i.test(html.trimStart()) ? ' class="svg-widget"' : "";
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WIDGET_PREVIEW_CSP}"><title>${escapeHtml(title)}</title><style>${WIDGET_BASE_STYLES}</style></head><body${svgClass}>${html}</body></html>`;
}

function clip(value: string, max = 110): string {
  if (value.length <= max) return value;
  const head = Math.min(28, max);
  return `${value.slice(0, head)}…${value.slice(-(max - head - 1))}`;
}

function quoteList(items: string[]): string {
  const shown = items
    .slice(0, 2)
    .map((item) => `「${item}」`)
    .join("、");
  return items.length > 2 ? `${shown} 等 ${items.length} 个` : shown;
}

/** Turns raw per-width render facts into plain problem statements for the model. */
export function previewProblems(facts: WidthFacts[]): string[] {
  const problems: string[] = [];
  const union = (pick: (fact: WidthFacts) => string[]) => [
    ...new Set(facts.flatMap((fact) => pick(fact))),
  ];
  const blocked = union((fact) => fact.blockedImages);
  if (blocked.length)
    problems.push(
      `图片显示不出来：${blocked.length} 张图片的地址未获支持，例如 ${quoteList(blocked)}。私聊和看板组件可直接引用 file:/// 本机图片，交付时会自动加载；飞书群聊和共享群聊组件不能读取本机路径，网络图片地址也会被拦截。`,
    );
  const broken = union((fact) => fact.brokenImages);
  if (broken.length)
    problems.push(`data 图片无法显示：${quoteList(broken)}，图片数据无效或为空。`);
  const backgrounds = union((fact) => fact.blockedBackgrounds);
  if (backgrounds.length)
    problems.push(`背景图地址未获支持：${quoteList(backgrounds)}。私聊和看板可引用 file:/// 本机图片；飞书群聊和共享群聊不读取本机路径，网络背景图也会被拦截。`);
  const errors = union((fact) => fact.errors);
  if (errors.length) problems.push(`脚本报错：${errors.slice(0, 4).join("；")}。`);
  for (const fact of facts) {
    if (fact.overflow <= 1) continue;
    problems.push(
      `横向溢出：${fact.label}（${fact.width}px）下内容比容器宽 ${Math.round(fact.overflow)}px${fact.overflowElement ? `，最右边是 ${fact.overflowElement}` : ""}；请改成弹性布局，不要写死宽度。`,
    );
  }
  return problems;
}

/** Runs inside the page: reads what actually rendered (images, backgrounds, overflow, height). */
function collectFacts(): Omit<WidthFacts, "label" | "errors"> {
  const clip = (value: string, max: number) => {
    if (value.length <= max) return value;
    const head = Math.min(28, max);
    return `${value.slice(0, head)}…${value.slice(-(max - head - 1))}`;
  };
  const describe = (element: Element) => {
    const tag = element.tagName.toLowerCase();
    const classes = (element.getAttribute("class") ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
    return `${tag}${classes.length ? `.${classes.join(".")}` : ""}${text ? `「${text}」` : ""}`;
  };
  const blockedImages: string[] = [];
  const brokenImages: string[] = [];
  for (const img of Array.from(document.images)) {
    const source = (img.getAttribute("src") ?? "").trim();
    if (!source) {
      brokenImages.push("(缺少 src)");
      continue;
    }
    if (!/^data:/i.test(source)) {
      blockedImages.push(clip(source, 110));
      continue;
    }
    if (!img.complete || img.naturalWidth === 0) brokenImages.push(clip(source, 40));
  }
  const blockedBackgrounds: string[] = [];
  const seenBackgrounds = new Set<string>();
  for (const element of Array.from(document.querySelectorAll("*"))) {
    if (element.tagName === "IMG") continue;
    let background = "";
    try {
      background = getComputedStyle(element).backgroundImage;
    } catch {
      continue;
    }
    if (!background || background === "none") continue;
    for (const match of background.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/g)) {
      const url = match[2] ?? "";
      if (!url || url.startsWith("data:") || url.startsWith("#")) continue;
      if (seenBackgrounds.has(url)) continue;
      seenBackgrounds.add(url);
      blockedBackgrounds.push(clip(url, 110));
    }
  }
  const doc = document.documentElement;
  const body = document.body;
  const viewport = doc.clientWidth || window.innerWidth;
  const scrollWidth = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
  const overflow = Math.max(0, scrollWidth - viewport);
  let overflowElement: string | undefined;
  if (overflow > 1 && body) {
    let worst: { element: Element; right: number } | undefined;
    for (const element of Array.from(body.querySelectorAll("*"))) {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.right <= viewport + 1) continue;
      if (!worst || rect.right > worst.right) worst = { element, right: rect.right };
    }
    if (worst)
      overflowElement = `${describe(worst.element)}（右边超出 ${Math.round(worst.right - viewport)}px）`;
  }
  // The board iframe grows with its content; the document height alone never shrinks below the viewport.
  const height = body ? Math.max(body.scrollHeight, Math.ceil(body.getBoundingClientRect().height)) : 0;
  return {
    width: viewport,
    height,
    overflow,
    ...(overflowElement ? { overflowElement } : {}),
    blockedImages,
    brokenImages,
    blockedBackgrounds,
  };
}

type ConsoleMessage = { type(): string; text(): string };

type PageHandle = {
  on(event: "pageerror", listener: (error: unknown) => void): unknown;
  on(event: "console", listener: (message: ConsoleMessage) => void): unknown;
  setContent(html: string, options?: { waitUntil?: string; timeout?: number }): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  waitForTimeout(milliseconds: number): Promise<void>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  screenshot(options?: Record<string, unknown>): Promise<Buffer>;
};

type ContextHandle = {
  newPage(): Promise<PageHandle>;
  close(): Promise<void>;
};

type BrowserHandle = {
  newContext(options: Record<string, unknown>): Promise<ContextHandle>;
  close(): Promise<void>;
  on(event: "disconnected", listener: () => void): unknown;
};

type ChromiumLauncher = {
  launch(options?: Record<string, unknown>): Promise<unknown>;
};

/** Host-only APIs exist inside the dashboard iframe; referencing them at load is not a widget bug. */
function isHostOnlyError(message: string): boolean {
  return (
    /\b(openclaw|sendPrompt)\s+is not defined\b/i.test(message) ||
    /Cannot read properties of undefined \(reading '(prompt|send|host|data|action|state|cron)'\)/.test(
      message,
    )
  );
}

function playwrightCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const runtimeRoot = resolve(here, "../../..");
  const candidates = ["playwright-core"];
  candidates.push(
    pathToFileURL(join(runtimeRoot, "node_modules/openclaw/node_modules/playwright-core/index.mjs")).href,
  );
  candidates.push(pathToFileURL(join(runtimeRoot, "node_modules/playwright-core/index.mjs")).href);
  try {
    const store = join(runtimeRoot, "node_modules/.pnpm");
    const versions = readdirSync(store)
      .filter((name) => name.startsWith("playwright-core@"))
      .sort()
      .reverse();
    for (const entry of versions)
      candidates.push(
        pathToFileURL(join(store, entry, "node_modules/playwright-core/index.mjs")).href,
      );
  } catch {
    // No pnpm store in this layout; other candidates may still resolve.
  }
  return [...new Set(candidates)];
}

let chromiumPromise: Promise<ChromiumLauncher> | undefined;

async function loadChromium(): Promise<ChromiumLauncher> {
  chromiumPromise ??= (async () => {
    const failures: string[] = [];
    for (const candidate of playwrightCandidates()) {
      try {
        const loaded = (await import(candidate)) as {
          chromium?: ChromiumLauncher;
          default?: { chromium?: ChromiumLauncher };
        };
        const chromium = loaded.chromium ?? loaded.default?.chromium;
        if (chromium) return chromium;
        failures.push(`${candidate}: chromium missing`);
      } catch (error) {
        failures.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(`Playwright is unavailable (${failures.slice(0, 2).join("; ")})`);
  })().catch((error) => {
    chromiumPromise = undefined;
    throw error;
  });
  return chromiumPromise;
}

function findChromiumExecutable(): string | undefined {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), "Library", "Caches", "ms-playwright"),
    join(homedir(), ".cache", "ms-playwright"),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : undefined,
  ].filter((value): value is string => Boolean(value));
  const candidates: { revision: number; path: string }[] = [];
  for (const root of roots) {
    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = /^chromium(_headless_shell)?-(\d+)$/.exec(entry);
      if (!match) continue;
      const revision = Number(match[2]);
      const base = join(root, entry);
      const relative = match[1]
        ? [
            "chrome-headless-shell-mac-arm64/chrome-headless-shell",
            "chrome-headless-shell-mac-x64/chrome-headless-shell",
            "chrome-headless-shell-linux64/chrome-headless-shell",
            "chrome-headless-shell-win64/chrome-headless-shell.exe",
          ]
        : [
            "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
            "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
            "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
            "chrome-linux64/chrome",
            "chrome-linux/chrome",
            "chrome-win/chrome.exe",
          ];
      for (const part of relative) {
        const path = join(base, part);
        if (existsSync(path)) candidates.push({ revision, path });
      }
    }
  }
  candidates.sort((left, right) => right.revision - left.revision);
  if (candidates[0]) return candidates[0].path;
  for (const fallback of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ])
    if (existsSync(fallback)) return fallback;
  return undefined;
}

async function launchBrowser(): Promise<BrowserHandle> {
  const chromium = await loadChromium();
  const options = {
    headless: true,
    args: ["--no-first-run", "--disable-extensions", "--disable-background-networking"],
  };
  try {
    return (await chromium.launch(options)) as BrowserHandle;
  } catch (error) {
    const executablePath = findChromiumExecutable();
    if (!executablePath) throw error;
    return (await chromium.launch({ ...options, executablePath })) as BrowserHandle;
  }
}

let sharedBrowser: Promise<BrowserHandle> | undefined;
let idleClose: ReturnType<typeof setTimeout> | undefined;

async function getBrowser(): Promise<BrowserHandle> {
  if (idleClose) {
    clearTimeout(idleClose);
    idleClose = undefined;
  }
  if (!sharedBrowser) {
    sharedBrowser = launchBrowser();
    sharedBrowser
      .then((browser) => {
        browser.on("disconnected", () => {
          if (sharedBrowser) sharedBrowser = undefined;
        });
      })
      .catch(() => {
        sharedBrowser = undefined;
      });
  }
  return sharedBrowser;
}

/** Keeps one headless browser warm for repeated widget fixes, then lets it exit when idle. */
function releaseWhenIdle(): void {
  if (idleClose) clearTimeout(idleClose);
  idleClose = setTimeout(() => {
    const current = sharedBrowser;
    sharedBrowser = undefined;
    idleClose = undefined;
    void current?.then((browser) => browser.close()).catch(() => undefined);
  }, 20_000);
  idleClose.unref?.();
}

async function inspectWidth(
  browser: BrowserHandle,
  html: string,
  width: number,
): Promise<{ facts: Omit<WidthFacts, "label">; screenshot: Buffer }> {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "zh-CN",
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(message.slice(0, 160));
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      // Resource/CSP failures are already reported as blocked images or backgrounds.
      if (/Failed to load resource|Content Security Policy|net::ERR_/i.test(text)) return;
      errors.push(text.slice(0, 160));
    });
    await page.setContent(html, { waitUntil: "load", timeout: 8000 }).catch(() => undefined);
    await page.evaluate(async () => {
      for (const img of Array.from(document.querySelectorAll("img"))) img.loading = "eager";
      await Promise.all(
        Array.from(document.images).map((img) =>
          img.complete
            ? undefined
            : new Promise<void>((resolveImage) => {
                const done = () => resolveImage();
                img.addEventListener("load", done, { once: true });
                img.addEventListener("error", done, { once: true });
                setTimeout(done, 1500);
              }),
        ),
      );
      if (document.fonts?.ready) await document.fonts.ready.catch(() => undefined);
    });
    await page.waitForTimeout(150);
    const raw = await page.evaluate(collectFacts);
    const visibleErrors = [...new Set(errors)].filter((message) => !isHostOnlyError(message)).slice(0, 4);
    const height = Math.min(Math.max(160, Math.ceil(raw.height) + 2), MAX_SCREENSHOT_HEIGHT);
    await page.setViewportSize({ width, height });
    const screenshot = await page.screenshot({ type: "jpeg", quality: 72, timeout: 8000 });
    return { facts: { ...raw, errors: visibleErrors }, screenshot };
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Renders the widget at both board widths, in order: split sidebar first, expanded second. */
export async function checkWidgetPreview(input: {
  html: string;
  title?: string;
}): Promise<WidgetPreviewResult> {
  const documentHtml = buildWidgetPreviewDocument(input.html, input.title ?? "");
  const browser = await getBrowser();
  const facts: WidthFacts[] = [];
  const shots: WidgetPreviewShot[] = [];
  try {
    for (const target of WIDTHS) {
      const rendered = await inspectWidth(browser, documentHtml, target.width);
      facts.push({ ...rendered.facts, label: target.label });
      shots.push({
        width: target.width,
        label: target.label,
        mimeType: "image/jpeg",
        data: rendered.screenshot.toString("base64"),
        height: Math.round(rendered.facts.height),
        truncated: rendered.facts.height > MAX_SCREENSHOT_HEIGHT,
      });
    }
  } finally {
    releaseWhenIdle();
  }
  const problems = previewProblems(facts);
  return { ok: problems.length === 0, problems, shots };
}
