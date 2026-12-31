import { Compass, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { CardCallbacks } from "./SourceCard";
import type { ExplorePendingQuestion, OrganizeDraft, WarehouseSource } from "./types";

function ExploreElapsed({ since }: { since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const started = since ? Date.parse(since) : Number.NaN;
  const minutes = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;
  return minutes >= 1 ? <span>已用 {minutes} 分钟</span> : null;
}

/** 深度探索入口是否可用：目录扫好、没有正在整理、也没有进行中/待确认的探索。 */
export function canExplore(source: WarehouseSource): boolean {
  const explore = source.organize?.explore;
  if (
    explore?.status === "running" ||
    explore?.status === "waiting" ||
    explore?.status === "review"
  ) {
    return false;
  }
  if (source.organize?.status === "organizing") return false;
  return source.status === "ok" || source.status === "partial";
}

export function exploreBlockedHint(source: WarehouseSource): string {
  if (source.status === "scanning") return "目录还在建立，稍后再试";
  if (source.status === "missing") return "找不到原件，先重新定位";
  if (source.status === "idle") return "还没建立目录，先刷新一下";
  if (source.organize?.status === "organizing") return "正在整理这份资料，等它完成再探索";
  return "";
}

type DraftLike = {
  title?: string;
  tags?: string[];
  pitch?: string;
  guide?: string;
};

function AnswerForm({
  question,
  busy,
  onSubmit,
  onSkip,
}: {
  question: ExplorePendingQuestion;
  busy: boolean;
  onSubmit: (answers: Record<string, string[]>) => void;
  onSkip: () => void;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const toggle = (qid: string, value: string, multi: boolean) => {
    setSelected((current) => {
      const existing = current[qid] ?? [];
      if (multi) {
        return {
          ...current,
          [qid]: existing.includes(value)
            ? existing.filter((v) => v !== value)
            : [...existing, value],
        };
      }
      return { ...current, [qid]: [value] };
    });
  };
  const answers = (): Record<string, string[]> => {
    const result: Record<string, string[]> = {};
    for (const item of question.questions) {
      const values = [...(selected[item.id] ?? [])];
      const free = (other[item.id] ?? "").trim();
      if (free && item.allowOther) values.push(free);
      if (values.length) result[item.id] = values;
    }
    return result;
  };
  const ready = Object.keys(answers()).length > 0;
  return (
    <div className="mt-2.5 flex flex-col gap-3">
      {question.questions.map((item) => {
        const picked = selected[item.id] ?? [];
        return (
          <div key={item.id}>
            {item.header ? (
              <div className="text-[11px] font-medium text-muted-foreground">{item.header}</div>
            ) : null}
            <div className="mt-0.5 text-[13px] leading-relaxed text-foreground">
              {item.question}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {item.options.map((option) => {
                const on = picked.includes(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={on}
                    title={option.description}
                    disabled={busy}
                    onClick={() => toggle(item.id, option.value, item.multiSelect)}
                    className={`min-h-[30px] rounded-full border px-3 py-1 text-[12.5px] transition disabled:opacity-60 ${
                      on
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background hover:border-foreground/25"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {item.allowOther ? (
              <input
                aria-label={`其他回答：${item.question}`}
                placeholder="其他（自己填）"
                value={other[item.id] ?? ""}
                disabled={busy}
                onChange={(event) =>
                  setOther((current) => ({ ...current, [item.id]: event.target.value }))
                }
                className="mt-2 h-9 w-full rounded-lg border border-border bg-background px-2.5 text-[12.5px] outline-none focus:border-ring"
              />
            ) : null}
          </div>
        );
      })}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onSkip}
          className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
        >
          跳过这题
        </button>
        <button
          type="button"
          disabled={busy || !ready}
          onClick={() => onSubmit(answers())}
          className="min-h-[32px] rounded-lg bg-primary px-3.5 py-1.5 text-[12.5px] font-medium text-primary-foreground disabled:opacity-50"
        >
          {busy ? "提交中…" : "提交回答"}
        </button>
      </div>
    </div>
  );
}

function QuestionBox({
  source,
  question,
  curatorName,
  actions,
}: {
  source: WarehouseSource;
  question: ExplorePendingQuestion;
  curatorName: string;
  actions: CardCallbacks;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void> | void) => {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />
        {curatorName}在深度探索，想问你
        {question.questions.length > 1 ? ` ${question.questions.length} ` : "一"}个问题
      </div>
      <AnswerForm
        key={question.id}
        question={question}
        busy={busy}
        onSubmit={(answers) => void run(() => actions.onAnswerExplore(source, question, answers))}
        onSkip={() => void run(() => actions.onSkipExplore(source, question))}
      />
    </div>
  );
}

function ExploreChanges({ base, next }: { base?: OrganizeDraft; next: DraftLike }) {
  const items: Array<{ label: string; before: string; after: string }> = [];
  const oldTitle = base?.title ?? "";
  const newTitle = next.title ?? oldTitle;
  if (newTitle && newTitle !== oldTitle) {
    items.push({ label: "标题", before: oldTitle || "（没有）", after: newTitle });
  }
  const oldPitch = base?.pitch ?? "";
  const newPitch = next.pitch ?? oldPitch;
  if (newPitch !== oldPitch) {
    items.push({ label: "定位", before: oldPitch || "（没有）", after: newPitch });
  }
  const oldTags = (base?.tags ?? []).join("、");
  const newTags = (next.tags ?? base?.tags ?? []).join("、");
  if (newTags !== oldTags) {
    items.push({ label: "标签", before: oldTags || "（没有）", after: newTags || "（没有）" });
  }
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-xs">
      {items.length ? (
        items.map((item) => (
          <div key={item.label} className="rounded-lg bg-background/70 px-2.5 py-1.5">
            <span className="text-muted-foreground">{item.label}：</span>
            <span className="text-muted-foreground line-through decoration-muted-foreground/50">
              {item.before}
            </span>
            <span className="mx-1 text-muted-foreground">→</span>
            <span className="text-foreground">{item.after}</span>
          </div>
        ))
      ) : (
        <div className="rounded-lg bg-background/70 px-2.5 py-1.5 text-muted-foreground">
          标题、定位和标签没有变
        </div>
      )}
      <details className="rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5">
        <summary className="cursor-pointer text-muted-foreground">
          查看新说明书（{next.guide?.length ?? 0} 字）
        </summary>
        <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-foreground/90">
          {next.guide ?? ""}
        </pre>
      </details>
    </div>
  );
}

/** The deep-explore controls inside the detail drawer: start, wait, answer, review, retry. */
export function ExplorePanel({
  source,
  curatorName,
  actions,
}: {
  source: WarehouseSource;
  curatorName: string;
  actions: CardCallbacks;
}) {
  const explore = source.organize?.explore;
  const status = explore?.status;
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    setConfirmDiscard(false);
  }, [explore?.status, explore?.proposal?.guide]);

  if (status === "running" || status === "waiting") {
    if (status === "waiting" && explore?.pendingQuestion) {
      return (
        <QuestionBox
          source={source}
          question={explore.pendingQuestion}
          curatorName={curatorName}
          actions={actions}
        />
      );
    }
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />
          <span className="truncate">正在把这份资料整个读透…</span>
          <ExploreElapsed since={explore?.requestedAt} />
        </span>
        <button
          type="button"
          onClick={() => actions.onCancelExplore(source)}
          className="min-h-[28px] shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
        >
          取消
        </button>
      </div>
    );
  }

  if (status === "review" && explore?.proposal) {
    return (
      <div>
        <div className="flex items-start justify-between gap-2">
          <span className="text-[13px] font-medium text-foreground">
            {curatorName}读完了，标出了要改的地方
          </span>
          {explore.compare?.length ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              已对照 {explore.compare.length} 份资料
            </span>
          ) : null}
        </div>
        <ExploreChanges base={source.organize?.active} next={explore.proposal} />
        {confirmDiscard ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">放弃后这次探索结果就没了。</span>
            <button
              type="button"
              onClick={() => actions.onDiscardExplore(source)}
              className="min-h-[30px] rounded-lg border border-destructive/40 px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10"
            >
              确认放弃
            </button>
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="min-h-[30px] rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              算了
            </button>
          </div>
        ) : (
          <div className="mt-2.5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => actions.onAdoptExplore(source)}
              className="min-h-[32px] rounded-lg bg-primary px-3 py-1.5 text-[12.5px] font-medium text-primary-foreground"
            >
              采用新说明书
            </button>
            <button
              type="button"
              onClick={() => setConfirmDiscard(true)}
              className="min-h-[32px] px-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              放弃
            </button>
          </div>
        )}
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">深度探索没完成：{explore?.error || "可以再试一次"}</span>
        <button
          type="button"
          onClick={() => actions.onRetryExplore(source)}
          className="min-h-[28px] shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
        >
          再试一次
        </button>
      </div>
    );
  }

  if (status === "cancelled") {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">上次深度探索已取消</span>
        <button
          type="button"
          onClick={() => actions.onRetryExplore(source)}
          className="min-h-[28px] shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
        >
          再探索一次
        </button>
      </div>
    );
  }

  const eligible = canExplore(source);
  const hint = eligible ? "" : exploreBlockedHint(source);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!eligible}
          onClick={() => actions.onExplore(source)}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-[12.5px] font-medium text-foreground hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Compass aria-hidden="true" className="size-3.5" />
          深度探索
        </button>
        <span className="text-[11.5px] text-muted-foreground">
          {hint || "把这份资料读透，补全说明书；后台跑，可取消"}
        </span>
      </div>
    </div>
  );
}
