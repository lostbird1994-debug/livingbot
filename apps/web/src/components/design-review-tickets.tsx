import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BotAvatar, toast } from "@livingbot/ui-web";
import { useEffect, useState } from "react";
import type {
  DesignReview,
  DesignReviewLetter,
} from "../../../../packages/workbench/src/contracts";
import {
  type LocalDesignReviews,
  localConnected,
  localDesignReviewAction,
  localDesignReviews,
  useLocalInventoryUpdates,
} from "../lib/local-workbench";
import {
  RESEND_AFTER_MS,
  WorkflowBotDot,
  WorkflowCapsuleDock,
  WorkflowChip,
  WorkflowChips,
  WorkflowLetters,
  WorkflowLog,
  WorkflowPanelShell,
  WorkflowProgress,
  WorkflowWaitBar,
  errorMessage,
  shortBotName,
  shortTime,
  type WorkflowTone,
} from "./workflow-tickets";

const EMPTY: LocalDesignReviews = { reviews: [], letters: [] };
export type DesignReviewsView = LocalDesignReviews & { stale: boolean; loaded: boolean };
type Listener = (view: DesignReviewsView) => void;
const listeners = new Set<Listener>();
let cache: LocalDesignReviews = EMPTY;
let timer: number | null = null;
let inFlight = false;
let stale = false;
let loaded = false;

function emit(): void {
  const view: DesignReviewsView = { ...cache, stale, loaded };
  for (const listener of listeners) listener(view);
}

async function pollDesignReviews(force = false): Promise<void> {
  if ((inFlight && !force) || !localConnected()) return;
  inFlight = true;
  try {
    const next = await localDesignReviews();
    cache = next;
    loaded = true;
    stale = false;
    emit();
  } catch {
    // Keep the last known view; tell the reader when it stops being fresh.
    stale = true;
    emit();
  } finally {
    inFlight = false;
  }
}

/** One shared feed for the header capsule and its panel. */
export function useDesignReviews(pollMs = 1000): DesignReviewsView {
  const [view, setView] = useState<DesignReviewsView>(() => ({ ...cache, stale, loaded }));
  useEffect(() => {
    if (!localConnected()) return;
    listeners.add(setView);
    setView({ ...cache, stale, loaded });
    if (timer === null) {
      void pollDesignReviews();
      timer = window.setInterval(() => void pollDesignReviews(), pollMs);
    }
    return () => {
      listeners.delete(setView);
      if (listeners.size === 0 && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
  }, [pollMs]);
  return view;
}

function designStatusText(review: DesignReview): string {
  switch (review.stage) {
    case "reviewing":
      return t`等待超管评审（${review.round}/${review.maxRounds}）`;
    case "revising":
      return t`修改方案中（${review.round}/${review.maxRounds}）`;
    default:
      return review.forced ? t`已定稿（轮次用尽）` : t`已定稿`;
  }
}

function reviewTone(review: DesignReview): WorkflowTone {
  return review.stage === "finalized" ? "ok" : "active";
}

function ReviewBadge({ review }: { review: DesignReview }) {
  const tone = reviewTone(review);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
        tone === "ok"
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : "bg-primary/10 text-primary"
      }`}
    >
      {tone === "active" ? (
        <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-primary" />
      ) : null}
      {designStatusText(review)}
    </span>
  );
}

function orderReviews(reviews: DesignReview[]): DesignReview[] {
  return [...reviews].sort((a, b) => {
    const openA = a.stage === "finalized" ? 1 : 0;
    const openB = b.stage === "finalized" ? 1 : 0;
    return openA - openB || b.updatedAt - a.updatedAt;
  });
}

/** The three stages a reader follows: the plan was submitted, the super admin reviews, then the build. */
function progressIndex(review: DesignReview): number {
  switch (review.stage) {
    case "reviewing":
    case "revising":
      return 1;
    default:
      return 2;
  }
}

function progressSteps(): string[] {
  return [t`提交方案`, t`超管评审`, t`定稿制作`];
}

function waitText(review: DesignReview): string {
  if (review.stage === "reviewing")
    return t`等待 ${review.adminBotName} 评审（第 ${review.round}/${review.maxRounds} 轮）`;
  if (review.stage === "revising")
    return t`等待 ${review.botName} 修改方案（第 ${review.round}/${review.maxRounds} 轮）`;
  if (review.noSecondReview) return t`已定稿：跳过评审，直接制作`;
  return review.forced
    ? t`已定稿：轮次用尽，按最后一轮方案制作`
    : t`已定稿：${review.adminBotName} 已同意方案`;
}

function DesignReviewPanel({
  view,
  defaultReviewId,
  footer,
  scope = "all",
  onClose,
  className,
}: {
  view: DesignReviewsView;
  defaultReviewId?: string;
  footer: "dismiss" | "close";
  /** "bot" narrows the panel to the Bot whose chat is open. */
  scope?: "all" | "bot";
  onClose: () => void;
  className?: string;
}) {
  const { reviews, letters, stale, loaded } = view;
  const [selectedId, setSelectedId] = useState<string | undefined>(defaultReviewId);
  const [busy, setBusy] = useState<string>();

  const ordered = orderReviews(reviews);
  const selected =
    ordered.find((review) => review.id === selectedId) ??
    ordered.find((review) => review.id === defaultReviewId) ??
    ordered.find((review) => review.stage !== "finalized") ??
    ordered[0];

  async function act(reviewId: string, action: "resend" | "dismiss") {
    setBusy(action);
    try {
      const result = (await localDesignReviewAction(reviewId, action)) as
        | { alreadyRunning?: boolean }
        | undefined;
      if (action === "resend") {
        toast(result?.alreadyRunning ? t`对方正在处理中` : t`已经催了，正在处理中`);
      }
      await pollDesignReviews(true);
      if (action === "dismiss") {
        onClose();
        toast(t`已收起`);
      }
    } catch (error) {
      toast.error(errorMessage(error, t`操作失败`));
    } finally {
      setBusy(undefined);
    }
  }

  const reviewLetters = selected
    ? letters.filter((letter) => letter.ticketId === selected.id)
    : [];
  const steps = progressSteps();
  const currentStep = selected ? progressIndex(selected) : 0;
  const waitingStale = selected ? Date.now() - selected.updatedAt >= RESEND_AFTER_MS : false;
  const displayBotName = selected?.botName || t`这个 Bot`;
  const chips =
    loaded && ordered.length > 1 ? (
      <WorkflowChips>
        {ordered.map((review) => (
          <WorkflowChip
            key={review.id}
            selected={review.id === selected?.id}
            onClick={() => setSelectedId(review.id)}
          >
            {review.botName} · {review.title} · {shortTime(review.createdAt)}
          </WorkflowChip>
        ))}
      </WorkflowChips>
    ) : null;
  const dismissFooter =
    loaded && selected && selected.stage === "finalized" && footer === "dismiss" ? (
      <button
        type="button"
        disabled={busy !== undefined}
        onClick={() => void act(selected.id, "dismiss")}
        className="min-h-9 rounded-md bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40 pointer-coarse:min-h-11"
      >
        <Trans>收起</Trans>
      </button>
    ) : null;

  return (
    <WorkflowPanelShell
      ariaLabel={t`设计方案评审`}
      testId="design-review-panel"
      className={className}
      title={<Trans>设计方案评审</Trans>}
      subtitle={
        loaded
          ? scope === "bot"
            ? t`这个 Bot · 共 ${ordered.length} 份`
            : t`全部 Bot · 共 ${ordered.length} 份`
          : scope === "bot"
            ? t`这个 Bot`
            : t`全部 Bot`
      }
      loaded={loaded}
      stale={stale}
      chips={chips}
      footer={dismissFooter}
      onClose={onClose}
    >
      {!loaded ? (
        <p role="status" className="py-8 text-center text-muted-foreground">
          {stale ? t`暂时连不上，正在继续重试…` : t`正在加载设计方案评审…`}
        </p>
      ) : !selected ? (
        <div className="space-y-1 py-6 text-center text-muted-foreground">
          <p>
            <Trans>还没有设计方案评审</Trans>
          </p>
          <p className="text-[11px]">
            <Trans>新建看板组件前，方案会先交超管评审，进度显示在这里。</Trans>
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-2">
            {selected.botColor ? (
              <BotAvatar
                color={selected.botColor}
                identity={selected.botId}
                size={24}
                className="shrink-0"
              />
            ) : (
              <WorkflowBotDot name={displayBotName} />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{displayBotName} 的设计方案</span>
                <ReviewBadge review={selected} />
              </div>
              <div className="mt-1 font-medium text-foreground/90">{selected.title}</div>
              {selected.request ? (
                <p className="mt-1 line-clamp-2 text-muted-foreground">{selected.request}</p>
              ) : null}
              {selected.noSecondReview ? (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t`提交者就是超级管理员，本次跳过评审，方案直接定稿。`}
                </p>
              ) : null}
            </div>
          </div>

          <WorkflowProgress
            steps={steps}
            current={currentStep}
            testId="design-review-progress"
            ariaLabel={t`评审进度`}
          />
          <WorkflowWaitBar
            text={waitText(selected)}
            showNudge={
              selected.stage === "finalized"
                ? true
                : Boolean(selected.awaiting) && waitingStale
            }
            busy={busy !== undefined}
            onNudge={() => void act(selected.id, "resend")}
          />

          <section className="space-y-1.5">
            <h3 className="font-medium text-muted-foreground">
              <Trans>文字版方案</Trans>
            </h3>
            <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-2.5 leading-relaxed text-foreground/90">
              {selected.plan}
            </div>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-medium text-muted-foreground">
              <Trans>静态预览</Trans>
            </h3>
            <iframe
              title={t`设计方案静态预览`}
              data-testid="design-review-preview"
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={selected.previewHtml}
              className="h-[320px] w-full rounded-lg border border-border bg-white"
            />
          </section>

          <WorkflowLetters
            letters={reviewLetters}
            heading={t`评审记录（${reviewLetters.length}）`}
            resetKey={selected.id}
          />
          <WorkflowLog
            entries={selected.log}
            resetKey={selected.id}
            heading={<Trans>处理过程</Trans>}
          />
        </>
      )}
    </WorkflowPanelShell>
  );
}

/** The header capsule plus its drop-down panel for the design review being followed. */
export function DesignReviewTicketWidget({
  open,
  onOpenChange,
  contextBotId,
  contextBotName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Bot whose chat is showing: only its reviews belong in this window's capsule and panel. */
  contextBotId?: string;
  /** The Bot whose chat is showing: a capsule from another Bot names its owner. */
  contextBotName?: string;
}) {
  const view = useDesignReviews();

  useLocalInventoryUpdates(
    async (types) => {
      if (types.has("designReviews.changed") || types.has("journal.reset")) {
        await pollDesignReviews(true);
      }
    },
    ["designReviews.changed"],
  );

  const scopedView = contextBotId
    ? { ...view, reviews: view.reviews.filter((review) => review.botId === contextBotId) }
    : view;
  const ordered = orderReviews(scopedView.reviews);
  const undismissed = ordered.filter((review) => review.dismissedAt === undefined);
  const capsuleReview =
    undismissed.find((review) => review.stage !== "finalized") ?? undismissed[0];

  const tone = capsuleReview ? reviewTone(capsuleReview) : "active";
  const foreignOwner =
    contextBotName !== undefined &&
    capsuleReview?.botName &&
    capsuleReview.botName !== contextBotName
      ? shortBotName(capsuleReview.botName)
      : undefined;
  const capsuleText = capsuleReview
    ? tone === "active"
      ? foreignOwner
        ? t`${foreignOwner} 的方案评审 · ${designStatusText(capsuleReview)}`
        : t`方案评审中 · ${designStatusText(capsuleReview)}`
      : foreignOwner
        ? t`${foreignOwner} 的设计方案：${designStatusText(capsuleReview)}`
        : t`设计方案：${designStatusText(capsuleReview)}`
    : "";

  return (
    <WorkflowCapsuleDock
      open={open}
      onOpenChange={onOpenChange}
      capsule={
        capsuleReview
          ? {
              text: capsuleText,
              tone,
              ariaLabel: foreignOwner
                ? t`${foreignOwner} 的设计评审记录`
                : t`查看设计方案评审进度`,
              testId: "design-review-capsule",
            }
          : null
      }
    >
      <DesignReviewPanel
        view={scopedView}
        defaultReviewId={capsuleReview?.id}
        footer="dismiss"
        scope={contextBotId ? "bot" : "all"}
        onClose={() => onOpenChange(false)}
        className="absolute right-0 top-[calc(100%+6px)] z-50 w-[min(420px,calc(100vw-1.5rem))]"
      />
    </WorkflowCapsuleDock>
  );
}
