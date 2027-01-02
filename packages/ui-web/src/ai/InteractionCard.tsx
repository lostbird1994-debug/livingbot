import { Button } from "@livingbot/ui-web/components/ui/button";
import { Check, ChevronRight, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Interaction, InteractionAnswer } from "../../../workbench/src/contracts.js";
import { cn } from "../lib/utils.js";
import type { InteractionDraft } from "./interaction-draft.js";
import { readInteractionDraft, saveInteractionDraft } from "./interaction-draft.js";

export type { InteractionDraft } from "./interaction-draft.js";

const decisions = { "allow-once": "允许这次", "allow-always": "始终允许", deny: "拒绝" };
// Translate native analysis enums only; do not classify the command text.
const nativeRiskLabels: Record<string, string> = {
  "inline-eval": "将直接运行一段代码",
  "shell-wrapper": "将通过 Shell 启动命令",
  "command-carrier": "还会执行嵌套命令",
  "dynamic-argument": "部分参数在运行时确定",
  source: "将加载并执行脚本",
  "function-definition": "包含自定义函数",
};
const statusText = {
  pending: "等待你",
  answering: "确认中",
  answered: "已答复",
  cancelled: "已跳过",
  expired: "已过期",
  unavailable: "当前不可答复",
};

export function InteractionCard({
  prompt,
  client,
  onResolved,
  draft,
  onDraftChange,
}: {
  prompt: Interaction;
  client: {
    resolveInteraction(taskId: string, id: string, answer: InteractionAnswer): Promise<Interaction>;
  };
  onResolved(prompt: Interaction): void;
  draft?: InteractionDraft;
  onDraftChange(draft: InteractionDraft): void;
}) {
  const [initialDraft] = useState(() => draft ?? readInteractionDraft(prompt.id));
  const answers = draft?.answers ?? initialDraft?.answers ?? {};
  const other = draft?.other ?? initialDraft?.other ?? {};
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  // Preserve the exact answer and identity after an uncertain transport reply.
  const pendingAnswer = useRef<InteractionAnswer | undefined>(initialDraft?.pendingAnswer);
  const open = prompt.status === "pending" || prompt.status === "answering";

  function updateDraft(next: InteractionDraft) {
    // Persist before sending so a reload retries the same resolution identity.
    saveInteractionDraft(prompt.id, next);
    onDraftChange(next);
  }

  async function submit(answer: InteractionAnswer) {
    if (sending) return;
    pendingAnswer.current ??= answer;
    updateDraft({ answers, other, pendingAnswer: pendingAnswer.current });
    setSending(true);
    setError(undefined);
    try {
      onResolved(await client.resolveInteraction(prompt.taskId, prompt.id, pendingAnswer.current));
      pendingAnswer.current = undefined;
      updateDraft({ answers, other });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  }

  if (prompt.kind === "approval" || prompt.kind === "plugin-approval") {
    const isPlugin = prompt.kind === "plugin-approval";
    const plugin = prompt.pluginApproval;
    const metadata = prompt.approval;
    const operation = isPlugin
      ? plugin?.sharedGroup
        ? `共享群「${plugin?.groupTitle ?? "未命名群"}」· ${plugin?.botName ?? "Bot"} 请求操作`
        : `${plugin?.botName ?? "Bot"} 请求操作`
      : metadata?.host === "node"
        ? "运行节点命令"
        : metadata?.host === "sandbox"
          ? "运行沙箱命令"
          : "运行本机命令";
    const analysis = metadata?.commandAnalysis;
    const context = isPlugin ? (
      <>
        {plugin?.toolName && !/^dispatch_action$|^livingbot_/.test(plugin.toolName) && (
          <p className="break-all text-xs text-muted-foreground">工具：{plugin.toolName}</p>
        )}
        {plugin?.severity === "critical" && (
          <p className="text-xs font-medium text-destructive">这是高风险操作，请确认后再允许。</p>
        )}
      </>
    ) : (
      <>
        {metadata?.taskTitle && (
          <p className="whitespace-pre-wrap break-words text-sm">所属任务：{metadata.taskTitle}</p>
        )}
        {metadata?.cwd && (
          <p className="break-all text-xs text-muted-foreground">工作目录：{metadata.cwd}</p>
        )}
        {metadata?.warningText && (
          <p className="whitespace-pre-wrap break-words text-xs text-warning">
            执行提示：{metadata.warningText}
          </p>
        )}
        {Boolean(analysis?.riskKinds.length) && (
          <p className="break-words text-xs text-warning">
            内核识别：{analysis!.riskKinds.map((kind) => nativeRiskLabels[kind] ?? kind).join("、")}
          </p>
        )}
        {!metadata?.warningText &&
          !analysis?.riskKinds.length &&
          !analysis?.warningLines.length && (
            <p className="text-xs text-muted-foreground">内核未提供风险说明，请核对命令后决定。</p>
          )}
        {Boolean(analysis?.warningLines.length) && (
          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
            风险详情：{analysis!.warningLines.join("\n")}
          </p>
        )}
      </>
    );
    const command = isPlugin ? (
      <>
        <p className="whitespace-pre-wrap break-words text-sm font-medium">{plugin?.title ?? prompt.title}</p>
        {plugin?.description && (
          <pre className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs leading-relaxed">
            <code>{plugin.description}</code>
          </pre>
        )}
      </>
    ) : (
      <>
        <pre className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs leading-relaxed">
          <code>{metadata?.command ?? prompt.title}</code>
        </pre>
      </>
    );
    const decisionLabel = isPlugin
      ? { "allow-once": "允许一次", "allow-always": "本次会话总是允许", deny: "拒绝" }
      : decisions;
    const outcome = prompt.answer?.decision
      ? isPlugin
        ? { "allow-once": "已允许这次", "allow-always": "本次会话已允许", deny: "已拒绝" }[
            prompt.answer.decision
          ]
        : { "allow-once": "已允许这次", "allow-always": "已始终允许", deny: "已拒绝" }[
            prompt.answer.decision
          ]
      : statusText[prompt.status];
    if (!open)
      return (
        <details
          className="group min-w-0 rounded-lg border border-border bg-card text-sm"
          aria-label="操作审批"
        >
          <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
            <ShieldCheck size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="shrink-0">{outcome}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{operation}</span>
            <ChevronRight
              size={14}
              className="ml-auto shrink-0 text-muted-foreground group-open:rotate-90"
              aria-hidden="true"
            />
          </summary>
          <div className="space-y-2 px-3 pb-3">
            {context}
            {command}
          </div>
        </details>
      );
    return (
      <section
        className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-sm"
        aria-label="操作审批"
      >
        <header className="flex items-center gap-2">
          <ShieldCheck size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{operation}</span>
          {prompt.status === "answering" && (
            <small className="ml-auto text-muted-foreground">确认中</small>
          )}
        </header>
        {context}
        <details open className="text-xs">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            待执行命令
          </summary>
          <div className="mt-2">{command}</div>
        </details>
        {prompt.decisions.includes("allow-always") && !pendingAnswer.current && (
          <p className="text-xs text-muted-foreground">
            {isPlugin
              ? "“本次会话总是允许”会在本次会话里记住你同意的位置，应用重启后失效。"
              : "“始终允许”会保存授权，后续匹配的操作可直接运行。"}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {pendingAnswer.current ? (
            <Button
              size="sm"
              disabled={sending}
              onClick={() => void submit(pendingAnswer.current!)}
            >
              重试确认
            </Button>
          ) : (
            prompt.decisions.map((decision) => (
              <Button
                key={decision}
                size="sm"
                disabled={sending || prompt.status === "answering"}
                variant={
                  decision === "deny" ? "ghost" : decision === "allow-once" ? "default" : "outline"
                }
                onClick={() => void submit({ resolutionId: crypto.randomUUID(), decision })}
              >
                {decisionLabel[decision]}
              </Button>
            ))
          )}
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </section>
    );
  }

  const ready = prompt.questions.every((field) => answers[field.id]?.length);

  if (!open) {
    const chosen = prompt.questions.flatMap((field) =>
      (prompt.answer?.answers?.[field.id] ?? []).map(
        (value) => field.options.find((option) => option.value === value)?.label ?? value,
      ),
    );
    return (
      <details className="group min-w-0 rounded-xl border border-border" aria-label="询问答复">
        <summary className="flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-ring">
          <Check
            size={14}
            className={cn("shrink-0", chosen.length ? "text-primary" : "text-muted-foreground")}
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">
            {chosen.length ? chosen.join("、") : statusText[prompt.status]}
          </span>
          {chosen.length > 0 && (
            <span className="ml-auto shrink-0 text-muted-foreground">
              {statusText[prompt.status]}
            </span>
          )}
          <ChevronRight
            size={14}
            className={cn(
              "shrink-0 text-muted-foreground transition-transform group-open:rotate-90",
              !chosen.length && "ml-auto",
            )}
            aria-hidden="true"
          />
        </summary>
        <div className="space-y-3 px-3 pb-3">
          {prompt.questions.map((field) => (
            <div key={field.id}>
              <p className="text-[15px] leading-[1.6] font-medium">{field.question}</p>
              <ul className="mt-1">
                {field.options.map((option) => {
                  const picked = (prompt.answer?.answers?.[field.id] ?? []).includes(option.value);
                  return (
                    <li key={option.value} className="flex items-start gap-2.5 py-1">
                      <OptionMark selected={picked} muted />
                      <span
                        className={cn(
                          "text-[15px] leading-[22px]",
                          !picked && "text-muted-foreground",
                        )}
                      >
                        {option.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </details>
    );
  }

  return (
    <section
      className="min-w-0 rounded-xl border border-border bg-background p-4 pb-3 text-sm"
      aria-label="等待答复"
    >
      <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
        需要你确认
      </p>
      <div className="space-y-4">
        {prompt.questions.map((field) => (
          <fieldset
            className="min-w-0"
            key={field.id}
            disabled={sending || Boolean(pendingAnswer.current)}
          >
            <legend className="w-full text-base leading-[1.62] font-semibold">
              {field.question}
            </legend>
            <div className="mt-3 border-t border-border pt-1">
              {field.options.map((option) => {
                const picked = answers[field.id]?.includes(option.value) ?? false;
                return (
                  <QuestionOption
                    key={option.value}
                    label={option.label}
                    description={option.description}
                    selected={picked}
                    onSelect={() =>
                      updateDraft({
                        answers: {
                          ...answers,
                          [field.id]: field.multiSelect
                            ? picked
                              ? (answers[field.id] ?? []).filter((value) => value !== option.value)
                              : [...(answers[field.id] ?? []), option.value]
                            : [option.value],
                        },
                        other: field.multiSelect ? other : { ...other, [field.id]: "" },
                      })
                    }
                  />
                );
              })}
              {field.allowOther && (
                <OtherAnswer
                  label={`${field.header || field.question}：其他答案`}
                  value={other[field.id] ?? ""}
                  onChange={(value) => {
                    const kept = field.multiSelect
                      ? (answers[field.id] ?? []).filter((answer) =>
                          field.options.some((option) => option.value === answer),
                        )
                      : [];
                    updateDraft({
                      other: { ...other, [field.id]: value },
                      answers: {
                        ...answers,
                        [field.id]: [...new Set([...kept, ...(value.trim() ? [value] : [])])],
                      },
                    });
                  }}
                  onClear={() => {
                    const offered = new Set(field.options.map((option) => option.value));
                    updateDraft({
                      other: { ...other, [field.id]: "" },
                      answers: {
                        ...answers,
                        [field.id]: (answers[field.id] ?? []).filter((answer) =>
                          offered.has(answer),
                        ),
                      },
                    });
                  }}
                />
              )}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mt-1 flex items-center gap-2.5 border-t border-border pt-3">
        <span className="text-xs text-muted-foreground">{ready ? "" : "选一项后继续"}</span>
        <div className="ml-auto flex gap-1.5">
          {pendingAnswer.current ? (
            <Button
              size="sm"
              disabled={sending}
              onClick={() => void submit(pendingAnswer.current!)}
            >
              重试确认
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={sending}
                onClick={() => void submit({ resolutionId: crypto.randomUUID(), cancel: true })}
              >
                跳过
              </Button>
              <Button
                size="sm"
                variant={ready ? "default" : "secondary"}
                className={cn(!ready && "text-muted-foreground disabled:opacity-100")}
                disabled={sending || !ready}
                onClick={() => void submit({ resolutionId: crypto.randomUUID(), answers })}
              >
                继续
              </Button>
            </>
          )}
        </div>
      </div>
      {error && (
        <p className="mt-2 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The "other" row is drawn like an option, so it answers like one: clicking anywhere on it starts
 * typing, and its mark clears the typed answer instead of ignoring the click.
 */
function OtherAnswer({
  label,
  value,
  onChange,
  onClear,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  onClear(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const filled = Boolean(value.trim());
  return (
    <div
      className={cn(
        "-mx-2.5 flex items-start gap-2.5 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-accent",
        filled && "bg-primary/5 hover:bg-primary/5",
      )}
      onClick={() => input.current?.focus()}
    >
      <button
        type="button"
        aria-label={filled ? "清除其他答案" : label}
        aria-pressed={filled}
        className="mt-0.5 shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-ring"
        onClick={(event) => {
          event.stopPropagation();
          if (filled) onClear();
          input.current?.focus();
        }}
      >
        <OptionMark selected={filled} />
      </button>
      <input
        ref={input}
        aria-label={label}
        placeholder="其他…"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[15px] leading-[22px] outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
      />
    </div>
  );
}

/** The circle that carries a question option's state; the same mark reads the answer back. */
function OptionMark({ selected, muted }: { selected: boolean; muted?: boolean }) {
  return (
    <span
      className={cn(
        "mt-0.5 grid size-[17px] shrink-0 place-items-center rounded-full border-[1.5px]",
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : muted
            ? "border-border"
            : "border-muted-foreground/60",
      )}
      aria-hidden="true"
    >
      <Check size={11} strokeWidth={3.2} className={selected ? "" : "invisible"} />
    </span>
  );
}

/**
 * One answer to a question. The evidence under a label is clamped to two lines and only offers
 * to expand when it is actually cut off, so a card of long rationales stays short.
 */
function QuestionOption({
  label,
  description,
  selected,
  onSelect,
}: {
  label: string;
  description?: string;
  selected: boolean;
  onSelect(): void;
}) {
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    if (expanded) return;
    const node = descriptionRef.current;
    if (node) setClipped(node.scrollHeight - node.clientHeight > 1);
  }, [expanded, description]);

  return (
    <div>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "-mx-2.5 flex w-[calc(100%+1.25rem)] items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-accent",
          selected && "bg-primary/5 hover:bg-primary/5",
        )}
      >
        <OptionMark selected={selected} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] leading-[22px] font-medium">{label}</span>
          {description && (
            <span
              ref={descriptionRef}
              className={cn(
                "mt-0.5 block text-[13px] leading-[1.6] text-muted-foreground",
                !expanded && "line-clamp-2",
              )}
            >
              {description}
            </span>
          )}
        </span>
      </button>
      {description && clipped && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-1 ml-[27px] border-b border-dashed border-border text-xs leading-4 text-muted-foreground hover:text-foreground"
        >
          {expanded ? "收起" : "展开依据"}
        </button>
      )}
    </div>
  );
}
