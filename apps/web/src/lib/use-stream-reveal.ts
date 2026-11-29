import { revealIntervalMs, StreamPacingPolicy } from "@livingbot/chat-ui/stream-pacing";
import { useEffect, useRef, useState } from "react";

/**
 * Reply text revealed at a steady cadence instead of in whatever lumps the
 * stream delivers.
 *
 * A reply arrives in chunks of unpredictable size. Showing each chunk as it
 * lands makes the transcript jump: a pause, then a paragraph. This holds the
 * text back behind a cursor that advances at a bounded rate from
 * `StreamPacingPolicy`, so the same words appear as continuous typing, and a
 * backlog is caught up at a higher rate rather than growing into lag.
 *
 * Characters, not markdown blocks: the cursor always sits inside the text, so
 * nothing is ever hidden between what is shown and what has arrived.
 */

/**
 * Fired when paced text grows without a thread update, so the transcript can
 * keep following the tail. A thread refresh would otherwise be the only thing
 * that makes the newest line stay in view.
 */
export const STREAM_REVEAL_EVENT = "livingbot:stream-reveal";

// Progress messages are replaced by their completed message at the end of a run.
// Keep the cursor by run/block identity so that replacement continues instead of
// restarting or exposing the completed tail in one render.
const revealedByStream = new Map<string, number>();

export function useRevealedText(text: string, streaming: boolean, streamKey: string): string {
  const knownStream = revealedByStream.has(streamKey);
  const [revealed, setRevealed] = useState(() => revealedByStream.get(streamKey) ?? 0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);
  /** Fractional cursor, so a slow frame does not lose ground. */
  const cursorRef = useRef(0);
  const policyRef = useRef(new StreamPacingPolicy());
  /** When the oldest unrevealed character arrived; drives the policy's age gate. */
  const arrivedAtRef = useRef(0);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(preference.matches);
    sync();
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!streaming && !revealedByStream.has(streamKey)) return;
    if (reducedMotion) {
      cursorRef.current = textRef.current.length;
      revealedByStream.set(streamKey, textRef.current.length);
      setRevealed(textRef.current.length);
      return;
    }

    // A completed reply drains the final tail at catch-up speed rather than
    // snapping to the full answer. Initial content is paced too, including a
    // local-mode snapshot that already contains several accumulated chunks.
    cursorRef.current = Math.min(revealedByStream.get(streamKey) ?? 0, textRef.current.length);
    arrivedAtRef.current = performance.now();
    policyRef.current.reset();
    setRevealed(cursorRef.current);

    let frame = 0;
    let lastEmit = performance.now();
    const step = (now: number) => {
      const length = textRef.current.length;
      if (!streaming && cursorRef.current >= length) return;
      frame = requestAnimationFrame(step);
      const elapsed = now - lastEmit;
      // Each commit re-parses the revealed markdown from the top, so a long reply gets fewer
      // of them; the parsed size is the cursor, not the backlog behind it.
      if (elapsed < revealIntervalMs(cursorRef.current)) return;
      lastEmit = now;

      const queued = length - cursorRef.current;
      if (queued <= 0) {
        policyRef.current.decide({ queued: 0, oldestAgeMs: 0 }, now);
        arrivedAtRef.current = now;
        return;
      }

      const decision = policyRef.current.decide(
        { queued, oldestAgeMs: Math.max(0, now - arrivedAtRef.current) },
        now,
      );
      const next = Math.min(length, cursorRef.current + (decision.rate * elapsed) / 1000);
      if (Math.floor(next) !== Math.floor(cursorRef.current)) {
        const committed = Math.floor(next);
        revealedByStream.set(streamKey, committed);
        setRevealed(committed);
      }
      cursorRef.current = next;
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [reducedMotion, streaming, streamKey]);

  // Run after React commits the newly revealed markdown so scrollHeight reflects it.
  useEffect(() => {
    if (revealed > 0 && revealedByStream.has(streamKey)) {
      window.dispatchEvent(new Event(STREAM_REVEAL_EVENT));
    }
  }, [revealed, streamKey]);

  if (reducedMotion || (!streaming && !knownStream)) return text;
  return text.slice(0, revealed);
}
