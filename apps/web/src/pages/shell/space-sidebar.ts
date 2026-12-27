import { groupBotsForSidebar } from "@livingbot/core";

type SidebarChat = {
  id: string;
  name: string;
  preview?: string | null;
  pinned: boolean;
  sectionId: string | null;
  /** When a Bot last replied; Bots in a group are ordered by this, newest first. */
  lastReplyAt?: string | null;
  /** Present when this chat is a group shared across machines. */
  sharedGroupId?: string;
};

type SidebarSpace<TBot extends SidebarChat, TGroup extends SidebarChat> = {
  id: string;
  name: string;
  canRename?: boolean;
  canDelete?: boolean;
  bots: readonly TBot[];
  groups: readonly TGroup[];
  botSections: readonly { id: string; name: string }[];
};

function spaceHeaderMenu(space: { canRename?: boolean; canDelete?: boolean }, hostsMenu: boolean) {
  return {
    canRenameSpace: hostsMenu && space.canRename === true,
    canDeleteSpace: hostsMenu && space.canDelete === true,
    // Every member can open a space's settings, so the menu does not depend on rename or delete.
    canOpenSpaceSettings: hostsMenu,
  };
}

export async function commitSpaceRename(input: {
  rename: () => Promise<void>;
  apply: () => void;
  refresh: () => Promise<void>;
}): Promise<void> {
  await input.rename();
  input.apply();
  await input.refresh().catch(() => undefined);
}

/** The persisted identity of a top-level sidebar group: one per space, plus the group-chats list. */
export function sidebarGroupOrderKey(group: { key: string; spaceId?: string }): string {
  return group.spaceId ? `space:${group.spaceId}` : group.key;
}

/** Applies the saved manual group order; groups missing from it keep their default order at the end. */
export function orderSidebarGroups<T extends { key: string; spaceId?: string }>(
  groups: readonly T[],
  order: readonly string[],
): T[] {
  if (order.length === 0) return [...groups];
  const rank = new Map(order.map((key, index) => [key, index]));
  return groups
    .map((group, index) => ({
      group,
      index,
      rank: rank.get(sidebarGroupOrderKey(group)) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.group);
}

/** Newest reply first; Chats that never replied keep their existing order at the end. */
function replyStamp(chat: { lastReplyAt?: string | null }): number {
  const parsed = chat.lastReplyAt ? Date.parse(chat.lastReplyAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sidebarGroupsForSpaces<TBot extends SidebarChat, TGroup extends SidebarChat>(
  spaces: readonly SidebarSpace<TBot, TGroup>[],
  query: string,
  labels?: { pinned: string; unassigned: string },
  groupOrder?: readonly string[],
) {
  const needle = query.toLowerCase();
  const showSpaceNames = spaces.length > 1;
  const matches = (chat: SidebarChat) =>
    `${chat.name} ${chat.preview ?? ""}`.toLowerCase().includes(needle);
  // Pinned Chats float to a single top section above every space, whichever space they belong to.
  const pinnedChats = [
    ...spaces.flatMap((space) =>
      space.bots
        .filter((bot) => bot.pinned && matches(bot))
        .map((chat) => ({ kind: "bot" as const, chat })),
    ),
    ...spaces.flatMap((space) =>
      space.groups
        .filter((group) => group.pinned && matches(group))
        .map((chat) => ({ kind: "group" as const, chat })),
    ),
  ].sort((left, right) => replyStamp(right.chat) - replyStamp(left.chat));
  const visibleGroupChats = spaces.flatMap((space) =>
    space.groups
      .filter((group) => !group.pinned && matches(group))
      .map((chat) => ({ kind: "group" as const, chat })),
  );
  const sections = spaces.flatMap((space) => {
    const visibleBots = space.bots.filter((bot) => !bot.pinned && matches(bot));
    const grouped = groupBotsForSidebar(
      visibleBots.map((chat) => ({
        kind: "bot" as const,
        chat,
        id: chat.id,
        pinned: chat.pinned,
        sectionId: chat.sectionId,
        lastReplyAt: chat.lastReplyAt,
      })),
      space.botSections,
      { labels },
    );
    // A space is one group in the sidebar: pinned Bots stay first, but there are
    // no pinned/unassigned subheaders doubling the group name. Saved sections
    // still split a legacy space that has them.
    const arranged =
      space.botSections.length === 0 && grouped.length > 0
        ? [
            {
              key: "bots",
              title: null as string | null,
              bots: grouped.flatMap((group) => group.bots),
            },
          ]
        : grouped;
    // Keep destinations visible after their last bot is dragged out. Search
    // still hides empty lists, and spaces without sections keep their old layout.
    if (!needle && space.botSections.length > 0 && grouped.length > 0) {
      for (const section of space.botSections) {
        const key = `section:${section.id}`;
        if (!grouped.some((group) => group.key === key)) {
          grouped.push({ key, title: section.name, bots: [] });
        }
      }
      if (!grouped.some((group) => group.key === "unassigned")) {
        grouped.push({ key: "unassigned", title: labels?.unassigned ?? "Unassigned", bots: [] });
      }
      const order = [
        "pinned",
        ...space.botSections.map((section) => `section:${section.id}`),
        "unassigned",
      ];
      grouped.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    }
    const spaceSections = arranged.map((group, index) => ({
      ...group,
      sectionId: group.key.startsWith("section:") ? group.key.slice("section:".length) : null,
      key: showSpaceNames ? `space:${space.id}:${group.key}` : group.key,
      // A header holding the space menu is never blank, even for the only space.
      title: showSpaceNames ? space.name : index === 0 && !group.title ? space.name : group.title,
      subtitle: showSpaceNames && group.title ? group.title : undefined,
      showLock: showSpaceNames,
      emptySpaceId: undefined as string | undefined,
      spaceId: space.id,
      spaceName: space.name,
      ...spaceHeaderMenu(space, index === 0),
    }));
    if (spaceSections.length > 0) return spaceSections;
    // Keep empty spaces selectable; chat clicks are the only switch control.
    if (needle && (space.bots.length > 0 || space.groups.length > 0)) return [];
    // Saved sections stay listed under the placeholder so they can still be
    // renamed or deleted after their last chat leaves.
    const emptySections = needle
      ? []
      : space.botSections.map((section) => ({
          key: showSpaceNames ? `space:${space.id}:section:${section.id}` : `section:${section.id}`,
          title: showSpaceNames ? space.name : section.name,
          subtitle: showSpaceNames ? section.name : undefined,
          bots: [] as (typeof spaceSections)[number]["bots"],
          sectionId: section.id as string | null,
          showLock: showSpaceNames,
          emptySpaceId: undefined as string | undefined,
          spaceId: space.id,
          spaceName: space.name,
          ...spaceHeaderMenu(space, false),
        }));
    // A lone space is the selected one, so its settings stay in the account menu too.
    const lone = !showSpaceNames && !space.canRename && !space.canDelete;
    if (lone && (needle || emptySections.length > 0)) {
      return emptySections;
    }
    return [
      {
        key: showSpaceNames ? `space:${space.id}:empty` : `space:${space.id}:actions`,
        title: space.name,
        subtitle: undefined,
        bots: [],
        sectionId: null,
        showLock: showSpaceNames,
        emptySpaceId:
          showSpaceNames && space.bots.length === 0 && space.groups.length === 0
            ? space.id
            : undefined,
        spaceId: space.id,
        spaceName: space.name,
        ...spaceHeaderMenu(space, true),
      },
      ...emptySections,
    ];
  });
  // Group chats stay outside every group, in their own sidebar section.
  const groupChats =
    visibleGroupChats.length > 0
      ? [
          {
            key: "group-chats",
            title: "群聊",
            subtitle: undefined,
            bots: visibleGroupChats,
            sectionId: null,
            showLock: false,
            emptySpaceId: undefined as string | undefined,
            spaceId: "",
            spaceName: "群聊",
            canRenameSpace: false,
            canDeleteSpace: false,
            canOpenSpaceSettings: false,
          },
        ]
      : [];
  // No space can move above the Pinned section, so it stays first regardless of saved order.
  const pinned =
    pinnedChats.length > 0
      ? [
          {
            key: "pinned",
            title: labels?.pinned ?? "Pinned",
            subtitle: undefined,
            bots: pinnedChats,
            sectionId: null as string | null,
            showLock: false,
            emptySpaceId: undefined as string | undefined,
            spaceId: "",
            spaceName: labels?.pinned ?? "Pinned",
            canRenameSpace: false,
            canDeleteSpace: false,
            canOpenSpaceSettings: false,
          },
        ]
      : [];
  return [
    ...pinned,
    ...orderSidebarGroups([...sections, ...groupChats], groupOrder ?? []),
  ];
}

/** Count the unread flags the roster renders. Pass unfiltered groups for the app badge. */
export function countUnreadChats(
  sections: readonly { bots: readonly { chat: { unread?: boolean } }[] }[],
): number {
  return sections.reduce(
    (count, section) => count + section.bots.filter((item) => item.chat.unread).length,
    0,
  );
}
