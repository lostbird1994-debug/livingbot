export function transcriptIsNearEnd(
  element: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">,
): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 80;
}

export function transcriptCanSnapAfterFrame(
  element: Pick<HTMLElement, "scrollTop"> | null,
  queuedElement: Pick<HTMLElement, "scrollTop">,
  queuedScrollTop: number,
): boolean {
  return element === queuedElement && queuedElement.scrollTop === queuedScrollTop;
}

export function transcriptMovedDown(previousScrollTop: number | null, scrollTop: number): boolean {
  return previousScrollTop !== null && scrollTop >= previousScrollTop;
}

/** Where a reader left a chat: the offset they were at, and whether the tail followed. */
export type TranscriptSpot = {
  scrollTop: number;
  following: boolean;
  anchor?: { messageId: string; offset: number };
};

/** A chat still at its tail is remembered as following, so it reopens on the newest message. */
export function transcriptSpotAt(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  following: boolean,
  anchor?: { messageId: string; offset: number },
): TranscriptSpot {
  return {
    scrollTop: element.scrollTop,
    following: following || transcriptIsNearEnd(element),
    ...(anchor ? { anchor } : {}),
  };
}

/**
 * The offset to return a reopened chat to, or null while it still holds less content than
 * the reader had seen: the restore then waits for the next render instead of landing short.
 */
export function transcriptRestoreTop(
  scrollTop: number,
  element: Pick<HTMLElement, "scrollHeight" | "clientHeight">,
): number | null {
  return element.scrollHeight - element.clientHeight >= scrollTop ? scrollTop : null;
}

/** Adjust scrollTop so a remembered message remains at the same viewport-relative offset. */
export function transcriptAnchorRestoreTop(
  scrollTop: number,
  viewportTop: number,
  messageTop: number,
  savedOffset: number,
): number {
  return scrollTop + messageTop - viewportTop - savedOffset;
}
