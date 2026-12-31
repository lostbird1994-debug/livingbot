import { USER_PROFILE_MAX_DOC, USER_PROFILE_MAX_NAME } from "@livingbot/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  cn,
} from "@livingbot/ui-web";
import { CornerDownLeft, ImageOff, LoaderCircle, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { errorText } from "../lib/user-error";
import { loadUserProfile, saveUserProfile, useUserProfile } from "../lib/user-profile";
import { UserAvatar } from "./UserAvatar";

const AVATAR_SIZE = 256;
/** The character counter only shows up as the document nears its limit. */
const COUNTER_FROM = Math.floor(USER_PROFILE_MAX_DOC * 0.8);

/** Crops the chosen picture to a square and shrinks it, so the profile stays small. */
async function avatarFromFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择一张图片");
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法处理这张图片");
  const scale = Math.max(AVATAR_SIZE / bitmap.width, AVATAR_SIZE / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.drawImage(bitmap, (AVATAR_SIZE - width) / 2, (AVATAR_SIZE - height) / 2, width, height);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.9);
}

/** The user's own profile: picture, name and the global USER.md every bot receives. */
export function UserProfileDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const stored = useUserProfile();
  const [name, setName] = useState(stored.name);
  const [avatar, setAvatar] = useState<string | null>(stored.avatar);
  const [userDoc, setUserDoc] = useState(stored.userDoc);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wasOpen, setWasOpen] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(stored.name);
      setAvatar(stored.avatar);
      setUserDoc(stored.userDoc);
      setError("");
      void loadUserProfile();
    }
  }

  async function pickAvatar(file: File | undefined) {
    if (!file) return;
    setError("");
    try {
      setAvatar(await avatarFromFile(file));
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await saveUserProfile({ name, avatar, userDoc });
      onOpenChange(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        initialFocus={nameRef}
        data-testid="user-profile-dialog"
        className="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden rounded-[10px] p-5 sm:max-w-[480px]"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[84px] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--primary)_16%,transparent),transparent)] dark:bg-[linear-gradient(180deg,color-mix(in_srgb,var(--primary)_12%,transparent),transparent)]"
        />
        <DialogHeader className="gap-0.5">
          <DialogTitle className="text-[15px] leading-snug font-semibold">个人资料</DialogTitle>
          <DialogDescription className="sr-only">
            头像、名字和全局 USER.md，所有 Bot 都会看到。
          </DialogDescription>
        </DialogHeader>
        <form
          tabIndex={-1}
          className="flex min-h-0 flex-col gap-4 outline-none"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void save();
            }
          }}
        >
          <div className="-mx-5 -mt-1 min-h-0 space-y-4 overflow-x-hidden overflow-y-auto px-5 pt-1">
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center gap-x-3">
                <button
                  type="button"
                  aria-label="更换头像"
                  className="group/picture relative size-16 shrink-0 cursor-pointer rounded-[18px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default"
                  onClick={() => fileRef.current?.click()}
                >
                  <span
                    className="flex size-16 items-center justify-center overflow-hidden rounded-[18px] border border-border/70 shadow-[0_0_0_3px_var(--dialog)] transition-[filter] group-hover/picture:brightness-95"
                    style={{ background: "color-mix(in srgb, var(--primary) 10%, var(--dialog))" }}
                  >
                    <UserAvatar profile={{ name, avatar }} size={44} />
                  </span>
                  <span
                    aria-hidden
                    className="absolute -right-1.5 -bottom-1.5 flex size-[22px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_2px_var(--dialog)] transition-colors group-hover/picture:text-foreground"
                  >
                    <Pencil className="size-3" />
                  </span>
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  aria-label="选择头像图片"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void pickAvatar(file);
                  }}
                />
                <div className="min-w-0 flex-1">
                  <input
                    ref={nameRef}
                    aria-label="名字"
                    placeholder="怎么称呼你"
                    autoComplete="off"
                    spellCheck={false}
                    value={name}
                    maxLength={USER_PROFILE_MAX_NAME}
                    onChange={(event) => setName(event.target.value)}
                    className={cn(
                      "w-full min-w-0 truncate rounded-sm border-0 bg-transparent p-0 text-xl leading-[26px] font-semibold tracking-[-0.018em] outline-none placeholder:text-muted-foreground",
                      "focus-visible:outline-1 focus-visible:outline-ring/60",
                    )}
                  />
                </div>
              </div>
              <div>
                <div className="rounded-md border border-input px-3 py-2 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
                  <textarea
                    rows={5}
                    autoComplete="off"
                    aria-label="全局 USER.md"
                    value={userDoc}
                    maxLength={USER_PROFILE_MAX_DOC}
                    placeholder="例如：我主要做跨境电商，回答尽量简洁，默认用中文。"
                    onChange={(event) => setUserDoc(event.target.value)}
                    className="block h-[5lh] w-full resize-none border-0 bg-transparent p-0 text-sm leading-5 outline-none placeholder:text-muted-foreground"
                  />
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    所有 Bot 都会看到，和每个 Bot 自己的工作区 USER.md、共享规则叠加。
                  </p>
                  {userDoc.length >= COUNTER_FROM ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {userDoc.length}/{USER_PROFILE_MAX_DOC}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            {error ? (
              <p role="alert" className="text-[13px] text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <div
            data-slot="dialog-footer"
            className="mt-2 flex shrink-0 flex-wrap items-center gap-2"
          >
            {avatar ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-3"
                disabled={busy}
                onClick={() => setAvatar(null)}
              >
                <ImageOff aria-hidden />
                移除头像
              </Button>
            ) : null}
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
                <span className="text-xs">保存</span>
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
  );
}
