import type { ReactNode } from "react";

export type OrganizePatch = {
  title?: string;
  tags?: string[];
  pitch?: string;
  guide?: string;
  botIds?: string[];
};

/** Strips bold markers and renders `inline code` spans. */
function inlineText(text: string): ReactNode {
  const clean = text.replace(/\*\*(.+?)\*\*/g, "$1");
  const parts = clean.split(/(`[^`]+`)/g);
  if (parts.length === 1) return clean;
  return parts.map((part, index) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code
        key={index}
        className="rounded bg-muted px-1 py-0.5 font-mono text-[12px] text-foreground/80"
      >
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

/** Lightweight Markdown rendering for the guide: headings, bullets, bold and paragraphs. */
export function GuideMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: Array<{ kind: "h" | "li" | "p"; text: string }> = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) blocks.push({ kind: "h", text: heading[2]! });
    else if (/^\s*[-*]\s+/.test(line))
      blocks.push({ kind: "li", text: line.replace(/^\s*[-*]\s+/, "") });
    else if (/^\s*\d+[.)]\s+/.test(line))
      blocks.push({ kind: "li", text: line.replace(/^\s*\d+[.)]\s+/, "") });
    else blocks.push({ kind: "p", text: line.trim() });
  }
  return (
    <div className="flex flex-col gap-1.5 text-[13px] leading-[1.65] text-foreground/90">
      {blocks.map((block, index) => {
        if (block.kind === "h") {
          return (
            <p
              key={index}
              className="m-0 mt-2 text-[13px] font-semibold text-foreground first:mt-0"
            >
              {inlineText(block.text)}
            </p>
          );
        }
        if (block.kind === "li") {
          return (
            <p key={index} className="m-0 flex gap-1.5 pl-1">
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <span>{inlineText(block.text)}</span>
            </p>
          );
        }
        return (
          <p key={index} className="m-0">
            {inlineText(block.text)}
          </p>
        );
      })}
    </div>
  );
}
