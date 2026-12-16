import { spokenMemory } from "./echo.js";

/** Lower echo match while audio plays: most of what the mic hears is the speaker. */
const PLAYBACK_ECHO_RATIO = 0.4;

/**
 * How long a normal interim phrase must stand before it cuts playback.
 * Explicit interruptions skip this wait. The final transcript arrives later.
 */
export const INTERIM_BARGE_IN_MS = 120;

/**
 * Local speech has to last about this long before it counts as talking over the bot.
 * Short enough that silence follows within a fifth of a second, long enough to ignore a click.
 */
export const BARGE_IN_MIN_SPEECH_MS = 140;

/** Louder than a quiet room, and above leftover speaker bleed after echo cancellation. */
export const BARGE_IN_SPEECH_RMS = 0.02;

/** A whole utterance that means "stop talking", not a backchannel like "yeah" or "嗯". */
const IMMEDIATE_BARGE_IN = /^(?:停|停下|别说了|别讲了|打住|等一下|stop|wait)$/iu;

/** Chinese counts by character; other languages count by spoken word. */
export function isCallBargeIn(text: string): boolean {
  if (spokenMemory.isEcho(text, PLAYBACK_ECHO_RATIO)) return false;
  if (isImmediateBargeIn(text)) return true;
  const cleaned = cleanWords(text);
  const han = cleaned.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = cleaned.replace(/\p{Script=Han}/gu, " ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return han + words >= 2;
}

/** An interim is revised word by word, so one stray backchannel never cuts playback. */
export function isInterimCallBargeIn(text: string): boolean {
  return isCallBargeIn(text);
}

/** "停" or "stop" cuts at once. "嗯" and "yeah" do not. Echo of the reply never does. */
export function isImmediateBargeIn(text: string): boolean {
  if (spokenMemory.isEcho(text, PLAYBACK_ECHO_RATIO)) return false;
  return IMMEDIATE_BARGE_IN.test(cleanWords(text));
}

function cleanWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Counts down an interim phrase heard over a reply.
 * An explicit interruption calls `onBargeIn` immediately. Anything else that
 * still qualifies after INTERIM_BARGE_IN_MS does too. A revision that no longer
 * qualifies resets the wait.
 */
export function createInterimBargeIn(onBargeIn: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fired = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    hear(text: string): void {
      if (fired) return;
      if (!isInterimCallBargeIn(text)) {
        clear();
        return;
      }
      if (isImmediateBargeIn(text)) {
        clear();
        fired = true;
        onBargeIn();
        return;
      }
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        onBargeIn();
      }, INTERIM_BARGE_IN_MS);
    },
    clear() {
      fired = false;
      clear();
    },
  };
}

/**
 * Energy heard on an echo-cancelled microphone. Fires once after continuous
 * speech of BARGE_IN_MIN_SPEECH_MS. A dip under the threshold starts the count over.
 */
export function createSpeechOnset(onSpeech: () => void, minSpeechMs = BARGE_IN_MIN_SPEECH_MS) {
  let startedAt: number | null = null;
  let fired = false;
  return {
    sample(rms: number, now: number): boolean {
      if (fired) return false;
      if (!(rms >= BARGE_IN_SPEECH_RMS)) {
        startedAt = null;
        return false;
      }
      if (startedAt === null) startedAt = now;
      if (now - startedAt < minSpeechMs) return false;
      fired = true;
      onSpeech();
      return true;
    },
    reset() {
      startedAt = null;
      fired = false;
    },
  };
}
