/**
 * The in-reply visual tool. Its WorkBuddy counterpart inserts the visual into the reply itself; the
 * kernel can only hand content back to the model, so this returns the fence the reply renderer
 * already understands and the model places it once.
 */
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

export function figureFence({ title, code, messages }) {
  const format = code.trim().startsWith("<svg") ? "svg" : "html";
  const visual = {
    version: 1, kind: "widget", title, description: title, format, code,
    ...(messages.length ? { loadingMessages: messages.slice(0, 4) } : {}),
  };
  return "```" + SHOW_FIGURE_FENCE + "\n" + JSON.stringify(visual).replace(/`/g, "\\u0060") + "\n```";
}

export function prepareFigure(args) {
  const title = typeof args?.title === "string" ? args.title.trim() : "";
  const code = typeof args?.code === "string" ? args.code : "";
  if (!title || title.length > 100) return { error: "Provide a title of at most 100 characters." };
  if (!code.trim()) return { error: "Provide the SVG or HTML source." };
  if (code.length > 64_000) return { error: "Keep the source under 64,000 characters; split the idea." };
  const issue = markupIssue(code, code.trim().startsWith("<svg") ? "svg" : "html");
  if (issue) return { error: `Provide ${issue}.` };
  const markdown = figureFence({ title, code, messages: loadingMessages(args.loadingMessages) });
  if (markdown.length > 96_000) return { error: "The figure is too large; split it into two." };
  return { markdown };
}

export function registerShowFigure(api) {
  api.registerTool(
    {
      name: "show_figure",
      label: "插入图示",
      description:
        "Render an explanatory SVG or interactive HTML inside the current reply. Use it for flowcharts, structure, comparisons and step-by-step explanations. It returns a fenced block you must paste into your reply exactly once, where the figure belongs; keep the surrounding prose outside it. Use the canvas show_widget only when the user asks for a persistent dashboard.",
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
        const prepared = prepareFigure(args);
        if (prepared.error)
          return { content: [{ type: "text", text: prepared.error }], isError: true };
        return {
          content: [{
            type: "text",
            text: "把下面整段原样放进本次回复（只放一次，放在对应说明之后；不要改写、不要另附源码）：\n\n" + prepared.markdown,
          }],
        };
      },
    },
    { name: "show_figure", workspaceAccess: false },
  );
}
