/**
 * A chat mounts the newest messages instead of the whole history, so opening one costs the same
 * whether it holds twenty messages or two thousand. The tail is always mounted, which is what a
 * reader lands on and what a running reply updates.
 */
export const TRANSCRIPT_MOUNT = 40;

/** How many more appear when the reader reaches the top of what is mounted. */
export const TRANSCRIPT_MOUNT_STEP = 40;

/** The first message index that is on the page: the newest `mount`, never before the first. */
export function transcriptStart(count: number, mount: number): number {
  return Math.max(0, count - mount);
}

/** How many to mount so `index` is on the page with a little of the conversation before it. */
export function mountToReach(count: number, index: number): number {
  if (index <= 0) return count;
  return Math.min(count, Math.max(TRANSCRIPT_MOUNT, count - index + TRANSCRIPT_MOUNT_STEP));
}
