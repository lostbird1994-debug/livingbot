import type { FeedbackViz } from "@livingbot/contracts";
import { Check, Minus, X } from "lucide-react";

/** Small, plain-language diagram attached to a feedback outcome. Readable at a glance. */
export function FeedbackVizCard({ viz }: { viz: FeedbackViz }) {
  return (
    <figure
      data-testid="feedback-viz"
      className="my-2 rounded-xl border border-border bg-card p-3 text-xs text-card-foreground"
    >
      {viz.title ? (
        <figcaption className="mb-2 font-medium text-foreground">{viz.title}</figcaption>
      ) : null}
      {viz.kind === "compare" ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-border bg-muted/50 p-2">
            <div className="text-[11px] text-muted-foreground">{viz.before.label}</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-muted-foreground">
              {viz.before.value}
            </div>
          </div>
          <div className="rounded-lg border border-primary/30 bg-primary/5 p-2">
            <div className="text-[11px] text-muted-foreground">{viz.after.label}</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
              {viz.after.value}
            </div>
          </div>
        </div>
      ) : null}
      {viz.kind === "steps" ? (
        <ol className="space-y-1.5">
          {viz.steps.map((step, index) => (
            <li key={index} className="flex items-start gap-2">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                {index + 1}
              </span>
              <span className="pt-0.5 leading-snug">{step}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {viz.kind === "checklist" ? (
        <ul className="space-y-1.5">
          {viz.items.map((item, index) => (
            <li key={index} className="flex items-start gap-2">
              <span
                role="img"
                className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full ${
                  item.result === "pass"
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                    : item.result === "fail"
                      ? "bg-destructive/10 text-destructive"
                      : "bg-muted text-muted-foreground"
                }`}
                aria-label={
                  item.result === "pass" ? "通过" : item.result === "fail" ? "未通过" : "未测"
                }
              >
                {item.result === "pass" ? (
                  <Check className="size-3" strokeWidth={2.5} />
                ) : item.result === "fail" ? (
                  <X className="size-3" strokeWidth={2.5} />
                ) : (
                  <Minus className="size-3" strokeWidth={2.5} />
                )}
              </span>
              <span className="min-w-0 leading-snug">
                <span>{item.text}</span>
                {item.detail ? (
                  <span className="ms-1 text-muted-foreground">（{item.detail}）</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
