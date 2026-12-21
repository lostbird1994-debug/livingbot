import { Button, SectionHeading } from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { useId, useState } from "react";

/** One collapsible block on the voice settings page with a one-line summary. */
export function VoiceSection({
  title,
  summary,
  defaultOpen = false,
  testId,
  children,
}: {
  title: string;
  summary: string;
  defaultOpen?: boolean;
  testId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section className="mt-4 rounded-xl border border-border p-4" data-testid={testId}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <SectionHeading>{title}</SectionHeading>
          <p
            className="mt-1 truncate text-xs text-muted-foreground"
            data-testid={`${testId}-summary`}
          >
            {summary}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "收起" : "设置"}
        </Button>
      </div>
      <div
        id={bodyId}
        hidden={!open}
        className={open ? "mt-4 space-y-4 border-t border-border pt-4" : undefined}
      >
        {children}
      </div>
    </section>
  );
}
