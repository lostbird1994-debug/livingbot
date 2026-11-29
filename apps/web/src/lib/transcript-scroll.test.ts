import { describe, expect, it } from "vitest";
import {
  transcriptAnchorRestoreTop,
  transcriptCanSnapAfterFrame,
  transcriptIsNearEnd,
  transcriptMovedDown,
  transcriptRestoreTop,
  transcriptSpotAt,
} from "./transcript-scroll.js";

describe("transcriptIsNearEnd", () => {
  it("follows only while the viewport is within 80px of the latest message", () => {
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 421, clientHeight: 500 })).toBe(
      true,
    );
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 420, clientHeight: 500 })).toBe(
      false,
    );
  });
});

describe("transcriptCanSnapAfterFrame", () => {
  it("does not snap after the reader moves while the frame is queued", () => {
    const transcript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(true);
    transcript.scrollTop = 920;
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(false);
  });

  it("does not snap a replacement transcript", () => {
    const queuedTranscript = { scrollTop: 950 };
    const replacementTranscript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(replacementTranscript, queuedTranscript, 950)).toBe(false);
  });
});

describe("transcriptMovedDown", () => {
  it("does not treat an uninitialized baseline as downward movement", () => {
    expect(transcriptMovedDown(null, 920)).toBe(false);
    expect(transcriptMovedDown(950, 920)).toBe(false);
    expect(transcriptMovedDown(920, 950)).toBe(true);
  });
});

describe("transcriptSpotAt", () => {
  it("remembers the offset and whether the tail followed", () => {
    expect(
      transcriptSpotAt({ scrollTop: 1_200, scrollHeight: 3_000, clientHeight: 500 }, false),
    ).toEqual({ scrollTop: 1_200, following: false });
  });

  it("remembers a chat left at its tail as following", () => {
    expect(
      transcriptSpotAt({ scrollTop: 2_430, scrollHeight: 3_000, clientHeight: 500 }, false),
    ).toEqual({ scrollTop: 2_430, following: true });
  });
});

describe("transcriptRestoreTop", () => {
  it("restores the offset once the chat holds enough content", () => {
    expect(transcriptRestoreTop(1_200, { scrollHeight: 3_000, clientHeight: 500 })).toBe(1_200);
  });

  it("waits while the reopened chat is shorter than the reader had seen", () => {
    expect(transcriptRestoreTop(2_600, { scrollHeight: 1_000, clientHeight: 500 })).toBeNull();
  });
});

describe("transcriptAnchorRestoreTop", () => {
  it("keeps the same message at the same viewport offset after layout changes", () => {
    // The row moved down 240px as earlier content grew; scrolling by the same delta
    // restores its position within the viewport despite a different total transcript height.
    expect(transcriptAnchorRestoreTop(1_200, 100, 700, 360)).toBe(1_440);
  });
});
