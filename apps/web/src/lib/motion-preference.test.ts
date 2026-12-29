// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getMotionArc,
  getMotionArcLift,
  getMotionEnabled,
  getMotionFlightMs,
  getMotionSoundEnabled,
  getMotionSpeed,
  getMotionTrailVisible,
  motionAllowed,
  PEER_FLIGHT_BASE_MS,
  setMotionArc,
  setMotionEnabled,
  setMotionSoundEnabled,
  setMotionSpeed,
  setMotionTrailVisible,
  subscribeMotionPreferences,
} from "./motion-preference";

describe("motion-preference", () => {
  beforeEach(() => {
    localStorage.clear();
    setMotionEnabled(true);
    setMotionSpeed("normal");
    setMotionArc("normal");
    setMotionTrailVisible(true);
    setMotionSoundEnabled(true);
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-motion");
    localStorage.clear();
  });

  it("defaults to motion on at the standard speed with a visible trail", () => {
    expect(getMotionEnabled()).toBe(true);
    expect(getMotionSpeed()).toBe("normal");
    expect(getMotionArc()).toBe("normal");
    expect(getMotionTrailVisible()).toBe(true);
    expect(getMotionFlightMs("send")).toBe(PEER_FLIGHT_BASE_MS.send);
    expect(getMotionFlightMs("reply")).toBe(PEER_FLIGHT_BASE_MS.reply);
  });

  it("scales the flight duration with the speed preset", () => {
    setMotionSpeed("slow");
    expect(getMotionFlightMs("send")).toBe(6000);
    expect(getMotionFlightMs("reply")).toBe(7200);
    setMotionSpeed("fast");
    expect(getMotionFlightMs("send")).toBe(2400);
    expect(getMotionFlightMs("reply")).toBe(2880);
  });

  it("turning motion off persists the choice and reflects it on the document", () => {
    const changes: number[] = [];
    const unsubscribe = subscribeMotionPreferences(() => changes.push(1));
    setMotionEnabled(false);
    expect(getMotionEnabled()).toBe(false);
    expect(motionAllowed()).toBe(false);
    expect(localStorage.getItem("livingbot.motionEffects")).toBe("off");
    expect(document.documentElement.dataset.motion).toBe("off");
    expect(changes).toHaveLength(1);
    unsubscribe();
  });

  it("lets the chime be muted independently of the flight", () => {
    expect(getMotionSoundEnabled()).toBe(true);
    setMotionSoundEnabled(false);
    expect(getMotionSoundEnabled()).toBe(false);
    expect(localStorage.getItem("livingbot.motionSound")).toBe("off");
  });

  it("lets the arc be raised or flattened", () => {
    const normal = getMotionArcLift(800);
    setMotionArc("high");
    expect(getMotionArcLift(800)).toBeGreaterThan(normal);
    setMotionArc("low");
    expect(getMotionArcLift(800)).toBeLessThan(normal);
    expect(getMotionArc()).toBe("low");
  });
});
