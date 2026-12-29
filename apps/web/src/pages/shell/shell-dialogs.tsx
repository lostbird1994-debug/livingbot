import { Trans } from "@lingui/react/macro";
import type { Bot, BotSection, Group, Space } from "@livingbot/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@livingbot/ui-web";
import { Pencil, Settings, Trash2 } from "lucide-react";
import type { ComponentProps, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { disbandSharedGroup } from "../../lib/remote-collab";
import type { Panel } from "../../lib/right-panel-state";
import type { createSpaceRpc } from "../../lib/rpc";
import type { CommandPaletteAction } from "./command-palette";
import { CommandPalette } from "./command-palette";
import { BotTemplatesDialog } from "./bot-templates-dialog";
import type { CreateBotDialogInput, CreateBotPreset } from "./create-bot-dialog";
import { CreateBotDialog } from "./create-bot-dialog";
import {
  ClearConversationDialog,
  DeleteBotDialog,
  DeleteItemDialog,
  DeleteSpaceDialog,
  NewBotSectionDialog,
  NewSpaceDialog,
  RenameBotSectionDialog,
} from "./dialogs";

type ChatTarget = { kind: "bot"; chat: Bot } | { kind: "group"; chat: Group };
type SectionTarget = { section: BotSection; spaceId: string };

/** Which of the shell's dialogs and menus are open, and on what. */
export function useShellDialogs() {
  const [deleteTarget, setDeleteTarget] = useState<Bot | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<Group | null>(null);
  const [disbandGroupTarget, setDisbandGroupTarget] = useState<Group | null>(null);
  const [deleteSpaceTarget, setDeleteSpaceTarget] = useState<Space | null>(null);
  const [spaceMenu, setSpaceMenu] = useState<{
    id: string;
    position: { x: number; y: number };
  } | null>(null);
  const spaceMenuAnchor = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (spaceMenu || !spaceMenuAnchor.current) return;
    spaceMenuAnchor.current.focus();
    spaceMenuAnchor.current = null;
  }, [spaceMenu]);
  const closeSpaceMenu = useCallback(() => setSpaceMenu(null), []);
  const [clearTarget, setClearTarget] = useState<ChatTarget | null>(null);
  const [newSectionTarget, setNewSectionTarget] = useState<ChatTarget | null>(null);
  const [renameSectionTarget, setRenameSectionTarget] = useState<SectionTarget | null>(null);
  const [deleteSectionTarget, setDeleteSectionTarget] = useState<SectionTarget | null>(null);
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  /** Set when a Bot's menu opened the new-group dialog: that Bot joins the new group. */
  const [newSpaceBotId, setNewSpaceBotId] = useState<string | null>(null);
  const [createBotOpen, setCreateBotOpen] = useState(false);
  const [createBotPreset, setCreateBotPreset] = useState<CreateBotPreset | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const openCreateBot = useCallback((preset: CreateBotPreset | null = null) => {
    setCreateBotPreset(preset);
    setCreateBotOpen(true);
  }, []);
  const closeCreateBot = useCallback(() => {
    setCreateBotOpen(false);
    setCreateBotPreset(null);
  }, []);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  // A fresh open from the sidebar has no preset; one started from a template sets it just before opening.
  useEffect(() => {
    if (!createBotOpen) setCreateBotPreset(null);
  }, [createBotOpen]);
  return {
    deleteTarget,
    setDeleteTarget,
    deleteGroupTarget,
    setDeleteGroupTarget,
    disbandGroupTarget,
    setDisbandGroupTarget,
    deleteSpaceTarget,
    setDeleteSpaceTarget,
    spaceMenu,
    setSpaceMenu,
    spaceMenuAnchor,
    closeSpaceMenu,
    clearTarget,
    setClearTarget,
    newSectionTarget,
    setNewSectionTarget,
    renameSectionTarget,
    setRenameSectionTarget,
    deleteSectionTarget,
    setDeleteSectionTarget,
    newSpaceOpen,
    setNewSpaceOpen,
    newSpaceBotId,
    setNewSpaceBotId,
    createBotOpen,
    setCreateBotOpen,
    openCreateBot,
    closeCreateBot,
    createBotPreset,
    setCreateBotPreset,
    templatesOpen,
    setTemplatesOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
  };
}

export type ShellDialogsState = ReturnType<typeof useShellDialogs>;

/** The shell's confirmation dialogs, the space menu, and the command palette. */
export function ShellDialogs({
  dialogs,
  rpc,
  spaces,
  bots,
  activeId,
  activeGroupId,
  alive,
  navigate,
  setPanel,
  refreshBots,
  removeSpace,
  renameSpace,
  openSpaceSettings,
  closeMobileSidebar,
  createBot,
  clearOpenThread,
  hideOpenConversation,
  deleteRoutineDialogProps,
  paletteActions,
}: {
  dialogs: ShellDialogsState;
  rpc: ReturnType<typeof createSpaceRpc>;
  spaces: Space[];
  bots: Bot[];
  activeId: string | undefined;
  activeGroupId: string | undefined;
  alive: RefObject<boolean>;
  navigate: (path: string) => void;
  setPanel: (panel: Panel) => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  removeSpace: (spaceId: string) => Promise<void>;
  renameSpace: (spaceId: string, name: string) => Promise<void>;
  openSpaceSettings: (spaceId: string) => void;
  closeMobileSidebar: () => void;
  createBot: (input: CreateBotDialogInput) => Promise<void>;
  clearOpenThread: () => void;
  /** Folds the open chat's current messages out of this device's view without deleting them. */
  hideOpenConversation?: () => void;
  deleteRoutineDialogProps: ComponentProps<typeof DeleteItemDialog> | null;
  paletteActions: CommandPaletteAction[];
}) {
  const {
    deleteTarget,
    setDeleteTarget,
    deleteGroupTarget,
    setDeleteGroupTarget,
    disbandGroupTarget,
    setDisbandGroupTarget,
    deleteSpaceTarget,
    setDeleteSpaceTarget,
    spaceMenu,
    setSpaceMenu,
    closeSpaceMenu,
    clearTarget,
    setClearTarget,
    newSectionTarget,
    setNewSectionTarget,
    renameSectionTarget,
    setRenameSectionTarget,
    deleteSectionTarget,
    setDeleteSectionTarget,
    newSpaceOpen,
    setNewSpaceOpen,
    newSpaceBotId,
    setNewSpaceBotId,
    createBotOpen,
    setCreateBotOpen,
    setCreateBotPreset,
    createBotPreset,
    templatesOpen,
    setTemplatesOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
  } = dialogs;
  const spaceMenuTarget = spaceMenu
    ? (spaces.find((space) => space.id === spaceMenu.id) ?? null)
    : null;
  return (
    <>
      {spaceMenu ? (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) closeSpaceMenu();
          }}
        >
          {/* Invisible anchor at the pointer position, mirroring the bot menu. */}
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                tabIndex={-1}
                aria-hidden
                className="fixed size-0 p-0 opacity-0"
                style={{ left: spaceMenu.position.x, top: spaceMenu.position.y }}
              />
            }
          />
          <DropdownMenuContent
            aria-label="分组菜单"
            align="start"
            sideOffset={0}
            className="w-[220px]"
          >
            {spaceMenuTarget?.canRename ? (
              <DropdownMenuItem
                onClick={() => {
                  const next = window.prompt("分组名称", spaceMenuTarget.name)?.trim();
                  setSpaceMenu(null);
                  if (next && next !== spaceMenuTarget.name) {
                    void renameSpace(spaceMenuTarget.id, next);
                  }
                }}
              >
                <Pencil />
                重命名
              </DropdownMenuItem>
            ) : null}
            {spaceMenuTarget ? (
              <DropdownMenuItem
                onClick={() => {
                  setSpaceMenu(null);
                  openSpaceSettings(spaceMenuTarget.id);
                }}
              >
                <Settings />
                分组设置
              </DropdownMenuItem>
            ) : null}
            {spaceMenuTarget?.canDelete ? (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  setDeleteSpaceTarget(spaceMenuTarget);
                  setSpaceMenu(null);
                }}
              >
                <Trash2 />
                删除分组
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {deleteTarget ? (
        <DeleteBotDialog
          bot={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={async (deleteMemories) => {
            await rpc.bots.remove({ botId: deleteTarget.id, deleteMemories });
            setDeleteTarget(null);
            setPanel(null);
            await refreshBots(true);
          }}
        />
      ) : null}

      {deleteGroupTarget ? (
        <DeleteItemDialog
          item={deleteGroupTarget}
          noun="group"
          description={
            deleteGroupTarget.sharedGroupId
              ? "这个群正在共享给同事。删除后本机聊天记录无法找回，同事也会被移出这个群。只想停止共享、保留聊天记录，请改用右键菜单里的「解散共享群」。"
              : undefined
          }
          onCancel={() => setDeleteGroupTarget(null)}
          onConfirm={async () => {
            // A shared group answers to colleagues too: end the share properly first so
            // their devices see it disbanded instead of silently disappearing.
            if (deleteGroupTarget.sharedGroupId) {
              await disbandSharedGroup(deleteGroupTarget.sharedGroupId).catch(() => undefined);
            }
            await rpc.groups.remove({ groupId: deleteGroupTarget.id });
            setDeleteGroupTarget(null);
            setPanel(null);
            await refreshBots(true);
          }}
        />
      ) : null}

      {disbandGroupTarget ? (
        <DeleteItemDialog
          item={disbandGroupTarget}
          noun="group"
          title="解散共享群？"
          description="解散后，同事会被移出这个群，邀请码立即失效；群里的聊天记录会留在你的本机。"
          confirmLabel="解散共享群"
          onCancel={() => setDisbandGroupTarget(null)}
          onConfirm={async () => {
            if (!disbandGroupTarget.sharedGroupId) return;
            await disbandSharedGroup(disbandGroupTarget.sharedGroupId);
            setDisbandGroupTarget(null);
            await refreshBots(true);
          }}
        />
      ) : null}

      {deleteSpaceTarget ? (
        <DeleteSpaceDialog
          space={deleteSpaceTarget}
          onCancel={() => setDeleteSpaceTarget(null)}
          onConfirm={async () => {
            await removeSpace(deleteSpaceTarget.id);
            setDeleteSpaceTarget(null);
          }}
        />
      ) : null}

      {newSectionTarget ? (
        <NewBotSectionDialog
          bot={newSectionTarget.chat}
          onCancel={() => setNewSectionTarget(null)}
          onConfirm={async (name) => {
            await rpc.botSections.create(
              newSectionTarget.kind === "bot"
                ? { botId: newSectionTarget.chat.id, name }
                : { groupId: newSectionTarget.chat.id, name },
            );
            setNewSectionTarget(null);
            await refreshBots();
          }}
        />
      ) : null}

      {renameSectionTarget ? (
        <RenameBotSectionDialog
          section={renameSectionTarget.section}
          onCancel={() => setRenameSectionTarget(null)}
          onConfirm={async (name) => {
            await rpc.botSections.update(
              {
                sectionId: renameSectionTarget.section.id,
                name,
              },
              { context: { spaceId: renameSectionTarget.spaceId } },
            );
            setRenameSectionTarget(null);
            await refreshBots();
          }}
        />
      ) : null}

      {deleteSectionTarget ? (
        <DeleteItemDialog
          item={deleteSectionTarget.section}
          noun="section"
          description={<Trans>Its bots and groups are kept and leave the section.</Trans>}
          onCancel={() => setDeleteSectionTarget(null)}
          onConfirm={async () => {
            await rpc.botSections.remove(
              { sectionId: deleteSectionTarget.section.id },
              { context: { spaceId: deleteSectionTarget.spaceId } },
            );
            setDeleteSectionTarget(null);
            await refreshBots();
          }}
        />
      ) : null}

      <CommandPalette
        open={commandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
        bots={bots}
        onSelectBot={(id) => {
          closeMobileSidebar();
          navigate(`/app/${id}`);
        }}
        actions={paletteActions.map((action) => ({
          ...action,
          onSelect: () => {
            closeMobileSidebar();
            action.onSelect();
          },
        }))}
      />

      {templatesOpen ? (
        <BotTemplatesDialog
          onClose={() => setTemplatesOpen(false)}
          onUse={(template) => {
            // Opened over the templates dialog; cancel returns to it, a successful create closes both.
            setCreateBotPreset({ templateId: template.id });
            setCreateBotOpen(true);
          }}
          onBlank={(purpose) => {
            setCreateBotPreset(purpose ? { purpose } : null);
            setCreateBotOpen(true);
          }}
        />
      ) : null}
      {createBotOpen ? (
        <CreateBotDialog
          key={createBotPreset?.templateId ?? createBotPreset?.purpose ?? "blank"}
          preset={createBotPreset ?? undefined}
          existingNames={bots.map((bot) => bot.name)}
          onCancel={dialogs.closeCreateBot}
          onCreate={createBot}
          onOpenTemplates={() => {
            dialogs.closeCreateBot();
            setTemplatesOpen(true);
          }}
        />
      ) : null}

      {newSpaceOpen ? (
        <NewSpaceDialog
          onCancel={() => {
            setNewSpaceOpen(false);
            setNewSpaceBotId(null);
          }}
          onCreate={async (name) => (await rpc.spaces.create({ name })).id}
          onDone={(spaceId) => {
            setNewSpaceOpen(false);
            const botId = newSpaceBotId;
            setNewSpaceBotId(null);
            void (async () => {
              if (botId) {
                await rpc.bots.update({ botId, spaceId }).catch(() => undefined);
              }
              if (!alive.current) return;
              await refreshBots().catch(() => undefined);
            })();
          }}
        />
      ) : null}

      {clearTarget ? (
        <ClearConversationDialog
          bot={clearTarget.chat}
          onCancel={() => setClearTarget(null)}
          onHide={
            hideOpenConversation &&
            ((clearTarget.kind === "bot" && activeId === clearTarget.chat.id) ||
              (clearTarget.kind === "group" && activeGroupId === clearTarget.chat.id))
              ? hideOpenConversation
              : undefined
          }
          onConfirm={async () => {
            await rpc.threads.clear(
              clearTarget.kind === "bot"
                ? { botId: clearTarget.chat.id }
                : { groupId: clearTarget.chat.id },
            );
            if (
              (clearTarget.kind === "bot" && activeId === clearTarget.chat.id) ||
              (clearTarget.kind === "group" && activeGroupId === clearTarget.chat.id)
            ) {
              clearOpenThread();
            }
            setClearTarget(null);
            await refreshBots();
          }}
        />
      ) : null}

      {deleteRoutineDialogProps ? <DeleteItemDialog {...deleteRoutineDialogProps} /> : null}
    </>
  );
}
