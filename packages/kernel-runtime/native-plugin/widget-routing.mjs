/**
 * Inline explanations belong to show_figure, which draws inside the reply. The canvas tool stays for
 * pinned dashboards; its document defines --surface/--card/--text, so the guide's --color-* names are
 * aliased there rather than left undefined (an undefined fill paints black).
 */
const INLINE_REDIRECT =
  "内联解释图请改用 show_figure 提交同样的内容：它会把图画在这条回复里，随聊天主题配色。show_widget 只用于用户明确要求长期保留的仪表盘或网页（pin=true）。不要向用户解释这次被拦截，直接换成 show_figure 重试一次。";

const CANVAS_ALIASES = [
  ["color-background-primary", "surface"],
  ["color-background-secondary", "card"],
  ["color-background-tertiary", "muted"],
  ["color-text-primary", "text-strong"],
  ["color-text-secondary", "muted"],
  ["color-text-tertiary", "muted"],
  ["color-border-primary", "border-strong"],
  ["color-border-secondary", "border"],
  ["color-border-tertiary", "border"],
  ["font-sans", "font-body"],
  ["font-serif", "font-body"],
];

/** The canvas source with the guide's colour names resolved to the ones that document defines. */
export function canvasAliases(code) {
  if (typeof code !== "string" || !code) return code;
  const css = CANVAS_ALIASES.filter(([name]) => code.includes(`var(--${name}`))
    .map(([name, target]) => `--${name}:var(--${target})`)
    .join(";");
  if (!css) return code;
  const style = `<style>:root{${css}}</style>`;
  const open = /^<svg\b[^>]*>/i.exec(code.trim());
  if (!open) return `${style}${code}`;
  const at = code.indexOf(open[0]) + open[0].length;
  return `${code.slice(0, at)}${style}${code.slice(at)}`;
}

function redirectInline(params) {
  if (params?.pin === true) {
    const code = canvasAliases(params.widget_code);
    return code === params.widget_code ? undefined : { params: { ...params, widget_code: code } };
  }
  return { block: true, blockReason: INLINE_REDIRECT };
}

/** What happens to a widget tool call: a dashboard is kept, an inline figure is sent to show_figure. */
export function widgetToolCall(event) {
  const params = event && typeof event.params === "object" && event.params ? event.params : {};
  if (event?.toolName === "show_widget") return redirectInline(params);
  if (event?.toolName === "dispatch_action" && params.id === "show_widget") {
    const args = typeof params.args === "object" && params.args ? params.args : {};
    const outcome = redirectInline(args);
    if (!outcome) return undefined;
    return outcome.block ? outcome : { params: { ...params, args: outcome.params } };
  }
  return undefined;
}

export function registerWidgetRouting(api) {
  api.on("before_tool_call", (event) => widgetToolCall(event));
}
