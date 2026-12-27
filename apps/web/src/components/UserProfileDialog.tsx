import { USER_PROFILE_MAX_DOC, USER_PROFILE_MAX_NAME } from "@livingbot/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
} from "@livingbot/ui-web";
import { useRef, useState } from "react";
import { loadUserProfile, saveUserProfile, useUserProfile } from "../lib/user-profile";
import { errorText } from "../lib/user-error";
import { UserAvatar } from "./UserAvatar";

const AVATAR_SIZE = 256;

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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>个人资料</DialogTitle>
          <DialogDescription>所有 Bot 都会看到这里的名字和全局 USER.md。</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-4">
          <UserAvatar profile={{ name, avatar }} size={64} />
          <div className="flex flex-col items-start gap-1.5">
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
              选择图片
            </Button>
            {avatar ? (
              <Button variant="ghost" size="sm" onClick={() => setAvatar(null)}>
                移除头像
              </Button>
            ) : null}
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
          </div>
        </div>
        <label className="grid gap-1.5 text-sm">
          <span>名字</span>
          <Input
            aria-label="名字"
            value={name}
            maxLength={USER_PROFILE_MAX_NAME}
            placeholder="Bot 怎么称呼你"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="grid gap-1.5 text-sm">
          <span className="flex items-baseline justify-between">
            <span>全局 USER.md</span>
            <span className="text-xs text-muted-foreground">
              {userDoc.length}/{USER_PROFILE_MAX_DOC}
            </span>
          </span>
          <Textarea
            aria-label="全局 USER.md"
            className="min-h-32"
            value={userDoc}
            maxLength={USER_PROFILE_MAX_DOC}
            placeholder="例如：我主要做跨境电商，回答尽量简洁，默认用中文。"
            onChange={(event) => setUserDoc(event.target.value)}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          对所有 Bot 生效，和每个 Bot 自己的工作区 USER.md、共享规则叠加。
        </p>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
