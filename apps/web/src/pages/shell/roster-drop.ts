import { GROUP_MEMBER_MAX } from "@livingbot/contracts";

type DraggedBot = { id: string; sectionId: string | null; pinned: boolean };

export type RosterDropTarget =
  | { kind: "bot"; chat: { id: string; sectionId: string | null; pinned: boolean } }
  | { kind: "group"; chat: { id: string; memberIds: readonly string[] } }
  | { kind: "section"; sectionId: string | null }
  | { kind: "space"; spaceId: string };

export type RosterDropAction =
  | { action: "move"; sectionId: string | null }
  | { action: "move-space"; spaceId: string }
  | { action: "join"; groupId: string; botIds: string[] };

/**
 * Decide what dropping a dragged bot on a sidebar target does. Bots are ordered by their
 * last reply time, so dropping on a sibling row never reorders them; dropping on another
 * group's row or header moves the bot into that group, and dropping on a group chat adds
 * the bot as a member. Pinned bots live in the Pinned list, so moving them is refused.
 * Returns null when the drop should be refused.
 */
export function resolveRosterDrop(input: {
  dragged: DraggedBot;
  target: RosterDropTarget;
  /** True when the target and dragged rows belong to the same visible list. */
  sameList: boolean;
}): RosterDropAction | null {
  const { dragged, target } = input;
  switch (target.kind) {
    case "bot": {
      if (target.chat.id === dragged.id) return null;
      if (dragged.pinned || target.chat.pinned) return null;
      // Same group: ordering is automatic, so there is nothing to change.
      if (input.sameList || target.chat.sectionId === dragged.sectionId) return null;
      return { action: "move", sectionId: target.chat.sectionId };
    }
    case "section": {
      if (dragged.pinned || target.sectionId === dragged.sectionId) return null;
      return { action: "move", sectionId: target.sectionId };
    }
    case "space": {
      return { action: "move-space", spaceId: target.spaceId };
    }
    case "group": {
      const members = target.chat.memberIds;
      if (members.includes(dragged.id) || members.length >= GROUP_MEMBER_MAX) return null;
      return { action: "join", groupId: target.chat.id, botIds: [...members, dragged.id] };
    }
  }
}
