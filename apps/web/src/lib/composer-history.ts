import type { ComposerMentionBinding } from "@livingbot/core";

/** What one undo step puts back: the words, the mention chips bound in them, and the caret. */
export type ComposerSnapshot = {
  text: string;
  bindings: readonly ComposerMentionBinding[];
  caret: number;
};

/**
 * How a change arrived, which decides whether it extends the previous undo step.
 * Typing and deleting merge while the user keeps going; a paste or a picked mention is one
 * step on its own, because the user thinks of it as one action even if it lands at once.
 */
export type ComposerEditKind = "insert" | "delete" | "replace";

/** A composer long enough to need more than this has stopped being an editor. */
const MAX_STEPS = 200;
/** A pause this long ends a step: undoing after a think stops where the thinking started. */
const MERGE_WINDOW_MS = 800;

/**
 * Undo history for the composer.
 *
 * The draft lives in React state, so every keystroke replaces the textarea's `value` and the
 * browser's own undo stack is unusable — the text it remembers is never the text on screen.
 * This keeps the steps itself, merging a run of the same kind of change into one step so a
 * backspace held over five characters comes back with a single undo.
 */
export class ComposerHistory {
  private past: ComposerSnapshot[] = [];
  private future: ComposerSnapshot[] = [];
  private kind: ComposerEditKind | null = null;
  private at = 0;

  /** A different draft entirely: what was typed in the previous one may not come back here. */
  reset(): void {
    this.past = [];
    this.future = [];
    this.kind = null;
    this.at = 0;
  }

  /**
   * Records the state as it stood before a change. A run of the same kind within the merge
   * window extends the step already open, so the whole run returns at once.
   */
  record(before: ComposerSnapshot, kind: ComposerEditKind, now = Date.now()): void {
    this.future = [];
    const merging = kind !== "replace" && kind === this.kind && now - this.at <= MERGE_WINDOW_MS;
    this.kind = kind;
    this.at = now;
    if (merging) return;
    // A step that would restore exactly what the last one already restores is not a step.
    const standing = this.past[this.past.length - 1];
    if (standing && standing.text === before.text) return;
    this.past.push(before);
    if (this.past.length > MAX_STEPS) this.past.splice(0, this.past.length - MAX_STEPS);
  }

  /** Ends the open step, so whatever comes next starts its own. */
  break(now = Date.now()): void {
    this.kind = null;
    this.at = now;
  }

  /** The state to return to, or `null` when there is nothing left to undo. */
  undo(current: ComposerSnapshot): ComposerSnapshot | null {
    const previous = this.past.pop();
    if (!previous) return null;
    this.future.push(current);
    this.break();
    return previous;
  }

  /** The state to return to, or `null` when nothing was undone. */
  redo(current: ComposerSnapshot): ComposerSnapshot | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(current);
    this.break();
    return next;
  }
}

/**
 * Where a straight replacement happened. A textarea edit either inserts at one point or removes
 * a run at one point, so the shared prefix plus the longer side locates it without a diff.
 */
export function editPrefixLength(before: string, after: string): number {
  const shared = Math.min(before.length, after.length);
  let index = 0;
  while (index < shared && before[index] === after[index]) index += 1;
  return index;
}

/**
 * The caret a change started at, in the coordinates of the text before it. Undoing a deletion
 * then leaves the caret after the restored words rather than before them.
 */
export function caretBefore(before: string, after: string): number {
  const prefix = editPrefixLength(before, after);
  return prefix + Math.max(0, before.length - after.length);
}

/** Which kind of change turned `before` into `after`, for merging runs of the same kind. */
export function editKind(before: string, after: string): ComposerEditKind {
  if (after.length === before.length) return "replace";
  return after.length > before.length ? "insert" : "delete";
}
