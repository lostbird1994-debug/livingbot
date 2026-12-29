/**
 * One envelope in the air at a time. Every peer-letter flight waits for the previous one
 * to land, so two letters sent at the same moment cross the window one after the other
 * instead of overlapping.
 */
type FlightJob = (cancelled: () => boolean) => Promise<void>;

let tail: Promise<void> = Promise.resolve();

/** Queue a flight; calling the returned function cancels it if it has not started yet. */
export function schedulePeerFlight(job: FlightJob): () => void {
  let cancelled = false;
  const run = async () => {
    if (cancelled) return;
    await job(() => cancelled);
  };
  const next = tail.then(run, run);
  // A failed flight must not stall the letters behind it.
  tail = next.catch(() => undefined);
  return () => {
    cancelled = true;
  };
}

/** Test helper: forget queued flights so the next test starts with an empty runway. */
export function resetPeerFlightQueueForTests(): void {
  tail = Promise.resolve();
}
