/** A very soft two-note chime for a letter taking off or landing, synthesised so there is no asset to load. */

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!context) {
    try {
      context = new Ctor();
    } catch {
      return null;
    }
  }
  return context;
}

const NOTES: Record<"send" | "reply", readonly [number, number]> = {
  send: [659.25, 880],
  reply: [880, 659.25],
};

/** Plays a quiet rising chime when a letter flies out, and a falling one when it comes back. */
export function playPeerChime(kind: "send" | "reply"): void {
  const ctx = audioContext();
  if (!ctx) return;
  try {
    if (ctx.state === "suspended") void ctx.resume();
    const start = ctx.currentTime;
    const [first, second] = NOTES[kind];
    for (const [index, frequency] of [first, second].entries()) {
      const at = start + index * 0.09;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.035, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.2);
    }
  } catch {
    /* Audio is unavailable; the flight still plays. */
  }
}
