import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group, Space, ThreadSnapshot } from "@livingbot/contracts";
import {
  BotAvatar,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ContextMenu,
  ContextMenuTrigger,
  GroupAvatar,
} from "@livingbot/ui-web";
import { ChevronDown, CircleAlert, Inbox, Lock, Mail, MoreHorizontal, Pencil } from "lucide-react";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { Suspense, useState } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { SharedGroupBadge } from "../../components/SharedGroupBadge";
import { peerActivity, usePeerLetters } from "../../components/peer-letters";
import type { BotsSidebarDensity } from "../../lib/bots-sidebar-density-pref";
import { useComposerDraftMarks } from "../../lib/composer-draft";
import {
  compactRosterStatusLabel,
  rosterActivityLabel,
  rosterHasUndismissedRunError,
  rosterWorkStatusLabel,
} from "../../lib/roster-status";
import type { RosterDropAction, RosterDropTarget } from "./roster-drop";
import { sidebarGroupOrderKey } from "./space-sidebar";
import type { sidebarGroupsForSpaces } from "./space-sidebar";
import { useRedrawAtMidnight } from "./use-redraw-at-midnight";

export function SidebarRoster({
  sidebarGroups,
  collapsedSidebarSections,
  rosterDropKey,
  setRosterDropKey,
  rosterDropAction,
  applyRosterDrop,
  openSpaceChat,
  spaceMenuAnchor,
  setSpaceMenu,
  toggleSidebarSection,
  inGroup,
  active,
  activeGroup,
  botsSidebarDensity,
  dismissedRunErrorIds,
  displayedRunError,
  draggedBotId,
  setDraggedBotId,
  botMenu,
  setBotMenu,
  reorderSidebarGroup,
  activeSnapshot,
  botMenuContent,
  mini = false,
}: {
  sidebarGroups: ReturnType<
    typeof sidebarGroupsForSpaces<Space["bots"][number], Space["groups"][number]>
  >;
  collapsedSidebarSections: ReadonlySet<string>;
  rosterDropKey: string | null;
  setRosterDropKey: (key: string | null) => void;
  rosterDropAction: (target: RosterDropTarget, sameList: boolean) => RosterDropAction | null;
  applyRosterDrop: (target: RosterDropTarget, sameList: boolean, botIds: string[]) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  spaceMenuAnchor: RefObject<HTMLElement | null>;
  setSpaceMenu: (menu: { id: string; position: { x: number; y: number } }) => void;
  toggleSidebarSection: (key: string) => void;
  inGroup: boolean;
  active: Pick<Bot, "id"> | undefined;
  activeGroup: Pick<Group, "id"> | undefined;
  botsSidebarDensity: BotsSidebarDensity;
  dismissedRunErrorIds: ReadonlySet<string>;
  displayedRunError: string | null;
  draggedBotId: string | null;
  setDraggedBotId: (id: string | null) => void;
  botMenu: { kind: "bot" | "group"; id: string } | null;
  setBotMenu: Dispatch<SetStateAction<{ kind: "bot" | "group"; id: string } | null>>;
  /** Moves a sidebar group before or after another; omitted while a search filters the list. */
  reorderSidebarGroup?: (
    sourceKey: string,
    targetKey: string,
    position: "before" | "after",
  ) => void;
  activeSnapshot: ThreadSnapshot | null;
  botMenuContent: ReactNode;
  mini?: boolean;
}) {
  useRedrawAtMidnight();
  const { t } = useLingui();
  const draftMarks = useComposerDraftMarks();
  const peerLetters = usePeerLetters();
  const [draggedGroupKey, setDraggedGroupKey] = useState<string | null>(null);
  const [groupDrop, setGroupDrop] = useState<{
    key: string;
    position: "before" | "after";
  } | null>(null);
  // A group can move only when its saved-order key is unique in the list.
  const orderKeyCounts = new Map<string, number>();
  for (const group of sidebarGroups) {
    const key = sidebarGroupOrderKey(group);
    orderKeyCounts.set(key, (orderKeyCounts.get(key) ?? 0) + 1);
  }
  return (
    <>
      {sidebarGroups.map((group, groupIndex) => {
        const collapsed = Boolean(group.title) && collapsedSidebarSections.has(group.key);
        const groupBotIds = group.bots.flatMap((item) =>
          item.kind === "bot" ? [item.chat.id] : [],
        );
        const hasSpaceActions = group.canOpenSpaceSettings;
        // Dropping a Bot on a group's header moves it into that group.
        const headerDropTarget: RosterDropTarget | null = group.spaceId
          ? { kind: "space", spaceId: group.spaceId }
          : null;
        const headerDropKey = `header:${group.key}`;
        const orderKey = sidebarGroupOrderKey(group);
        const canReorder =
          group.key !== "pinned" &&
          Boolean(reorderSidebarGroup) &&
          sidebarGroups.length > 1 &&
          orderKeyCounts.get(orderKey) === 1;
        const dropHere = groupDrop?.key === orderKey;
        const dropPosition = dropHere ? groupDrop.position : null;
        return (
          <div
            key={group.key}
            data-sidebar-group-wrapper={group.key}
            className={`relative ${draggedGroupKey === orderKey ? "opacity-55" : ""}`}
            onDragOver={(event) => {
              if (!draggedGroupKey || !canReorder || draggedGroupKey === orderKey) return;
              event.preventDefault();
              if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
              const rect = event.currentTarget.getBoundingClientRect();
              const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
              if (groupDrop?.key !== orderKey || groupDrop.position !== position)
                setGroupDrop({ key: orderKey, position });
            }}
            onDragLeave={(event) => {
              if (!draggedGroupKey) return;
              const next = event.relatedTarget;
              if (next && event.currentTarget.contains(next as Node)) return;
              if (groupDrop?.key === orderKey) setGroupDrop(null);
            }}
            onDrop={(event) => {
              if (!draggedGroupKey || !canReorder || draggedGroupKey === orderKey) return;
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
              const source = draggedGroupKey;
              setDraggedGroupKey(null);
              setGroupDrop(null);
              setRosterDropKey(null);
              reorderSidebarGroup?.(source, orderKey, position);
            }}
          >
            {dropPosition === "before" ? (
              <span
                aria-hidden="true"
                data-sidebar-group-drop="before"
                className="pointer-events-none absolute inset-x-2 top-0 z-10 h-0.5 rounded-full bg-primary"
              />
            ) : null}
            {dropPosition === "after" ? (
              <span
                aria-hidden="true"
                data-sidebar-group-drop="after"
                className="pointer-events-none absolute inset-x-2 bottom-0 z-10 h-0.5 rounded-full bg-primary"
              />
            ) : null}
            <Collapsible
              open={mini || !collapsed}
              onOpenChange={() => {
                if (!mini) toggleSidebarSection(group.key);
              }}
              data-sidebar-group={group.key}
              className={`flex flex-col gap-0.5 ${mini && groupIndex > 0 ? "mt-2 border-t border-sidebar-border pt-2" : ""}`}
            >
            {!mini && (group.title || hasSpaceActions) ? (
              // biome-ignore lint/a11y/useSemanticElements: groups sidebar controls, not form fields; Move to remains the keyboard alternative.
              <div
                role="group"
                draggable={canReorder}
                data-sidebar-group-header={group.key}
                data-roster-drop={rosterDropKey === headerDropKey ? "true" : undefined}
                className={`${
                  group.title && hasSpaceActions
                    ? "grid pt-3 pb-0.5"
                    : `flex items-center pt-3 pb-0.5${group.title ? "" : " justify-end"}`
                } rounded-lg ${canReorder ? "cursor-grab active:cursor-grabbing" : ""} ${rosterDropKey === headerDropKey ? "bg-sidebar-accent" : ""}`}
                onDragStart={(event) => {
                  if (!canReorder) return;
                  setDraggedGroupKey(orderKey);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", `sidebar-group:${orderKey}`);
                }}
                onDragEnd={() => {
                  setDraggedGroupKey(null);
                  setGroupDrop(null);
                }}
                onDragOver={(event) => {
                  if (draggedGroupKey) return;
                  if (!headerDropTarget || !rosterDropAction(headerDropTarget, false)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (rosterDropKey !== headerDropKey) setRosterDropKey(headerDropKey);
                }}
                onDragLeave={() => {
                  if (draggedGroupKey) return;
                  if (rosterDropKey === headerDropKey) setRosterDropKey(null);
                }}
                onDrop={(event) => {
                  if (draggedGroupKey) return;
                  if (!headerDropTarget) return;
                  event.preventDefault();
                  applyRosterDrop(headerDropTarget, false, groupBotIds);
                }}
              >
                {group.title ? (
                  // ContextMenuTrigger needs a ContextMenu root; the header's own menu
                  // is the shared space dropdown opened from onContextMenu below.
                  <ContextMenu>
                    <ContextMenuTrigger
                    render={group.emptySpaceId ? <button type="button" /> : <CollapsibleTrigger />}
                    className={`flex min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-caption font-semibold tracking-wider uppercase text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${hasSpaceActions ? "col-start-1 row-start-1 w-full" : "flex-1"}`}
                    onClick={() => {
                      if (group.emptySpaceId) {
                        openSpaceChat(group.emptySpaceId, "/onboarding");
                      }
                    }}
                    onContextMenu={
                      hasSpaceActions
                        ? (event) => {
                            event.preventDefault();
                            spaceMenuAnchor.current = event.currentTarget;
                            setSpaceMenu({
                              id: group.spaceId,
                              position: { x: event.clientX, y: event.clientY },
                            });
                          }
                        : undefined
                    }
                    aria-label={
                      group.emptySpaceId
                        ? t`Open ${headerName(group)}`
                        : collapsed
                          ? t`Expand ${headerName(group)}`
                          : t`Collapse ${headerName(group)}`
                    }
                  >
                    <span
                      className={`flex min-w-0 items-center gap-1.5 truncate ${hasSpaceActions ? "pe-7" : ""}`}
                    >
                      {group.showLock ? (
                        <Lock size={11} strokeWidth={2} aria-hidden="true" />
                      ) : null}
                      <span className="truncate">{group.title}</span>
                      {group.subtitle ? (
                        <span className="ms-0.5 truncate text-muted-foreground">
                          {group.subtitle}
                        </span>
                      ) : null}
                    </span>
                    {group.emptySpaceId ? null : (
                      <ChevronDown
                        size={14}
                        strokeWidth={1.8}
                        className={
                          collapsed ? "-rotate-90 transition-transform" : "transition-transform"
                        }
                        aria-hidden="true"
                      />
                    )}
                    </ContextMenuTrigger>
                  </ContextMenu>
                ) : null}
                {hasSpaceActions ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={
                      group.title
                        ? `col-start-1 row-start-1 justify-self-end self-center ${group.emptySpaceId ? "" : "me-6"}`
                        : undefined
                    }
                    aria-label={t`Actions for ${group.spaceName}`}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      spaceMenuAnchor.current = event.currentTarget;
                      setSpaceMenu({
                        id: group.spaceId,
                        position: { x: rect.left, y: rect.bottom },
                      });
                    }}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <CollapsibleContent className="flex flex-col gap-0.5">
              {group.bots.map((item) => {
                const selected =
                  (item.kind === "bot" && !inGroup && active?.id === item.chat.id) ||
                  (item.kind === "group" && inGroup && activeGroup?.id === item.chat.id);
                const compact = botsSidebarDensity === "compact";
                // A running Bot says what it is doing (a routine, a subtask, a group) rather
                // than a bare "Working…", which left the reader guessing.
                const activityLabel =
                  item.kind === "bot" && item.chat.status === "running"
                    ? rosterActivityLabel(item.chat.activity)
                    : null;
                const workStatusLabel =
                  item.kind === "bot"
                    ? (activityLabel ?? rosterWorkStatusLabel(item.chat.status))
                    : null;
                const rowError =
                  item.kind === "bot" &&
                  (rosterHasUndismissedRunError(item.chat.runErrorId, dismissedRunErrorIds) ||
                    (active?.id === item.chat.id && Boolean(displayedRunError)));
                const compactStatusLabel =
                  (compact || mini) && item.kind === "bot"
                    ? rowError
                      ? t`Error`
                      : (activityLabel ?? compactRosterStatusLabel(item.chat.status))
                    : null;
                const workingLine = workStatusLabel;
                const rosterLine = compact
                  ? compactStatusLabel
                  : (workingLine ??
                    (item.kind === "bot"
                      ? item.chat.preview || (item.chat.status !== "idle" ? item.chat.status : "")
                      : item.chat.preview ||
                        item.chat.members.map((member) => member.name).join(", ")));
                // Dropping on a row in another group moves the Bot into that group.
                const rowSpaceTarget: RosterDropTarget | null = group.spaceId
                  ? { kind: "space", spaceId: group.spaceId }
                  : null;
                const rowDropTarget: RosterDropTarget | null =
                  Boolean(draggedBotId) && !groupBotIds.includes(draggedBotId ?? "")
                    ? rowSpaceTarget
                    : item.kind === "bot"
                      ? { kind: "bot", chat: item.chat }
                      : {
                          kind: "group",
                          chat: {
                            id: item.chat.id,
                            memberIds: item.chat.members.map((member) => member.botId),
                          },
                        };
                const rowSameList =
                  Boolean(draggedBotId) && groupBotIds.includes(draggedBotId ?? "");
                const rowDropKey = `row:${item.kind}:${item.chat.id}`;
                // Typed text and waiting files both leave something unsent in this chat.
                const draftMark =
                  draftMarks.text.has(`${item.kind}:${item.chat.id}`) ||
                  draftMarks.files.has(item.chat.id);
                // A letter this chat is sending or receiving waits for a reply until it settles.
                const peerStatus = peerActivity(peerLetters, item.kind, item.chat.id);
                const avatar =
                  item.kind === "bot" ? (
                    <BotAvatar
                      avatarSet={item.chat.avatarSet}
                      color={item.chat.color}
                      identity={item.chat.id}
                      size={mini ? 40 : compact ? 28 : 38}
                      status={item.chat.status}
                    />
                  ) : (
                    <GroupAvatar
                      members={
                        item.chat.id === activeSnapshot?.groupId
                          ? (activeSnapshot.members ?? item.chat.members)
                          : item.chat.members
                      }
                      size={mini ? 40 : compact ? 28 : 38}
                    />
                  );
                const chatTrigger = (
                  <ContextMenuTrigger
                    render={<button type="button" />}
                    draggable={item.kind === "bot"}
                    data-roster-bot-id={item.kind === "bot" ? item.chat.id : undefined}
                    data-roster-unread={item.chat.unread ? "true" : undefined}
                    data-roster-error={rowError && (compact || mini) ? "true" : undefined}
                    data-roster-mail={peerStatus ? "true" : undefined}
                    aria-current={selected ? "page" : undefined}
                    aria-label={mini ? item.chat.name : undefined}
                    aria-describedby={
                      mini
                        ? [
                            draftMark ? `roster-draft-${item.kind}-${item.chat.id}` : null,
                            item.chat.unread ? `roster-unread-${item.kind}-${item.chat.id}` : null,
                            peerStatus ? `roster-mail-${item.kind}-${item.chat.id}` : null,
                            compactStatusLabel
                              ? `roster-status-${item.kind}-${item.chat.id}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        : undefined
                    }
                    onDragStart={(event) => {
                      if (item.kind !== "bot") return;
                      setDraggedBotId(item.chat.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.chat.id);
                    }}
                    onDragOver={(event) => {
                      if (draggedGroupKey) return;
                      if (!rowDropTarget || !rosterDropAction(rowDropTarget, rowSameList)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      if (rosterDropKey !== rowDropKey) setRosterDropKey(rowDropKey);
                    }}
                    onDragLeave={() => {
                      if (draggedGroupKey) return;
                      if (rosterDropKey === rowDropKey) setRosterDropKey(null);
                    }}
                    onDrop={(event) => {
                      if (draggedGroupKey) return;
                      if (!rowDropTarget) return;
                      event.preventDefault();
                      applyRosterDrop(rowDropTarget, rowSameList, groupBotIds);
                    }}
                    onDragEnd={() => {
                      setDraggedBotId(null);
                      setRosterDropKey(null);
                    }}
                    data-roster-drop={rosterDropKey === rowDropKey ? "true" : undefined}
                    onClick={() => {
                      openSpaceChat(
                        item.chat.spaceId,
                        item.kind === "bot" ? `/app/${item.chat.id}` : `/app/g/${item.chat.id}`,
                      );
                    }}
                    // Let Base UI's trigger handle onContextMenu; an own handler would replace its open logic.
                    className={`flex items-center ${
                      mini
                        ? "mx-auto size-12 justify-center rounded-xl"
                        : compact
                          ? "w-full min-h-11 gap-2 rounded-xl px-2.5 py-1.5"
                          : "w-full gap-3 rounded-xl px-2.5 py-[10px]"
                    } text-start ${
                      item.kind === "bot" ? "cursor-grab active:cursor-grabbing" : ""
                    } ${
                      selected || rosterDropKey === rowDropKey
                        ? "bg-sidebar-accent"
                        : "group-hover/row:bg-accent"
                    }`}
                  >
                    {mini ? (
                      <span className="relative shrink-0">
                        {avatar}
                        {rowError ? (
                          <span
                            aria-hidden="true"
                            className="absolute -end-0.5 bottom-0 size-2 rounded-full bg-destructive ring-2 ring-sidebar"
                          />
                        ) : null}
                        {compactStatusLabel ? (
                          <span
                            className="sr-only"
                            id={`roster-status-${item.kind}-${item.chat.id}`}
                          >
                            {compactStatusLabel}
                          </span>
                        ) : null}
                        {item.chat.unread ? (
                          <>
                            <span
                              aria-hidden="true"
                              data-roster-unread-dot
                              className="absolute -end-0.5 top-0 size-2 rounded-full bg-unread ring-2 ring-sidebar"
                            />
                            <span
                              id={`roster-unread-${item.kind}-${item.chat.id}`}
                              className="sr-only"
                            >
                              <Trans> (unread)</Trans>
                            </span>
                          </>
                        ) : null}
                        {draftMark ? (
                          <span
                            id={`roster-draft-${item.kind}-${item.chat.id}`}
                            className="sr-only"
                          >
                            <Trans>Draft</Trans>
                          </span>
                        ) : null}
                        {peerStatus ? (
                          <>
                            <span
                              aria-hidden="true"
                              className="absolute -start-1 top-0 grid size-4 place-items-center rounded-full bg-background text-primary shadow-sm ring-1 ring-sidebar"
                            >
                              {peerStatus.direction === "in" ? (
                                <Inbox className="peer-mail-badge size-2.5" strokeWidth={2.4} />
                              ) : (
                                <Mail className="peer-mail-badge size-2.5" strokeWidth={2.4} />
                              )}
                            </span>
                            <span
                              id={`roster-mail-${item.kind}-${item.chat.id}`}
                              className="sr-only"
                            >
                              {peerStatus.text}
                            </span>
                          </>
                        ) : null}
                      </span>
                    ) : (
                      avatar
                    )}
                    {!mini ? (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                            <span
                              dir="auto"
                              data-roster-bot-name={item.kind === "bot" ? "" : undefined}
                              className={`max-w-full shrink-0 truncate text-body1 text-foreground ${
                                item.chat.unread ? "font-semibold" : "font-medium"
                              }`}
                            >
                              {item.chat.name}
                            </span>
                            {item.kind === "group" && item.chat.sharedGroupId ? (
                              <SharedGroupBadge />
                            ) : null}
                            {item.chat.unread ? (
                              <span className="sr-only">
                                <Trans> (unread)</Trans>
                              </span>
                            ) : null}
                            {draftMark ? (
                              <>
                                <Pencil
                                  size={11}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                  data-roster-draft
                                />
                                <span
                                  id={`roster-draft-${item.kind}-${item.chat.id}`}
                                  className="sr-only"
                                >
                                  <Trans>Draft</Trans>
                                </span>
                              </>
                            ) : null}
                            {peerStatus ? (
                              <>
                                {peerStatus.direction === "in" ? (
                                  <Inbox
                                    size={12}
                                    className="peer-mail-badge shrink-0 text-primary"
                                    strokeWidth={2.2}
                                    aria-hidden="true"
                                    data-roster-mail-badge
                                  />
                                ) : (
                                  <Mail
                                    size={12}
                                    className="peer-mail-badge shrink-0 text-primary"
                                    strokeWidth={2.2}
                                    aria-hidden="true"
                                    data-roster-mail-badge
                                  />
                                )}
                                <span
                                  id={`roster-mail-${item.kind}-${item.chat.id}`}
                                  className="sr-only"
                                >
                                  {peerStatus.text}
                                </span>
                              </>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {!compact ? (
                              <span
                                data-roster-time
                                className="text-label text-faint-foreground tabular-nums"
                              >
                                {formatRosterTime(item.chat.updatedAt)}
                              </span>
                            ) : null}
                            {item.chat.unread ? (
                              <span
                                aria-hidden="true"
                                data-roster-unread-dot
                                className="inline-block h-2 w-2 rounded-full bg-unread"
                              />
                            ) : null}
                          </div>
                        </div>
                        {compact ? (
                          compactStatusLabel ? (
                            <div
                              dir="auto"
                              data-roster-status={
                                rowError
                                  ? "error"
                                  : item.kind === "bot"
                                    ? item.chat.status
                                    : undefined
                              }
                              className={`mt-0.5 flex min-w-0 items-center gap-1 text-caption ${
                                rowError
                                  ? "font-medium text-destructive"
                                  : workingLine
                                    ? "font-semibold text-status-working"
                                    : "font-medium text-foreground/75"
                              }`}
                            >
                              {rowError ? <CircleAlert size={12} aria-hidden="true" /> : null}
                              <span className="truncate">{compactStatusLabel}</span>
                            </div>
                          ) : null
                        ) : (
                          <div
                            dir="auto"
                            data-roster-preview={!workingLine ? "true" : undefined}
                            className={`mt-1 min-h-[1lh] truncate text-label ${
                              workingLine
                                ? "font-semibold text-status-working"
                                : item.chat.unread
                                  ? "font-medium text-foreground/75"
                                  : "text-muted-foreground"
                            }`}
                          >
                            {rosterLine}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </ContextMenuTrigger>
                );
                return (
                  <div
                    key={`${item.kind}:${item.chat.id}`}
                    className="group/row relative"
                    data-roster-row-id={item.chat.id}
                    data-roster-row-kind={item.kind}
                    style={{
                      opacity: item.kind === "bot" && draggedBotId === item.chat.id ? 0.55 : 1,
                    }}
                  >
                    <ContextMenu
                      open={botMenu?.kind === item.kind && botMenu.id === item.chat.id}
                      // A sibling row's menu may already own the state; only clear our own.
                      onOpenChange={(open) =>
                        setBotMenu((current) =>
                          open
                            ? { kind: item.kind, id: item.chat.id }
                            : current?.kind === item.kind && current.id === item.chat.id
                              ? null
                              : current,
                        )
                      }
                    >
                      {mini ? (
                        <IconTooltip
                          side="inline-end"
                          label={
                            compactStatusLabel
                              ? `${item.chat.name}: ${compactStatusLabel}`
                              : item.chat.name
                          }
                        >
                          {chatTrigger}
                        </IconTooltip>
                      ) : (
                        chatTrigger
                      )}
                      {botMenu?.kind === item.kind && botMenu.id === item.chat.id ? (
                        <Suspense fallback={null}>{botMenuContent}</Suspense>
                      ) : null}
                    </ContextMenu>
                  </div>
                );
              })}
            </CollapsibleContent>
            </Collapsible>
          </div>
        );
      })}
    </>
  );
}

/** A space section header's name as one phrase, for accessible labels. */
function headerName(group: { title?: string | null; subtitle?: string }): string {
  return group.subtitle ? `${group.title}, ${group.subtitle}` : (group.title ?? "");
}

function formatRosterTime(isoDate?: string | null): string {
  if (!isoDate) return "";
  try {
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return "";
    const locale = i18n.locale || "en";
    const now = new Date();
    const isToday =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    if (isToday) {
      return d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
      d.getDate() === yesterday.getDate() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getFullYear() === yesterday.getFullYear();
    if (isYesterday) return t`Yesterday`;
    const diffDays = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays < 7) {
      return d.toLocaleDateString(locale, { weekday: "short" });
    }
    return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}
