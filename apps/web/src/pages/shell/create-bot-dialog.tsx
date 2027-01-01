// 照抄 Orca 的 NewBotDialog：480px 表单宽、统一 p-5 内边距、顶部渐变色带、64px 圆角方形头像块 + 铅笔徽标、
// 大字名字、Identity 文本框、模板部件 chips、无灰底条的底部（模板链接 + 带 ⌘↵ 键帽的创建按钮）、未保存草稿离开确认。
// LivingBot 没有的能力（运行电脑、选 Agent、选模型与权限、项目）按约定隐藏不做。
import type { BotAvatarSet, BotTemplateSkill, CompanionPersona } from "@livingbot/contracts";
import {
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  botTemplate,
  COMPANION_PERSONAS,
  DEFAULT_NEW_BOT_AVATAR_SET,
  freeBotName,
  templateIdentity,
} from "@livingbot/contracts";
import { COMPANION_AVATARS } from "@livingbot/core";
import {
  BOT_AVATAR_COLORS,
  BotAvatar,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  parseBotAvatar,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@livingbot/ui-web";
import { CornerDownLeft, LayoutTemplate, LoaderCircle, Pencil } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";
import { errorText } from "../../lib/user-error";
import { BotAvatarUploadArea, BotLookPicker } from "./avatar-studio-popover";
import { BotTemplateParts } from "./bot-template-parts";

/** A random starting character; the user can pick another one in the look picker. */
function randomMateSuffix(): string {
  const character = COMPANION_AVATARS[Math.floor(Math.random() * COMPANION_AVATARS.length)]!;
  return `::mate_${character.code}`;
}

function pick<T>(options: readonly T[]): T {
  return options[Math.floor(Math.random() * options.length)]!;
}

export interface CreateBotDialogInput {
  name: string;
  color: string;
  /** Reserved seed for an older logo-style avatar request; new bots leave it unset. */
  id?: string;
  avatarSet: BotAvatarSet;
  /** The identity text written into the new bot's SOUL.md. */
  instructions?: string;
  /** Built-in template to start from; its skills and schedules are copied once. */
  templateId?: string;
  /** Template skills to install; omitted installs every skill of the template. */
  keptSkills?: string[];
  /** "work" (default) or "companion" (虚拟伙伴，创建后固定). */
  kind?: "work" | "companion";
  /** Companion persona template to seed the new companion from. */
  personaId?: string;
}

export interface CreateBotPreset {
  templateId?: string;
  purpose?: string;
}

/** Mounted only while open; the parent unmounts it from `onCancel` or after `onCreate`. */
export function CreateBotDialog({
  onCancel,
  onCreate,
  preset,
  existingNames,
  onOpenTemplates,
}: {
  onCancel: () => void;
  onCreate: (input: CreateBotDialogInput) => Promise<void>;
  preset?: CreateBotPreset;
  existingNames?: readonly string[];
  onOpenTemplates?: () => void;
}) {
  const template = botTemplate(preset?.templateId);
  const initialName = template ? freeBotName(template.name, existingNames ?? []) : "";
  const initialPurpose = template
    ? templateIdentity(template)
    : (preset?.purpose ?? "").slice(0, BOT_INSTRUCTIONS_MAX_LENGTH);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialName);
  const [purpose, setPurpose] = useState(initialPurpose);
  const [lookOpen, setLookOpen] = useState(false);
  const [lookTab, setLookTab] = useState<"bot" | "upload">("bot");
  const [look, setLook] = useState(
    () => `${template?.color ?? pick(BOT_AVATAR_COLORS)}${randomMateSuffix()}`,
  );
  const parsedLook = parseBotAvatar(look);
  // Uploaded images have no palette colour; use a neutral band/backdrop instead of the orange fallback.
  const lookColor = parsedLook.isImage ? "#8A94A0" : parsedLook.color;
  const [lookDirty, setLookDirty] = useState(false);
  const [kept, setKept] = useState<ReadonlySet<BotTemplateSkill>>(
    () => new Set(template?.skills ?? []),
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  // 新建先问一句「工作搭子还是虚拟伙伴」（两张卡）；从模板/用途进入时跳过这一步。
  const presetLocksKind = Boolean(preset?.templateId || preset?.purpose);
  const [mode, setMode] = useState<"choose" | "work" | "companion">(
    presetLocksKind ? "work" : "choose",
  );
  const [companionBusy, setCompanionBusy] = useState<string | null>(null);
  const trimmed = name.trim();
  const nameInvalid = submitted && !trimmed;
  const purposeTooLong = purpose.length > BOT_INSTRUCTIONS_MAX_LENGTH;
  const showTemplateLink = Boolean(onOpenTemplates) && !template && !trimmed && !purpose.trim();
  const dirty =
    name !== initialName ||
    purpose !== initialPurpose ||
    lookDirty ||
    Boolean(template && kept.size !== template.skills.length);
  const COUNTER_FROM = Math.floor(BOT_INSTRUCTIONS_MAX_LENGTH * 0.8);

  function requestClose() {
    if (submitting) return;
    if (dirty) {
      setConfirmLeave(true);
      return;
    }
    onCancel();
  }

  async function create() {
    setSubmitted(true);
    if (!trimmed || submitting || purposeTooLong) {
      if (!trimmed) nameRef.current?.focus();
      return;
    }
    setError(null);
    setSubmitting(true);
    const instructions = purpose.trim();
    try {
      await onCreate({
        name: trimmed,
        color: look,
        avatarSet: DEFAULT_NEW_BOT_AVATAR_SET,
        ...(instructions ? { instructions } : {}),
        ...(template ? { templateId: template.id, keptSkills: [...kept] } : {}),
      });
    } catch (err) {
      setError(errorText(err, "创建 Bot 失败"));
      setSubmitting(false);
    }
  }

  async function createCompanion(persona: CompanionPersona) {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    setCompanionBusy(persona.id);
    try {
      // 伙伴不填表：人格模板带上名字与配色，创建后由它先开口。
      await onCreate({
        name: persona.name,
        color: persona.color,
        avatarSet: DEFAULT_NEW_BOT_AVATAR_SET,
        kind: "companion",
        personaId: persona.id,
      });
    } catch (err) {
      setError(errorText(err, "创建伙伴失败"));
      setSubmitting(false);
      setCompanionBusy(null);
    }
  }

  const bandStyle = {
    "--new-bot-band": mode === "companion" ? "#B08968" : lookColor,
  } as CSSProperties;

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          showCloseButton
          aria-describedby={undefined}
          initialFocus={nameRef}
          data-testid="create-bot-dialog"
          className="group grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden rounded-[10px] p-5 sm:max-w-[480px]"
          onKeyDownCapture={(event) => {
            if (event.key === "Tab") event.currentTarget.setAttribute("data-keyboard-nav", "");
          }}
          onPointerDownCapture={(event) => {
            event.currentTarget.removeAttribute("data-keyboard-nav");
          }}
        >
          <div
            aria-hidden
            style={bandStyle}
            className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[84px] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_46%,transparent),transparent)] dark:bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_26%,transparent),transparent)]"
          />
          <DialogHeader className="gap-0.5">
            <DialogTitle className="text-[15px] leading-snug font-semibold">
              {mode === "companion" ? "选一个伙伴" : "新建 Bot"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {mode === "companion"
                ? "挑一个脾气对味的伙伴，创建后它会先跟你打招呼。"
                : mode === "choose"
                  ? "先选类型：工作搭子或虚拟伙伴。"
                  : "给 Bot 起个名字，写下它是谁、做什么，或者从模板开始。"}
            </DialogDescription>
          </DialogHeader>
          {mode === "choose" ? (
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto py-1">
              <p className="text-[13px] text-muted-foreground">它是来帮你干活的，还是来陪你的？</p>
              <button
                type="button"
                aria-label="工作搭子"
                data-testid="create-bot-kind-work"
                onClick={() => {
                  setMode("work");
                  requestAnimationFrame(() => nameRef.current?.focus());
                }}
                className="flex w-full flex-col items-start gap-0.5 rounded-lg border border-border/70 bg-card px-4 py-3.5 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="text-[15px] leading-snug font-semibold">工作搭子</span>
                <span className="text-[13px] leading-5 text-muted-foreground">
                  帮你查资料、写东西、做表格、盯任务
                </span>
              </button>
              <button
                type="button"
                aria-label="虚拟伙伴"
                data-testid="create-bot-kind-companion"
                onClick={() => {
                  setError(null);
                  setMode("companion");
                }}
                className="flex w-full flex-col items-start gap-0.5 rounded-lg border border-border/70 bg-card px-4 py-3.5 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="text-[15px] leading-snug font-semibold">虚拟伙伴</span>
                <span className="text-[13px] leading-5 text-muted-foreground">
                  陪你聊天，记得你说过的事，也会主动找你
                </span>
              </button>
            </div>
          ) : mode === "companion" ? (
            <div className="flex min-h-0 flex-col gap-3">
              <p className="text-[13px] leading-5 text-muted-foreground">
                挑一个脾气对味的，点一下就好。创建后它会先开口跟你打招呼，人格以后在设置里也能改。
              </p>
              <div className="-mx-5 min-h-0 space-y-2 overflow-y-auto px-5">
                {COMPANION_PERSONAS.map((persona) => (
                  <button
                    key={persona.id}
                    type="button"
                    aria-label={persona.name}
                    data-testid={`companion-persona-${persona.id}`}
                    disabled={submitting}
                    onClick={() => void createCompanion(persona)}
                    className="flex w-full items-start gap-3 rounded-lg border border-border/70 bg-card px-3 py-2.5 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
                  >
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-full text-[18px]"
                      style={{
                        background: `color-mix(in srgb, ${persona.color} 24%, var(--dialog))`,
                      }}
                    >
                      {persona.emoji}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="text-sm font-semibold">{persona.name}</span>
                        <span className="text-xs text-muted-foreground">{persona.tagline}</span>
                      </span>
                      <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">
                        {persona.blurb}
                      </span>
                    </span>
                    {companionBusy === persona.id ? (
                      <LoaderCircle className="mt-1 size-4 shrink-0 animate-spin" aria-hidden />
                    ) : null}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="随便来一个"
                  data-testid="companion-persona-random"
                  disabled={submitting}
                  onClick={() => void createCompanion(pick(COMPANION_PERSONAS))}
                  className="flex w-full items-center justify-between rounded-lg border border-dashed border-border px-3 py-2.5 text-left text-[13px] text-muted-foreground transition-colors outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
                >
                  <span>随便来一个</span>
                  <span className="text-xs">交给运气</span>
                </button>
              </div>
              {error ? (
                <p
                  role="alert"
                  data-testid="create-bot-error"
                  className="text-[13px] text-destructive"
                >
                  {error}
                </p>
              ) : null}
              <div className="flex items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-ml-3"
                  disabled={submitting}
                  onClick={() => {
                    setError(null);
                    setMode("choose");
                  }}
                >
                  返回
                </Button>
              </div>
            </div>
          ) : (
            <form
              tabIndex={-1}
              className="flex min-h-0 flex-col gap-4 outline-none"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void create();
                }
              }}
            >
              <div className="-mx-5 -mt-1 min-h-0 space-y-4 overflow-x-hidden overflow-y-auto px-5 pt-1">
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center gap-x-3">
                    <Popover open={lookOpen} onOpenChange={setLookOpen}>
                      <PopoverTrigger
                        render={
                          <button
                            type="button"
                            aria-label="更换头像"
                            data-testid="create-bot-avatar-button"
                            className="group/picture relative size-16 shrink-0 cursor-pointer rounded-[18px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default"
                          />
                        }
                      >
                        <span
                          className="flex size-16 items-center justify-center overflow-hidden rounded-[18px] border border-border/70 shadow-[0_0_0_3px_var(--dialog)] transition-[filter] group-hover/picture:brightness-95"
                          style={{
                            background: `color-mix(in srgb, ${lookColor} 18%, var(--dialog))`,
                          }}
                        >
                          <BotAvatar color={look} size={44} />
                        </span>
                        <span
                          aria-hidden
                          className="absolute -right-1.5 -bottom-1.5 flex size-[22px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_2px_var(--dialog)] transition-colors group-hover/picture:text-foreground group-aria-expanded/picture:text-foreground"
                        >
                          <Pencil className="size-3" />
                        </span>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-3">
                        <Tabs
                          value={lookTab}
                          onValueChange={(next) => setLookTab(next as "bot" | "upload")}
                          className="gap-3"
                        >
                          <TabsList className="w-full">
                            <TabsTrigger value="bot" className="flex-1 text-xs">
                              造型
                            </TabsTrigger>
                            <TabsTrigger value="upload" className="flex-1 text-xs">
                              本地上传
                            </TabsTrigger>
                          </TabsList>
                          <TabsContent value="bot">
                            <BotLookPicker
                              value={look}
                              onChange={(value) => {
                                setLookDirty(true);
                                setLook(value);
                              }}
                            />
                          </TabsContent>
                          <TabsContent value="upload">
                            <BotAvatarUploadArea
                              onPick={(next) => {
                                setLookDirty(true);
                                setLook(next);
                                setLookTab("bot");
                                setLookOpen(false);
                              }}
                            />
                          </TabsContent>
                        </Tabs>
                      </PopoverContent>
                    </Popover>
                    <div className="min-w-0 flex-1">
                      <input
                        ref={nameRef}
                        aria-label="名字"
                        placeholder="名字"
                        autoComplete="off"
                        spellCheck={false}
                        value={name}
                        maxLength={BOT_NAME_MAX_LENGTH}
                        aria-invalid={nameInvalid || undefined}
                        onChange={(event) => setName(event.target.value)}
                        className={cn(
                          "w-full min-w-0 truncate rounded-sm border-0 bg-transparent p-0 text-xl leading-[26px] font-semibold tracking-[-0.018em] outline-none placeholder:text-muted-foreground",
                          "group-data-[keyboard-nav]:focus-visible:outline-1 group-data-[keyboard-nav]:focus-visible:outline-ring/60",
                          "aria-invalid:px-2 aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:outline-destructive",
                        )}
                      />
                      {nameInvalid ? (
                        <p role="alert" className="mt-1 text-xs text-destructive">
                          请填写名字
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="rounded-md border border-input px-3 py-2 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:ring-destructive/20 dark:bg-input/30 dark:has-aria-invalid:ring-destructive/40">
                      <textarea
                        rows={5}
                        autoComplete="off"
                        aria-label="它是谁、做什么"
                        aria-invalid={purposeTooLong || undefined}
                        value={purpose}
                        maxLength={BOT_INSTRUCTIONS_MAX_LENGTH}
                        placeholder="它是谁、做什么"
                        onChange={(event) => setPurpose(event.target.value)}
                        className={cn(
                          "block w-full resize-none border-0 bg-transparent p-0 text-sm leading-5 outline-none placeholder:text-muted-foreground",
                          template ? "max-h-[7lh] min-h-[5lh] [field-sizing:content]" : "h-[5lh]",
                        )}
                      />
                    </div>
                    {purposeTooLong ? (
                      <p role="alert" className="mt-1 text-xs text-destructive">
                        太长 · {purpose.length}/{BOT_INSTRUCTIONS_MAX_LENGTH}
                      </p>
                    ) : purpose.length >= COUNTER_FROM && purpose !== initialPurpose ? (
                      <p className="mt-1 text-right text-xs tabular-nums text-muted-foreground">
                        {purpose.length}/{BOT_INSTRUCTIONS_MAX_LENGTH}
                      </p>
                    ) : null}
                  </div>
                </div>
                {template ? (
                  <BotTemplateParts
                    template={template}
                    kept={kept}
                    onKeptChange={(skill, on) =>
                      setKept(new Set(on ? [...kept, skill] : [...kept].filter((s) => s !== skill)))
                    }
                  />
                ) : null}
                {error ? (
                  <p
                    role="alert"
                    data-testid="create-bot-error"
                    className="text-[13px] text-destructive"
                  >
                    {error}
                  </p>
                ) : null}
              </div>
              <div
                data-slot="dialog-footer"
                className="mt-2 flex shrink-0 flex-wrap items-center gap-2"
              >
                {showTemplateLink ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-3"
                    disabled={submitting}
                    onClick={() => onOpenTemplates?.()}
                  >
                    <LayoutTemplate aria-hidden />
                    模板
                  </Button>
                ) : null}
                <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={submitting}
                    data-testid="create-bot-submit"
                  >
                    {submitting ? (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    ) : null}
                    <span className="text-xs">创建</span>
                    <span
                      aria-hidden
                      className="ml-1 inline-flex items-center gap-0.5 rounded border border-current/25 px-1.5 py-0.5 text-[10px] leading-none font-medium text-current/80"
                    >
                      <span>⌘</span>
                      <CornerDownLeft className="size-3" />
                    </span>
                  </Button>
                </div>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {confirmLeave ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setConfirmLeave(false))}>
          <DialogContent
            showCloseButton={false}
            className="sm:max-w-sm"
            data-testid="create-bot-leave-confirm"
          >
            <DialogHeader>
              <DialogTitle>放弃未保存的修改？</DialogTitle>
              <DialogDescription>关闭后，你刚填的内容不会保留。</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmLeave(false)}>
                继续编辑
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmLeave(false);
                  onCancel();
                }}
              >
                放弃
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
