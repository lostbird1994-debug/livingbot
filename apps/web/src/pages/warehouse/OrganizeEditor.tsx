import type { Bot } from "@livingbot/contracts";
import { Check, Send } from "lucide-react";
import { useState } from "react";
import { parseTags } from "./format";
import { Modal } from "./Modal";
import type { OrganizePatch } from "./OrganizeReview";

function botName(bots: Bot[], id: string): string {
  return bots.find((bot) => bot.id === id)?.name ?? id;
}

/**
 * Large centered editor for the curator's result: title, tags, one-liner, guide and
 * (when a proposal is waiting for confirmation) which bots may use the source.
 * Pending edits may also leave a message asking the curator to rewrite.
 */
export function OrganizeEditorDialog({
  sourceName,
  title,
  tags,
  pitch,
  guide,
  botIds,
  bots,
  pending,
  replaces,
  curatorName,
  saving = false,
  onSave,
  onFeedback,
  onClose,
}: {
  /** Original source name; the fallback title and the dialog heading when no title is set. */
  sourceName: string;
  /** Curator title (empty when the source has none yet). */
  title: string;
  tags: string[];
  pitch: string;
  guide: string;
  /** Bots the curator suggested; empty for an already-confirmed result. */
  botIds: string[];
  bots: Bot[];
  pending: boolean;
  /** Active pitch this edit would replace, when re-confirming over an old version. */
  replaces?: string;
  curatorName?: string;
  saving?: boolean;
  onSave: (patch: OrganizePatch) => void;
  onFeedback?: (message: string) => void;
  onClose: () => void;
}) {
  const [titleDraft, setTitleDraft] = useState(title);
  const [tagsDraft, setTagsDraft] = useState(tags.join(" "));
  const [pitchDraft, setPitchDraft] = useState(pitch);
  const [guideDraft, setGuideDraft] = useState(guide);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(botIds);
  const [message, setMessage] = useState("");
  const headingName = title.trim() || sourceName;

  const toggle = (value: string) =>
    setSelectedBotIds((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );

  function save() {
    const patch: OrganizePatch = {
      title: titleDraft.trim(),
      tags: parseTags(tagsDraft),
      pitch: pitchDraft,
      guide: guideDraft,
    };
    if (pending && botIds.length) patch.botIds = selectedBotIds;
    onSave(patch);
  }

  function rewrite() {
    const text = message.trim();
    if (!text || !onFeedback) return;
    onFeedback(text);
    setMessage("");
    onClose();
  }

  return (
    <Modal
      title={pending ? `改一下 · ${headingName}` : `编辑说明书 · ${headingName}`}
      size="large"
      portal
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-lg px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={save}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50"
          >
            {pending ? <Check aria-hidden="true" className="size-3" strokeWidth={2.4} /> : null}
            {pending ? "保存并确认" : "保存"}
          </button>
        </>
      }
    >
      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3">
        {replaces ? (
          <p className="m-0 rounded-lg bg-[#fff1d6] px-2.5 py-1.5 text-[11.5px] leading-[1.5] text-[#8a5300]">
            确认后会替换现在生效的版本（{replaces}），你手改过的一句话和说明书也会被替换。
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
            标题
            <input
              aria-label="标题"
              value={titleDraft}
              placeholder={sourceName}
              onChange={(event) => setTitleDraft(event.target.value)}
              className="h-9 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
            标签（用空格分隔）
            <input
              aria-label="标签"
              value={tagsDraft}
              placeholder="比如：财务 看板"
              onChange={(event) => setTagsDraft(event.target.value)}
              className="h-9 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
          一句话定位
          <input
            aria-label="一句话定位"
            value={pitchDraft}
            onChange={(event) => setPitchDraft(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex min-h-0 flex-1 flex-col gap-1 text-[11.5px] text-muted-foreground">
          <span className="flex items-center justify-between">
            说明书（Markdown）
            <span>{guideDraft.length} 字</span>
          </span>
          <textarea
            aria-label="说明书"
            value={guideDraft}
            onChange={(event) => setGuideDraft(event.target.value)}
            className="min-h-[300px] flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2 font-mono text-[12.5px] leading-[1.65] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        {pending && botIds.length ? (
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-1 p-0 text-[11.5px] text-muted-foreground">
              给这些 Bot 用（授权后他们能看这份来源的全部内容）
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {botIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selectedBotIds.includes(id)}
                  onClick={() => toggle(id)}
                  className={`rounded-full border px-2 py-0.5 text-[11.5px] ${
                    selectedBotIds.includes(id)
                      ? "border-foreground/30 bg-accent text-foreground"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {botName(bots, id)}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        {onFeedback && curatorName ? (
          <div className="flex items-center gap-1.5 border-t border-border/60 pt-2.5">
            <input
              aria-label={`给${curatorName}的留言`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={`或者留言让${curatorName}按你的意见重写…`}
              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-[12px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="button"
              disabled={!message.trim()}
              onClick={rewrite}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <Send aria-hidden="true" className="size-3" />让{curatorName}重写
            </button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
