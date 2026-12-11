import { describe, expect, it } from "vitest";
import {
  TRANSCRIPT_MOUNT,
  TRANSCRIPT_MOUNT_STEP,
  mountToReach,
  transcriptStart,
} from "./transcript-window.js";

describe("mounted window", () => {
  it("mounts everything in a chat shorter than the window", () => {
    expect(transcriptStart(0, TRANSCRIPT_MOUNT)).toBe(0);
    expect(transcriptStart(12, TRANSCRIPT_MOUNT)).toBe(0);
    expect(transcriptStart(TRANSCRIPT_MOUNT, TRANSCRIPT_MOUNT)).toBe(0);
  });

  it("mounts only the newest messages in a long chat", () => {
    expect(transcriptStart(500, TRANSCRIPT_MOUNT)).toBe(500 - TRANSCRIPT_MOUNT);
  });

  it("keeps the window the same size as new messages arrive", () => {
    // A reply lands: the window slides forward and keeps its length.
    expect(501 - transcriptStart(501, TRANSCRIPT_MOUNT)).toBe(TRANSCRIPT_MOUNT);
  });

  it("grows by one step when the reader reaches the top", () => {
    const grown = TRANSCRIPT_MOUNT + TRANSCRIPT_MOUNT_STEP;
    expect(500 - transcriptStart(500, grown)).toBe(grown);
  });

  it("reaches a message the reader asked for, with room above it", () => {
    const mount = mountToReach(500, 400);
    expect(transcriptStart(500, mount)).toBeLessThanOrEqual(400);
    expect(transcriptStart(500, mount)).toBe(400 - TRANSCRIPT_MOUNT_STEP);
  });

  it("never mounts more than the chat holds", () => {
    expect(mountToReach(30, 5)).toBe(30);
    expect(mountToReach(500, 0)).toBe(500);
    // The newest message needs only itself below it, plus the room above: 1 + 40.
    expect(mountToReach(500, 499)).toBe(41);
  });
});
