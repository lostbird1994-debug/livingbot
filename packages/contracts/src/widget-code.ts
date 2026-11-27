/**
 * Theme variables the in-reply renderer defines (see chat-ui's widget document). A var() that is
 * neither known to a renderer nor declared in the fragment itself paints the SVG default, black.
 */
export const WIDGET_THEME_VARIABLES = [
  "color-background-primary",
  "color-background-secondary",
  "color-background-tertiary",
  "color-background-info",
  "color-background-success",
  "color-background-warning",
  "color-background-danger",
  "color-text-primary",
  "color-text-secondary",
  "color-text-tertiary",
  "color-text-info",
  "color-text-success",
  "color-text-warning",
  "color-text-danger",
  "color-border-primary",
  "color-border-secondary",
  "color-border-tertiary",
  "color-border-info",
  "color-border-success",
  "color-border-warning",
  "color-border-danger",
  "font-sans",
  "font-serif",
  "font-mono",
  "border-radius-md",
  "border-radius-lg",
  "border-radius-xl",
] as const;

/** Theme variables the desktop kernel's canvas document defines for the same roles. */
export const WIDGET_CANVAS_VARIABLES = [
  "surface",
  "card",
  "elevated",
  "text",
  "text-strong",
  "muted",
  "border",
  "border-strong",
  "accent",
  "accent-fill",
  "accent-fg",
  "ok",
  "warn",
  "danger",
  "info",
  "font-body",
  "font-mono",
  "radius",
  "radius-full",
] as const;

const THEME_VARIABLES = new Set<string>([...WIDGET_THEME_VARIABLES, ...WIDGET_CANVAS_VARIABLES]);

/** Variables the fragment declares itself, such as `:root{--lane:...}` or `style="--gap:8px"`. */
function declaredVariables(code: string): Set<string> {
  return new Set([...code.matchAll(/--([\w-]+)\s*:/g)].map((match) => match[1]!));
}

/**
 * A var() with a fallback still paints a readable colour when the name is unknown; one without a
 * fallback turns the shape black and, for text, invisible.
 */
function unknownVariables(code: string): string[] {
  const declared = declaredVariables(code);
  const unknown = new Set<string>();
  for (const match of code.matchAll(/var\(\s*--([\w-]+)\s*(,)?/g))
    if (!match[2] && !THEME_VARIABLES.has(match[1]!) && !declared.has(match[1]!))
      unknown.add(match[1]!);
  return [...unknown];
}

/** Input guidance checks; the isolated browser host remains the execution boundary. */
export function validateWidgetCode(code: string, format: "svg" | "html"): string | undefined {
  if (/<(?:!doctype|html|head|body|base|meta|iframe|object|embed|form)\b/i.test(code))
    return "Provide a fragment without document wrappers, nested browsing contexts or forms.";
  if (/\b(?:localStorage|sessionStorage|document\.cookie)\b/.test(code))
    return "Widgets have no persistent browser storage or cookies. Keep state in memory.";
  if (/position\s*:\s*fixed\b/i.test(code))
    return "Use in-flow layout instead of fixed positioning.";
  const unknown = unknownVariables(code);
  if (unknown.length)
    return `Neither renderer defines ${unknown.map((name) => `--${name}`).join(", ")}. Use the in-reply palette (--color-background-{primary,secondary,tertiary,info,success,warning,danger}, --color-text-{…}, --color-border-{…}, --font-{sans,serif,mono}, --border-radius-{md,lg,xl}), the canvas palette (--surface, --card, --elevated, --text, --text-strong, --muted, --border, --border-strong, --accent, --ok, --warn, --danger, --info, --font-body), declare the variable in the fragment, or supply a fallback: var(--name, #808080). An undefined variable paints black.`;
  if (
    format === "svg" &&
    (!/^<svg\b/i.test(code.trim()) ||
      (code.match(/<svg\b/gi) ?? []).length !== 1 ||
      !/viewBox\s*=\s*["']0\s+0\s+680\s+[\d.]+["']/i.test(code))
  )
    return "Provide one SVG with viewBox='0 0 680 H'.";
  return undefined;
}
