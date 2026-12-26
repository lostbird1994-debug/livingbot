import type { Bot } from "@livingbot/contracts";
import { BookOpenText, Check, PencilLine, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { OrganizeEditorDialog } from "./OrganizeEditor";
import { TagChips } from "./Tags";
import type { OrganizeDraft, WarehouseSource } from "./types";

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

function botName(bots: Bot[], id: string): string {
  return bots.find((bot) => bot.id === id)?.name ?? id;
}

/**
 * Inline confirmation of the curator's proposal inside a detail card:
 * 「对，就这样」 confirms; 「改一下」 opens the centered editor for pitch / guide /
 * which bots may use it (and a message box for asking the curator to rewrite).
 */
export function ReviewPanel({
  source,
  bots,
  curatorName,
  onConfirm,
  onFeedback,
  onOpenDetail,
}: {
  source: WarehouseSource;
  bots: Bot[];
  curatorName: string;
  onConfirm: (patch?: OrganizePatch) => void;
  onFeedback: (message: string) => void;
  onOpenDetail?: () => void;
}) {
  const organize = source.organize;
  const proposal = organize?.proposal as OrganizeDraft | undefined;
  const active = organize?.active;
  const feedback = organize?.feedback;
  const signature = proposal
    ? JSON.stringify([
        proposal.title,
        proposal.tags,
        proposal.pitch,
        proposal.guide,
        proposal.highlights,
        proposal.botIds,
      ])
    : "";
  const [editing, setEditing] = useState(false);

  // A fresh proposal (e.g. curator rewrote after feedback) closes any open editor.
  // biome-ignore lint/correctness/useExhaustiveDependencies: signature tracks proposal content.
  useEffect(() => {
    setEditing(false);
  }, [signature]);

  if (!proposal) return null;

  const replaced = Boolean(active);
  const newlyGranted = proposal.botIds.filter((id) => !source.botIds.includes(id));
  const grantSummary = proposal.botIds.length
    ? `给 ${proposal.botIds.length} 个 Bot 用${
        newlyGranted.length
          ? `（新增：${newlyGranted.map((id) => botName(bots, id)).join("、")}）`
          : "（都在名单里了）"
      }`
    : "暂不授权给 Bot";

  return (
    <>
      <div className="mt-3 border-t border-border/60 pt-2.5" data-organize-review="">
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#8a5300]">
          <Sparkles aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
          {curatorName}整理好了，等你确认
        </div>
        {feedback ? (
          <p className="m-0 mt-1.5 text-[11.5px] leading-[1.5] text-muted-foreground">
            你的要求：{feedback}
          </p>
        ) : null}
        <p className="m-0 mt-1.5 text-[13px] font-medium leading-[1.5] text-foreground">
          {proposal.title || source.name}
        </p>
        <p className="m-0 mt-0.5 text-[12.5px] leading-[1.5] text-foreground/90">
          {proposal.pitch}
        </p>
        <TagChips tags={proposal.tags ?? []} />
        <p className="m-0 mt-1 text-[11.5px] leading-[1.5] text-muted-foreground">
          说明书 {proposal.guide.length} 字 · 重点 {proposal.highlights.length} 处 ·{" "}
          {grantSummary}
        </p>
        {replaced ? (
          <p className="m-0 mt-1 text-[11.5px] leading-[1.5] text-[#8a5300]">
            确认后会替换现在生效的版本，你手改过的一句话和说明书也会被替换。
          </p>
        ) : null}
        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onConfirm()}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-foreground px-2.5 text-xs font-medium text-background hover:opacity-90"
          >
            <Check aria-hidden="true" className="size-3" strokeWidth={2.4} />
            对，就这样
          </button>
          {onOpenDetail ? (
            <button
              type="button"
              onClick={onOpenDetail}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <BookOpenText aria-hidden="true" className="size-3" />
              查看说明书
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <PencilLine aria-hidden="true" className="size-3" />
            改一下
          </button>
        </div>
      </div>
      {editing ? (
        <OrganizeEditorDialog
          sourceName={source.name}
          title={proposal.title ?? ""}
          tags={proposal.tags ?? []}
          pitch={proposal.pitch}
          guide={proposal.guide}
          botIds={proposal.botIds}
          bots={bots}
          pending
          replaces={active?.pitch}
          curatorName={curatorName}
          onSave={(patch) => {
            setEditing(false);
            onConfirm(patch);
          }}
          onFeedback={onFeedback}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}
