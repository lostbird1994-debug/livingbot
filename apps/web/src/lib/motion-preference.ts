import { useSyncExternalStore } from "react";
import { persistLocalUiPreference } from "./local-ui-preferences";

/**
 * Motion preferences for interface animations. Today they drive the Bot-to-Bot letter
 * flight (arc, speed, trail) and the sidebar envelope badge; future animations read the
 * same switch so "动效" stays one place to turn things down.
 */
export type MotionSpeed = "slow" | "normal" | "fast";
export type MotionArc = "low" | "normal" | "high";

export const MOTION_ENABLED_KEY = "livingbot.motionEffects";
export const MOTION_SPEED_KEY = "livingbot.motionSpeed";
export const MOTION_ARC_KEY = "livingbot.motionArc";
export const MOTION_TRAIL_KEY = "livingbot.motionTrail";
export const MOTION_SOUND_KEY = "livingbot.motionSound";

/** Base flight durations at the standard speed: slow enough to watch the arc. */
export const PEER_FLIGHT_BASE_MS: Record<"send" | "reply", number> = {
  send: 4000,
  reply: 4800,
};

/** Multiplier on the base duration, so "slow" means a longer flight. */
const SPEED_DURATION_FACTOR: Record<MotionSpeed, number> = {
  slow: 1.5,
  normal: 1,
  fast: 0.6,
};

/** How high the arc lifts above the straight line between the two ends. */
const ARC_LIFT: Record<MotionArc, { factor: number; min: number }> = {
  low: { factor: 0.14, min: 70 },
  normal: { factor: 0.28, min: 110 },
  high: { factor: 0.46, min: 180 },
};

const listeners = new Set<() => void>();
let enabledChoice: boolean | null = null;
let speedChoice: MotionSpeed | null = null;
let arcChoice: MotionArc | null = null;
let trailChoice: boolean | null = null;
let soundChoice: boolean | null = null;
let revision = 0;

function read(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function normalizeSpeed(raw: string | null | undefined): MotionSpeed {
  const value = raw?.trim().toLowerCase();
  return value === "slow" || value === "fast" ? value : "normal";
}

function normalizeArc(raw: string | null | undefined): MotionArc {
  const value = raw?.trim().toLowerCase();
  return value === "low" || value === "high" ? value : "normal";
}

function normalizeToggle(raw: string | null | undefined, fallback: boolean): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === "on") return true;
  if (value === "off") return false;
  return fallback;
}

export function getMotionEnabled(): boolean {
  return enabledChoice ?? normalizeToggle(read(MOTION_ENABLED_KEY), true);
}

export function getMotionSpeed(): MotionSpeed {
  return speedChoice ?? normalizeSpeed(read(MOTION_SPEED_KEY));
}

export function getMotionArc(): MotionArc {
  return arcChoice ?? normalizeArc(read(MOTION_ARC_KEY));
}

export function getMotionTrailVisible(): boolean {
  return trailChoice ?? normalizeToggle(read(MOTION_TRAIL_KEY), true);
}

export function getMotionSoundEnabled(): boolean {
  return soundChoice ?? normalizeToggle(read(MOTION_SOUND_KEY), true);
}

/** True when the user's switch is on and the OS is not asking for reduced motion. */
export function motionAllowed(): boolean {
  if (!getMotionEnabled()) return false;
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== true;
}

export function getMotionFlightMs(kind: "send" | "reply"): number {
  return Math.round(PEER_FLIGHT_BASE_MS[kind] * SPEED_DURATION_FACTOR[getMotionSpeed()]);
}

export function getMotionArcLift(dx: number): number {
  const spec = ARC_LIFT[getMotionArc()];
  return Math.max(spec.min, Math.abs(dx) * spec.factor);
}

export function motionPreferenceRevision(): number {
  return revision;
}

function applyMotionAttributes(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.motion = getMotionEnabled() ? "on" : "off";
}

function cache(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* The session choice still applies. */
  }
}

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

export function setMotionEnabled(enabled: boolean): boolean {
  if (enabledChoice === enabled) return enabledChoice;
  enabledChoice = enabled;
  persistLocalUiPreference(MOTION_ENABLED_KEY, enabled ? "on" : "off");
  cache(MOTION_ENABLED_KEY, enabled ? "on" : "off");
  applyMotionAttributes();
  notify();
  return enabledChoice;
}

export function setMotionSpeed(speed: MotionSpeed): MotionSpeed {
  const next = normalizeSpeed(speed);
  if (speedChoice === next) return speedChoice;
  speedChoice = next;
  persistLocalUiPreference(MOTION_SPEED_KEY, next);
  cache(MOTION_SPEED_KEY, next);
  notify();
  return speedChoice;
}

export function setMotionArc(arc: MotionArc): MotionArc {
  const next = normalizeArc(arc);
  if (arcChoice === next) return arcChoice;
  arcChoice = next;
  persistLocalUiPreference(MOTION_ARC_KEY, next);
  cache(MOTION_ARC_KEY, next);
  notify();
  return arcChoice;
}

export function setMotionTrailVisible(visible: boolean): boolean {
  if (trailChoice === visible) return trailChoice;
  trailChoice = visible;
  persistLocalUiPreference(MOTION_TRAIL_KEY, visible ? "on" : "off");
  cache(MOTION_TRAIL_KEY, visible ? "on" : "off");
  notify();
  return trailChoice;
}

export function setMotionSoundEnabled(enabled: boolean): boolean {
  if (soundChoice === enabled) return soundChoice;
  soundChoice = enabled;
  persistLocalUiPreference(MOTION_SOUND_KEY, enabled ? "on" : "off");
  cache(MOTION_SOUND_KEY, enabled ? "on" : "off");
  notify();
  return soundChoice;
}

export function subscribeMotionPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMotionPreference() {
  const current = useSyncExternalStore(
    subscribeMotionPreferences,
    motionPreferenceRevision,
    () => 0,
  );
  void current;
  return {
    enabled: getMotionEnabled(),
    speed: getMotionSpeed(),
    arc: getMotionArc(),
    trail: getMotionTrailVisible(),
    sound: getMotionSoundEnabled(),
  };
}
