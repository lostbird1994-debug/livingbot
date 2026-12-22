import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@livingbot/chat-ui/web";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, cn } from "@livingbot/ui-web";
import {
  Check,
  ChevronDown,
  CirclePause,
  CircleSlash,
  LoaderCircle,
  RotateCcw,
  Square,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { BuiCard } from "../ai/primitives";
import { localVoiceFetch } from "../../lib/local-workbench";

type VoiceTaskBlock = {
  kind: "voice_task";
  source?: "voice" | "skydive";
  taskId: string;
  title: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";
  durationSeconds?: number;
  latest?: string;
  steps?: string[];
  result?: string;
  error?: string;
  files?: string[];
  retryable?: boolean;
  attachments?: { artifactId: string; name: string; mediaType: string }[];
  permission?: { id: string; summary: string; title?: string };
  question?: {
    id: string;
    prompt: string;
    url?: string;
    options?: { id: string; label: string; value?: string }[];
    allowText?: boolean;
  };
};

function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined) return "";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * One voice hand-off card. Actions go to the workbench's `/api/voice/tasks/*` routes,
 * which forward to the qwen-audio Gateway: stop a task, answer what it asks, and open
 * the files it delivered.
 */
export function VoiceTaskCard({ block, botId }: { block: VoiceTaskBlock; botId?: string }) {
  const { t } = useLingui();
  const running = block.status === "running";
  const queued = block.status === "queued";
  const waiting = block.status === "waiting";
  const failed = block.status === "failed";
  const cancelled = block.status === "cancelled";
  const [open, setOpen] = useState(
    running ||
      queued ||
      waiting ||
      Boolean(block.permission || block.question || block.result || block.error),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [extra, setExtra] = useState("");
  const detail = block.result || block.error || "";
  const steps = block.steps ?? [];
  const attachments = block.attachments ?? [];
  const Icon = running
    ? LoaderCircle
    : queued
      ? CirclePause
      : waiting
        ? CirclePause
        : failed
          ? TriangleAlert
          : cancelled
            ? CircleSlash
            : Check;

  async function post(
    path: string,
    payload: Record<string, unknown>,
    key: string,
  ): Promise<boolean> {
    setBusy(key);
    setError("");
    try {
      // The desktop build sends the app token; a raw fetch is rejected with 401.
      const response = await localVoiceFetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, sessionId: `livingbot-${botId ?? ""}` }),
      });
      if (!response.ok) {
        // The route answers refusals with { message } (or { error }) explaining why.
        const body = (await response.json().catch(() => null)) as
          | { message?: unknown; error?: unknown }
          | null;
        const reason =
          (typeof body?.message === "string" && body.message.trim()) ||
          (typeof body?.error === "string" && body.error.trim()) ||
          String(response.status);
        throw new Error(reason);
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const base = `/api/voice/tasks/${encodeURIComponent(block.taskId)}`;
  return (
    <BuiCard
      data-testid="voice-task-card"
      data-source={block.source ?? "voice"}
      className="w-full max-w-[min(74%,calc(100%_-_6rem))]"
    >
      <Collapsible open={open} onOpenChange={setOpen} className="contents">
        <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start">
          <Icon
            className={cn(
              "size-4 shrink-0",
              running
                ? "animate-spin text-muted-foreground"
                : queued || waiting
                  ? "text-warning"
                  : failed
                    ? "text-destructive"
                    : cancelled
                      ? "text-muted-foreground"
                      : "text-success",
            )}
            aria-hidden="true"
          />
          <span className="text-sm font-medium text-foreground">
            {block.source === "skydive" ? "任务" : t`Voice task`}
          </span>
          <span className="truncate text-sm text-muted-foreground" dir="auto">
            {block.title}
          </span>
          <span className="ms-auto shrink-0 text-xs tabular-nums text-muted-foreground">
            {running
              ? t`Running`
              : queued
                ? "排队中"
                : waiting
                  ? t`Waiting`
                  : failed
                    ? t`Failed`
                    : cancelled
                      ? t`Cancelled`
                      : t`Done`}
            {block.durationSeconds !== undefined
              ? ` · ${formatDuration(block.durationSeconds)}`
              : ""}
          </span>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        {(running || queued) && block.latest && !open ? (
          <p className="truncate px-3 pb-2 text-sm text-muted-foreground" dir="auto">
            {block.latest}
          </p>
        ) : null}
        <CollapsibleContent className="flex flex-col">
          <div className="space-y-2 px-3 pb-3 text-sm">
            {(running || queued) && block.latest ? (
              <p className="truncate text-muted-foreground" dir="auto">
                {block.latest}
              </p>
            ) : null}
            {block.permission ? (
              <div
                className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2"
                data-testid="voice-task-permission"
              >
                <p className="text-foreground" dir="auto">
                  {block.permission.title || block.permission.summary}
                </p>
                {block.permission.title ? (
                  <p className="mt-0.5 text-xs text-muted-foreground" dir="auto">
                    {block.permission.summary}
                  </p>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void post(
                        `${base}/respond`,
                        {
                          kind: "permission",
                          permissionId: block.permission?.id,
                          decision: "task",
                        },
                        "permission",
                      )
                    }
                  >
                    {t`Allow`}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() =>
                      void post(
                        `${base}/respond`,
                        {
                          kind: "permission",
                          permissionId: block.permission?.id,
                          decision: "reject",
                        },
                        "permission",
                      )
                    }
                  >
                    {t`Deny`}
                  </Button>
                </div>
              </div>
            ) : null}
            {block.question ? (
              <div
                className="rounded-md border border-border bg-muted/40 px-3 py-2"
                data-testid="voice-task-input"
              >
                <p className="text-foreground" dir="auto">
                  {block.question.prompt}
                </p>
                {block.question.options?.length ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {block.question.options.map((option) => (
                      <Button
                        key={option.id}
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        data-testid={`voice-task-option-${option.id}`}
                        onClick={() =>
                          void post(
                            `${base}/respond`,
                            {
                              kind: "input",
                              inputId: block.question?.id,
                              decision: "accept",
                              text: option.label,
                            },
                            `option-${option.id}`,
                          )
                        }
                      >
                        {option.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
                {!block.question.options?.length || block.question.allowText !== false ? (
                  <div className="mt-2 flex gap-2">
                    <input
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder={t`Your answer`}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm"
                    />
                    <Button
                      size="sm"
                      disabled={busy !== null || !note.trim()}
                      onClick={async () => {
                        if (
                          await post(
                            `${base}/respond`,
                            {
                              kind: "input",
                              inputId: block.question?.id,
                              decision: "accept",
                              text: note.trim(),
                            },
                            "input",
                          )
                        ) {
                          setNote("");
                        }
                      }}
                    >
                      {t`Send`}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {steps.length ? (
              <details className="text-xs text-muted-foreground" open={running}>
                <summary className="cursor-pointer select-none">
                  {t`Progress`} · {steps.length}
                </summary>
                <ol className="mt-1 list-decimal space-y-0.5 pl-5" dir="auto">
                  {steps.map((step, index) => (
                    <li key={`${index}-${step}`}>{step}</li>
                  ))}
                </ol>
              </details>
            ) : null}
            {detail ? (
              <div className="rounded-md bg-muted/60 px-3 py-2 text-foreground" dir="auto">
                <ChatMarkdown streaming={false}>{detail}</ChatMarkdown>
              </div>
            ) : null}
            {attachments.length ? (
              <div className="flex flex-col gap-1" data-testid="voice-task-files">
                {attachments.map((file) => (
                  <a
                    key={file.artifactId}
                    href={`/api/files/${encodeURIComponent(file.artifactId)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate text-sm text-primary underline-offset-2 hover:underline"
                    dir="auto"
                  >
                    {file.name}
                  </a>
                ))}
              </div>
            ) : block.files?.length ? (
              <p className="text-xs text-muted-foreground" dir="auto">
                {t`Files`}：{block.files.join("、")}
              </p>
            ) : null}
            {running || queued || waiting ? (
              <div className="flex items-center gap-2 border-t border-border/70 pt-2">
                {running ? (
                  <>
                    <input
                      value={extra}
                      onChange={(event) => setExtra(event.target.value)}
                      placeholder={t`Add a requirement…`}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm"
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || !extra.trim() || busy) return;
                        void post(`${base}/update`, { instruction: extra.trim() }, "update").then(
                          (ok) => {
                            if (ok) setExtra("");
                          },
                        );
                      }}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null || !extra.trim()}
                      onClick={() => {
                        void post(
                          `${base}/update`,
                          { instruction: extra.trim() },
                          "update",
                        ).then((ok) => {
                          if (ok) setExtra("");
                        });
                      }}
                    >
                      {t`Update`}
                    </Button>
                  </>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void post(`${base}/cancel`, {}, "cancel")}
                >
                  <Square className="size-3" aria-hidden="true" />
                  {t`Stop`}
                </Button>
              </div>
            ) : null}
            {failed && block.retryable ? (
              <div className="flex items-center gap-2 border-t border-border/70 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  data-testid="voice-task-retry"
                  onClick={() => void post(`${base}/retry`, {}, "retry")}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  重试
                </Button>
              </div>
            ) : null}
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </BuiCard>
  );
}
