import type { ThreadMessage } from "@livingbot/contracts";
import { copyableMessageText } from "./message-text";

/** A title long enough to identify the turn in a tab, short enough to keep the file name sane. */
export function turnSnapshotTitle(message: ThreadMessage): string {
  const firstLine = copyableMessageText(message).replace(/\s+/g, " ").trim();
  if (!firstLine) return "Conversation";
  const characters = Array.from(firstLine);
  return characters.length > 60 ? `${characters.slice(0, 60).join("")}…` : firstLine;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The page's own rules, so the snapshot keeps the look it had here without shipping another
 * file. A stylesheet from another origin cannot be read; those rules are simply absent.
 */
function pageStyles(): string {
  const chunks: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) chunks.push(rule.cssText);
  }
  return chunks.join("\n");
}

/** Controls and popovers mean nothing in a still page, and their markup confuses a reader. */
function pruneSnapshot(node: HTMLElement): void {
  const removable = node.querySelectorAll(
    '[data-testid="message-hover-actions"], button, [role="menu"], [role="dialog"], [data-radix-popper-content-wrapper], [data-testid="quote-selection-button"]',
  );
  for (const element of Array.from(removable)) element.remove();
  for (const element of Array.from(
    node.querySelectorAll<HTMLElement>(
      "[data-message-id], [data-turn-anchor], [data-turn-of], [data-quote-message-id]",
    ),
  )) {
    element.removeAttribute("data-message-id");
    element.removeAttribute("data-turn-anchor");
    element.removeAttribute("data-turn-of");
    element.removeAttribute("data-quote-message-id");
  }
}

/** The cloned markup of one turn, ordered as it reads on the page. */
function turnMarkup(turnId: string): string | null {
  const selector = `[data-turn-of="${CSS.escape(turnId)}"]`;
  const first = document.querySelector<HTMLElement>(selector);
  // Only the transcript this turn was drawn in: other panels may show the same thread.
  const parent = first?.parentElement;
  if (!first || !parent) return null;
  const nodes = Array.from(parent.querySelectorAll<HTMLElement>(selector));
  if (nodes.length === 0) return null;
  const wrapper = document.createElement("div");
  for (const node of nodes) {
    const clone = node.cloneNode(true) as HTMLElement;
    pruneSnapshot(clone);
    clone.removeAttribute("data-turn-of");
    wrapper.append(clone);
  }
  return wrapper.innerHTML;
}

/**
 * A single HTML file for one turn: the same markup and rules this page uses, with no scripts,
 * no server and no second file. Returns the document text, or null when the turn is not drawn.
 */
export function buildTurnSnapshotHtml(input: { turnId: string; title: string }): string | null {
  const markup = turnMarkup(input.turnId);
  if (!markup) return null;
  const lang = document.documentElement.lang || "zh-CN";
  return `<!doctype html>
<html lang="${escapeHtml(lang)}" class="${escapeHtml(document.documentElement.className)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.title)}</title>
<style>
${pageStyles()}
html, body { margin: 0; }
body { padding: 48px 20px; background: var(--background, #fff); color: var(--foreground, #111); }
.rk-snapshot { max-width: 52rem; margin: 0 auto; }
.rk-snapshot-footer { max-width: 52rem; margin: 40px auto 0; font-size: 12px; text-align: center; color: var(--muted-foreground, #888); }
</style>
</head>
<body class="${escapeHtml(document.body.className)}">
<main class="rk-snapshot">${markup}</main>
<p class="rk-snapshot-footer">${escapeHtml(input.title)}</p>
</body>
</html>`;
}

/** A file name every desktop OS accepts, built from the turn's title. */
export function turnSnapshotFileName(title: string): string {
  const base = title
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Windows drops trailing dots and spaces, so keep them out of the name itself.
    .replace(/[. ]+$/g, "");
  return `${base || "conversation"}.html`;
}

/**
 * Saves the turn as one self-contained HTML file: the reader gets a page they can open,
 * keep or send, not text they still have to paste into a file.
 */
export function downloadTurnSnapshot(input: { turnId: string; title: string }): boolean {
  const html = buildTurnSnapshotHtml(input);
  if (!html) return false;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = turnSnapshotFileName(input.title);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Hold the URL until the browser has taken the file, then free it.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
