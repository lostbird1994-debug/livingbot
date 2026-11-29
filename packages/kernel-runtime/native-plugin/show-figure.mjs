/**
 * The in-reply visual tool. The drawing is stored by the workbench host and the reply carries only
 * a short reference, so a large figure never travels through message text (which is length-capped).
 */
import { guidelinesRead } from "./visual-guidelines.mjs";

export const SHOW_FIGURE_FENCE = "livingbot-visual";

const WRAPPER = /<(?:!doctype|html|head|body|base|meta|iframe|object|embed|form)\b/i;
const STORAGE = /\b(?:localStorage|sessionStorage|document\.cookie)\b/;
const FIXED = /position\s*:\s*fixed\b/i;
const SVG_VIEWBOX = /viewBox\s*=\s*["']0\s+0\s+680\s+[\d.]+["']/i;

/** Names the in-reply renderer defines; the parity test keeps this list equal to the contract's. */
export const THEME_VARIABLES = new Set([
  "color-background-primary", "color-background-secondary", "color-background-tertiary",
  "color-background-info", "color-background-success", "color-background-warning", "color-background-danger",
  "color-text-primary", "color-text-secondary", "color-text-tertiary",
  "color-text-info", "color-text-success", "color-text-warning", "color-text-danger",
  "color-border-primary", "color-border-secondary", "color-border-tertiary",
  "color-border-info", "color-border-success", "color-border-warning", "color-border-danger",
  "font-sans", "font-serif", "font-mono",
  "border-radius-md", "border-radius-lg", "border-radius-xl",
]);

function unknownVariable(code) {
  const declared = new Set([...code.matchAll(/--([\w-]+)\s*:/g)].map((match) => match[1]));
  for (const match of code.matchAll(/var\(\s*--([\w-]+)\s*(,)?/g))
    if (!match[2] && !THEME_VARIABLES.has(match[1]) && !declared.has(match[1])) return match[1];
  return undefined;
}

/** Same markup rules as the shared contract; the parity test keeps the two in step. */
export function markupIssue(code, format) {
  if (WRAPPER.test(code)) return "without document wrappers, nested browsing contexts or forms";
  if (STORAGE.test(code)) return "without browser storage or cookies";
  if (FIXED.test(code)) return "without fixed positioning";
  const unknown = unknownVariable(code);
  if (unknown) return `without an undefined variable (--${unknown} is not one this renderer defines)`;
  if (format === "svg" && (!/^<svg\b/i.test(code.trim()) ||
    (code.match(/<svg\b/gi) ?? []).length !== 1 || !SVG_VIEWBOX.test(code)))
    return "one SVG whose viewBox starts 0 0 680";
  return undefined;
}

export function loadingMessages(value) {
  let list = value;
  if (typeof value === "string") {
    try { list = JSON.parse(value); } catch { list = value.split(","); }
  }
  if (!Array.isArray(list)) return [];
  return list.map((item) => String(item).trim()).filter(Boolean);
}

/** Validates one tool call before anything is stored. */
export function prepareFigure(args) {
  const title = typeof args?.title === "string" ? args.title.trim() : "";
  const code = typeof args?.code === "string" ? args.code : "";
  if (!title || title.length > 100) return { error: "Provide a title of at most 100 characters." };
  if (!code.trim()) return { error: "Provide the SVG or HTML source." };
  if (code.length > 64_000) return { error: "Keep the source under 64,000 characters; split the idea." };
  const format = code.trim().startsWith("<svg") ? "svg" : "html";
  const issue = markupIssue(code, format);
  if (issue) return { error: `Provide ${issue}.` };
  return {
    figure: {
      title, description: title, code, format,
      loadingMessages: loadingMessages(args.loadingMessages),
    },
  };
}

/** The reply only needs this: a reference the renderer resolves against the workbench host. */
export function figureFence({ title, description, ref, messages = [] }) {
  const visual = {
    version: 1, kind: "figure", title, description, ref,
    ...(messages.length ? { loadingMessages: messages.slice(0, 4) } : {}),
  };
  return "```" + SHOW_FIGURE_FENCE + "\n" + JSON.stringify(visual) + "\n```";
}

export function registerShowFigure(api, endpoint, token) {
  api.registerTool({
    contextVersion: 2,
    create(context) {
      return {
      name: "show_figure",
      label: "插入图示",
      description:
        "Show visual content — SVG graphics, diagrams, charts or interactive HTML — that renders inline alongside your text response. " +
        "Call widget_guidelines (modules: diagram|mockup|interactive|chart|art) before your first show_figure call to load required design guidance. " +
        "code MUST be a raw SVG/HTML fragment (no <html>/<head>/<body>/<!DOCTYPE>); for SVG use a viewBox starting with \"0 0 680 \". " +
        "Call it directly rather than through dispatch_action.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["title", "code"],
        properties: {
          title: { type: "string", description: "Short title in the user's language." },
          code: { type: "string", description: "Raw SVG (viewBox starts 0 0 680 H) or an HTML fragment." },
          loadingMessages: {
            description: "Optional 1-4 short loading messages, as an array or JSON string.",
            anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }],
          },
        },
      },
      async execute(_id, args) {
        if (!guidelinesRead(context.runId))
          return {
            content: [{
              type: "text",
              text: "先调用 widget_guidelines（modules: [\"diagram\"]）读取设计规则，再画这张图。",
            }],
            isError: true,
          };
        const prepared = prepareFigure(args);
        if (prepared.error) return { content: [{ type: "text", text: prepared.error }], isError: true };
        let ref;
        try {
          const response = await fetch(new URL("/api/kernel/figures", endpoint), {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(prepared.figure),
          });
          if (!response.ok) throw new Error(String(response.status));
          ref = String((await response.json()).id ?? "");
        } catch (error) {
          return {
            content: [{
              type: "text",
              text: `无法保存这张图（${error instanceof Error ? error.message : error}）。请重试一次。`,
            }],
            isError: true,
          };
        }
        if (!ref) return { content: [{ type: "text", text: "无法保存这张图。请重试一次。" }], isError: true };
        // The figure reaches the reply through this result, so the model never copies a drawing.
        return {
          content: [{ type: "text", text: `图已插入这条回复：${prepared.figure.title}。不要重复源码或围栏，继续写正文。` }],
          details: { livingbotFigure: { id: ref, title: prepared.figure.title } },
        };
      },
      };
    },
  }, { name: "show_figure", workspaceAccess: false });
}
