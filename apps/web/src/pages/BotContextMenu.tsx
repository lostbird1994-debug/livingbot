import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@livingbot/contracts";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@livingbot/ui-web";
import {
  Archive,
  Bell,
  BellDot,
  Check,
  Copy,
  Eraser,
  Folder,
  FolderPlus,
  Pencil,
  Pin,
  Trash2,
  Unplug,
} from "lucide-react";

type ChatMenuTarget = Pick<Bot, "name" | "pinned" | "unread"> & {
  spaceId?: string | null;
};

/** A roster row's context menu content; `onClose` serves the lazy-load error fallback. */
export function BotContextMenu({
  bot,
  onTogglePinned,
  spaces,
  currentSpaceId,
  onMoveToSpace,
  onCreateSpace,
  onToggleUnread,
  onEdit,
  onDuplicate,
  onClear,
  onArchive,
  onDelete,
  onDisband,
}: {
  bot: ChatMenuTarget;
  onClose: () => void;
  onTogglePinned: () => void;
  /** Groups this chat can move to. Omit for chats that cannot change groups. */
  spaces?: { id: string; name: string }[];
  currentSpaceId?: string;
  onMoveToSpace?: (spaceId: string) => void;
  onCreateSpace?: () => void;
  onToggleUnread: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onClear: () => void;
  onArchive: () => void;
  onDelete: () => void;
  /** Present only while a group is shared with colleagues. */
  onDisband?: () => void;
}) {
  const { t } = useLingui();
  const activeSpace = currentSpaceId ?? bot.spaceId ?? "local";

  return (
    <ContextMenuContent
      aria-label={t`Actions for ${bot.name}`}
      className="max-h-[min(420px,calc(100vh-16px))] w-[264px] overflow-y-auto"
    >
      <ContextMenuItem onClick={onTogglePinned}>
        <Pin />
        {bot.pinned ? t`Unpin` : t`Pin`}
      </ContextMenuItem>
      {spaces && onMoveToSpace ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Folder />
            移动到分组
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-[min(420px,calc(100vh-16px))] min-w-[180px] overflow-y-auto">
            {spaces.map((space) => (
              <ContextMenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                <Folder />
                <span dir="auto">{space.id === "local" ? "未分组" : space.name}</span>
                {activeSpace === space.id ? <Check className="ms-auto" /> : null}
              </ContextMenuItem>
            ))}
            {onCreateSpace ? (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem onClick={onCreateSpace}>
                  <FolderPlus />
                  新建分组…
                </ContextMenuItem>
              </>
            ) : null}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuItem onClick={onToggleUnread}>
        {bot.unread ? <BellDot /> : <Bell />}
        {bot.unread ? t`Mark as Read` : t`Mark as Unread`}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onEdit}>
        <Pencil />
        {t`Edit Profile`}
      </ContextMenuItem>
      <ContextMenuItem onClick={onDuplicate}>
        <Copy />
        {t`Duplicate`}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onClear}>
        <Eraser />
        {t`Clear conversation`}
      </ContextMenuItem>
      <ContextMenuItem onClick={onArchive}>
        <Archive />
        {t`Archive`}
      </ContextMenuItem>
      {onDisband ? (
        <ContextMenuItem onClick={onDisband}>
          <Unplug />
          解散共享群
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem variant="destructive" onClick={onDelete}>
        <Trash2 />
        {t`Delete`}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
