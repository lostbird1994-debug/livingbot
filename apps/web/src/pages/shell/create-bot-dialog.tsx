// 照抄 Orca 的 NewBotDialog：480px 表单宽、统一 p-5 内边距、顶部渐变色带、64px 圆角方形头像块 + 铅笔徽标、
// 大字名字、Identity 文本框、模板部件 chips、无灰底条的底部（模板链接 + 带 ⌘↵ 键帽的创建按钮）、未保存草稿离开确认。
// LivingBot 没有的能力（运行电脑、选 Agent、选模型与权限、项目）按约定隐藏不做。
import type { BotAvatarSet, BotTemplateSkill } from "@livingbot/contracts";
import {
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  DEFAULT_NEW_BOT_AVATAR_SET,
  botTemplate,
  freeBotName,
  templateIdentity,
} from "@livingbot/contracts";
import {
  newClientId,
  ORGANIC_AVATAR_HEART_FAMILY,
  ORGANIC_AVATAR_LOOKS,
  organicAvatarFamily,
  organicAvatarSampleIdentity,
} from "@livingbot/core";
import {
  BOT_AVATAR_COLORS,
  BotAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
  parseBotAvatar,
} from "@livingbot/ui-web";
import { CornerDownLeft, LayoutTemplate, LoaderCircle, Pencil } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";
import { errorText } from "../../lib/user-error";
import { BotLookPicker } from "./avatar-studio-popover";
import { BotTemplateParts } from "./bot-template-parts";

/** One preview identity per organic look, so the dialog can show a body before the bot has an id. */
const ORGANIC_IDENTITIES = ORGANIC_AVATAR_LOOKS.map(organicAvatarSampleIdentity);

function pick<T>(options: readonly T[]): T {
  return options[Math.floor(Math.random() * options.length)]!;
}

export interface CreateBotDialogInput {
  name: string;
  color: string;
  /** Reserve the logo preview's persistent seed through creation and retries. */
  id?: string;
  avatarSet: BotAvatarSet;
  /** The organic family the preview drew; omitted when a studio shape is picked. */
  avatarFamily?: number;
  /** The identity text written into the new bot's SOUL.md. */
  instructions?: string;
  /** Built-in template to start from; its skills and schedules are copied once. */
  templateId?: string;
  /** Template skills to install; omitted installs every skill of the template. */
  keptSkills?: string[];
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
  const [previewId] = useState(() => {
    let id: string;
    do {
      id = `c${newClientId().replaceAll("-", "").slice(0, 24)}`;
    } while (organicAvatarFamily(id) === ORGANIC_AVATAR_HEART_FAMILY);
    return id;
  });
  const [look, setLook] = useState(() => ({
    value: template?.color ?? pick(BOT_AVATAR_COLORS),
    identity: pick(ORGANIC_IDENTITIES),
  }));
  const [avatarSet, setAvatarSet] = useState<BotAvatarSet>(DEFAULT_NEW_BOT_AVATAR_SET);
  const [lookDirty, setLookDirty] = useState(false);
  const [kept, setKept] = useState<ReadonlySet<BotTemplateSkill>>(
    () => new Set(template?.skills ?? []),
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const trimmed = name.trim();
  const nameInvalid = submitted && !trimmed;
  const purposeTooLong = purpose.length > BOT_INSTRUCTIONS_MAX_LENGTH;
  const showTemplateLink =
    Boolean(onOpenTemplates) && !template && !trimmed && !purpose.trim();
  const dirty =
    name !== initialName || purpose !== initialPurpose || lookDirty || Boolean(template && kept.size !== template.skills.length);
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
    const organic =
      avatarSet === "organic" && parseBotAvatar(look.value).shapeIndex === undefined;
    const instructions = purpose.trim();
    try {
      await onCreate({
        name: trimmed,
        color: look.value,
        ...(avatarSet === "livingbot" ? { id: previewId } : {}),
        avatarSet,
        ...(organic ? { avatarFamily: organicAvatarFamily(look.identity) } : {}),
        ...(instructions ? { instructions } : {}),
        ...(template
          ? { templateId: template.id, keptSkills: [...kept] }
          : {}),
      });
    } catch (err) {
      setError(errorText(err, "创建 Bot 失败"));
      setSubmitting(false);
    }
  }

  const bandStyle = { "--new-bot-band": look.value } as CSSProperties;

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
            <DialogTitle className="text-[15px] leading-snug font-semibold">新建 Bot</DialogTitle>
            <DialogDescription className="sr-only">
              给 Bot 起个名字，写下它是谁、做什么，或者从模板开始。
            </DialogDescription>
          </DialogHeader>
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
                          background: `color-mix(in srgb, ${look.value} 18%, var(--dialog))`,
                        }}
                      >
                        <BotAvatar
                          color={look.value}
                          identity={avatarSet === "livingbot" ? previewId : look.identity}
                          size={44}
                          avatarSet={avatarSet}
                        />
                      </span>
                      <span
                        aria-hidden
                        className="absolute -right-1.5 -bottom-1.5 flex size-[22px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_2px_var(--dialog)] transition-colors group-hover/picture:text-foreground group-aria-expanded/picture:text-foreground"
                      >
                        <Pencil className="size-3" />
                      </span>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className="w-80 max-w-[calc(100vw-2rem)] p-3"
                    >
                      <BotLookPicker
                        value={look.value}
                        identity={avatarSet === "livingbot" ? previewId : look.identity}
                        organicIdentities={ORGANIC_IDENTITIES}
                        avatarSet={avatarSet}
                        onAvatarSetChange={(set, value) => {
                          setLookDirty(true);
                          setAvatarSet(set);
                          setLook((current) => ({ ...current, value }));
                        }}
                        onChange={(value, identity) => {
                          setLookDirty(true);
                          setLook((current) => ({
                            ...current,
                            value,
                            identity: identity ?? current.identity,
                          }));
                        }}
                      />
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
                        template
                          ? "max-h-[7lh] min-h-[5lh] [field-sizing:content]"
                          : "h-[5lh]",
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
                <p role="alert" data-testid="create-bot-error" className="text-[13px] text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <div data-slot="dialog-footer" className="mt-2 flex shrink-0 flex-wrap items-center gap-2">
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
                <Button type="submit" size="sm" disabled={submitting} data-testid="create-bot-submit">
                  {submitting ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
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
        </DialogContent>
      </Dialog>
      {confirmLeave ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setConfirmLeave(false))}>
          <DialogContent showCloseButton={false} className="sm:max-w-sm" data-testid="create-bot-leave-confirm">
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
