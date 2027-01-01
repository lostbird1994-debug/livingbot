import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { BotAvatarSet } from "@livingbot/contracts";
import {
  COMPANION_AVATARS,
  companionAvatarAt,
  companionAvatarIndex,
  companionAvatarsInDisplayOrder,
} from "@livingbot/core";
import {
  BOT_AVATAR_COLORS,
  BotAvatar,
  BotShapePreview,
  DEFAULT_BOT_AVATAR_COLOR,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  defaultBotAvatarValue,
  parseBotAvatar,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@livingbot/ui-web";
import { Button } from "@livingbot/ui-web/components/ui/button";
import { Check, Pencil, Upload, X } from "lucide-react";
import type { ClipboardEvent, DragEvent } from "react";
import { useRef, useState } from "react";

/**
 * The companion cast and the color row for a bot's look. The grid shows every character in
 * display order; `identity` tells the picker which one is this bot's own when nothing is pinned.
 * Display order is visual only — pins store each character's stable code.
 */
export function BotLookPicker({
  value,
  identity,
  onChange,
}: {
  value: string;
  identity?: string;
  onChange: (value: string) => void;
}) {
  const parsed = parseBotAvatar(value);
  const currentColor = parsed.color || DEFAULT_BOT_AVATAR_COLOR;
  const pinnedCode = parsed.companionCode;
  const ownCharacter = companionAvatarAt(
    companionAvatarIndex(identity || parsed.color || "preview"),
  );

  function selectColor(color: string) {
    onChange(pinnedCode === undefined ? color : `${color}::mate_${pinnedCode}`);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 place-items-center gap-2">
        {companionAvatarsInDisplayOrder().map((character) => (
          <BotShapePreview
            key={character.id}
            identity={identity}
            characterIndex={COMPANION_AVATARS.indexOf(character)}
            label={character.species}
            color={currentColor}
            selected={
              pinnedCode === undefined
                ? character.id === ownCharacter.id
                : character.code === pinnedCode
            }
            onClick={() => onChange(`${currentColor}::mate_${character.code}`)}
          />
        ))}
      </div>

      <div className="border-t border-border pt-2">
        <div className="grid grid-cols-6 place-items-center gap-2">
          {BOT_AVATAR_COLORS.map((color) => {
            const selected = currentColor.toLowerCase() === color.toLowerCase() && !parsed.isImage;
            return (
              <button
                key={color}
                type="button"
                onClick={() => selectColor(color)}
                aria-label={t`Color ${color}`}
                aria-pressed={selected}
                className={`size-6 rounded-full border transition-transform hover:scale-110 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "scale-105 border-transparent ring-2 ring-foreground ring-offset-2 ring-offset-popover"
                    : "border-border"
                }`}
                style={{ backgroundColor: color }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Reads a picked image, center-crops it to a 256px circle-friendly square, and hands back a webp data URL. */
export function readBotAvatarFile(file: File, onDone: (dataUrl: string) => void) {
  if (!file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    const src = event.target?.result as string;
    if (!src) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const targetSize = 256;
      canvas.width = targetSize;
      canvas.height = targetSize;
      if (!ctx) return;

      ctx.beginPath();
      ctx.arc(targetSize / 2, targetSize / 2, targetSize / 2, 0, Math.PI * 2);
      ctx.clip();

      const minDim = Math.min(img.width, img.height);
      const sx = (img.width - minDim) / 2;
      const sy = (img.height - minDim) / 2;
      ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, targetSize, targetSize);

      onDone(canvas.toDataURL("image/webp", 0.9));
    };
    img.src = src;
  };
  reader.readAsDataURL(file);
}

/** Drop zone / file picker / paste target shared by the avatar studio and the new-bot dialog. */
export function BotAvatarUploadArea({ onPick }: { onPick: (dataUrl: string) => void }) {
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) readBotAvatarFile(file, onPick);
  }

  function handlePaste(event: ClipboardEvent<HTMLButtonElement>) {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item?.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) {
        readBotAvatarFile(file, onPick);
        break;
      }
    }
  }

  return (
    <button
      type="button"
      aria-label={t`Image upload area`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      onPaste={handlePaste}
      onClick={() => fileInputRef.current?.click()}
      className={`flex w-full flex-col items-center justify-center rounded-xl border border-dashed p-6 text-center transition-colors ${
        dragOver
          ? "border-primary bg-primary/10"
          : "border-border bg-muted hover:border-foreground/30"
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) readBotAvatarFile(file, onPick);
        }}
      />
      <div className="mb-2 grid size-10 place-items-center rounded-full bg-secondary text-muted-foreground">
        <Upload size={18} strokeWidth={1.8} />
      </div>
      <p className="text-[12.5px] font-medium text-muted-foreground">
        <Trans>Drag, drop, or paste an image</Trans>
      </p>
      <span className="mt-3 rounded-lg bg-secondary px-3 py-1.5 text-xs font-medium text-foreground">
        <Trans>Choose file</Trans>
      </span>
    </button>
  );
}

export interface AvatarStudioPopoverProps {
  value: string;
  identity?: string;
  status?: string;
  avatarSet?: BotAvatarSet;
  size?: number;
  onChange: (value: string, avatarSet?: BotAvatarSet) => void;
  disabled?: boolean;
  /** Lets a caller that has its own trigger own the dialog's open state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}

export function AvatarStudioPopover({
  value,
  identity,
  status,
  avatarSet = "organic",
  size = 72,
  onChange,
  disabled = false,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: AvatarStudioPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const [activeTab, setActiveTab] = useState<"bot" | "upload">("bot");

  function restoreDefaultAvatar() {
    const next = defaultBotAvatarValue(value);
    if (next !== value) onChange(next);
  }

  return (
    <>
      {hideTrigger ? null : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen(true)}
          className="group relative cursor-pointer rounded-2xl outline-none transition-transform hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t`Customize bot avatar`}
          data-testid="avatar-studio-trigger"
        >
          <BotAvatar
            color={value}
            identity={identity}
            size={size}
            status={status}
            avatarSet={avatarSet}
          />
          <div className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full border-2 border-background bg-secondary text-foreground shadow-md transition-transform group-hover:scale-110">
            <Pencil size={12} strokeWidth={2.2} />
          </div>
        </button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          className="w-[360px] max-w-full gap-4 rounded-3xl p-5 sm:max-w-[360px]"
          data-testid="avatar-studio"
        >
          <DialogHeader className="flex-row items-center justify-between space-y-0">
            <DialogTitle className="text-[14px] font-semibold tracking-tight">
              <Trans>Avatar Studio</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Choose a bot shape, color, or upload an image</Trans>
            </DialogDescription>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-full text-muted-foreground"
              aria-label={t`Close`}
            >
              <X size={16} />
            </Button>
          </DialogHeader>

          <div className="flex flex-col items-center justify-center py-2">
            <BotAvatar
              color={value}
              identity={identity}
              size={78}
              status={status}
              avatarSet={avatarSet}
            />
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(next) => setActiveTab(next as "bot" | "upload")}
            className="gap-4"
          >
            <div className="flex items-center justify-between border-b border-border pb-1">
              <TabsList className="rounded-full">
                <TabsTrigger value="bot" className="rounded-full px-3 text-xs">
                  <Trans>Bot</Trans>
                </TabsTrigger>
                <TabsTrigger value="upload" className="rounded-full px-3 text-xs">
                  <Trans>Upload</Trans>
                </TabsTrigger>
              </TabsList>

              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={restoreDefaultAvatar}
                className="text-xs text-muted-foreground"
              >
                <Trans>Reset</Trans>
              </Button>
            </div>

            <TabsContent value="bot" className="pt-1" data-testid="avatar-studio-bot-tab">
              <BotLookPicker
                value={value}
                identity={identity}
                onChange={(next) => onChange(next)}
              />
            </TabsContent>
            <TabsContent value="upload">
              <BotAvatarUploadArea
                onPick={(next) => {
                  onChange(next);
                  setOpen(false);
                }}
              />
            </TabsContent>
          </Tabs>

          <DialogFooter className="border-border sm:justify-end">
            <Button variant="secondary" size="sm" type="button" onClick={() => setOpen(false)}>
              <Check size={14} />
              <Trans>Done</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
