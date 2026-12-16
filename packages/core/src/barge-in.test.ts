import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BARGE_IN_MIN_SPEECH_MS,
  BARGE_IN_SPEECH_RMS,
  createInterimBargeIn,
  createSpeechOnset,
  INTERIM_BARGE_IN_MS,
  isCallBargeIn,
  isImmediateBargeIn,
  isInterimCallBargeIn,
} from "./barge-in.js";
import { spokenMemory } from "./echo.js";

const SPOKEN = "I'm here and hearing you";

describe("call barge-in", () => {
  afterEach(() => {
    spokenMemory.clear();
  });

  it.each(["hold on", "Hold on.", "等一下", "别讲了", "重新来", "小明"])(
    "lets the interruption %j cut a reply short",
    (text) => {
      expect(isCallBargeIn(text)).toBe(true);
    },
  );

  it("lets a sentence cut a reply short", () => {
    expect(isCallBargeIn("wait, what about the deploy")).toBe(true);
    expect(isInterimCallBargeIn("what about the deploy")).toBe(true);
  });

  it("keeps playing through a one-word backchannel", () => {
    expect(isCallBargeIn("yeah")).toBe(false);
    expect(isInterimCallBargeIn("yeah")).toBe(false);
    expect(isInterimCallBargeIn("嗯")).toBe(false);
    expect(isCallBargeIn("um")).toBe(false);
  });

  it("cuts immediately on a short explicit interruption", () => {
    expect(isCallBargeIn("停")).toBe(true);
    expect(isCallBargeIn("stop")).toBe(true);
    expect(isImmediateBargeIn("等一下")).toBe(true);
    expect(isImmediateBargeIn("yeah")).toBe(false);
  });

  it("ignores the reply leaking back at the playback threshold", () => {
    spokenMemory.remember(SPOKEN);
    expect(isCallBargeIn("I am here what about that")).toBe(false);
    expect(isInterimCallBargeIn("I am here and hearing")).toBe(false);
  });
  it("keeps Chinese speaker echo from interrupting itself", () => {
    spokenMemory.remember("已经检查完今天的任务，还有两项需要你确认。");
    expect(isInterimCallBargeIn("已经检查完今天的任务")).toBe(false);
    expect(isCallBargeIn("等一下")).toBe(true);
  });

  it("ignores an empty transcript", () => {
    expect(isCallBargeIn("   ")).toBe(false);
    expect(isInterimCallBargeIn("")).toBe(false);
  });
});

describe("interim barge-in countdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cuts in once a phrase stands long enough, and only once", () => {
    vi.useFakeTimers();
    const onBargeIn = vi.fn();
    const interim = createInterimBargeIn(onBargeIn);
    interim.hear("what about");
    vi.advanceTimersByTime(INTERIM_BARGE_IN_MS - 1);
    // A revision that still qualifies keeps the running countdown.
    interim.hear("what about the deploy");
    expect(onBargeIn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onBargeIn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(INTERIM_BARGE_IN_MS);
    expect(onBargeIn).toHaveBeenCalledTimes(1);
  });

  it("cuts in at once for an explicit interruption, and only once", () => {
    const onBargeIn = vi.fn();
    const interim = createInterimBargeIn(onBargeIn);
    interim.hear("停");
    interim.hear("停下");
    expect(onBargeIn).toHaveBeenCalledTimes(1);
  });

  it("resets when the phrase stops qualifying or is cleared", () => {
    vi.useFakeTimers();
    const onBargeIn = vi.fn();
    const interim = createInterimBargeIn(onBargeIn);
    interim.hear("what about");
    interim.hear("yeah");
    vi.advanceTimersByTime(INTERIM_BARGE_IN_MS);
    interim.hear("what about");
    interim.clear();
    vi.advanceTimersByTime(INTERIM_BARGE_IN_MS);
    expect(onBargeIn).not.toHaveBeenCalled();
  });
});

describe("speech onset", () => {
  it("fires once speech has lasted the minimum, and not on a short burst", () => {
    const onSpeech = vi.fn();
    const onset = createSpeechOnset(onSpeech);
    expect(onset.sample(BARGE_IN_SPEECH_RMS, 0)).toBe(false);
    expect(onset.sample(BARGE_IN_SPEECH_RMS, BARGE_IN_MIN_SPEECH_MS - 1)).toBe(false);
    expect(onSpeech).not.toHaveBeenCalled();
    expect(onset.sample(BARGE_IN_SPEECH_RMS, BARGE_IN_MIN_SPEECH_MS)).toBe(true);
    expect(onSpeech).toHaveBeenCalledTimes(1);
    expect(onset.sample(BARGE_IN_SPEECH_RMS, BARGE_IN_MIN_SPEECH_MS + 500)).toBe(false);
    expect(BARGE_IN_MIN_SPEECH_MS).toBeLessThan(200);
  });

  it("starts the count over when the level drops", () => {
    const onSpeech = vi.fn();
    const onset = createSpeechOnset(onSpeech);
    onset.sample(BARGE_IN_SPEECH_RMS, 0);
    onset.sample(BARGE_IN_SPEECH_RMS / 2, 100);
    expect(onset.sample(BARGE_IN_SPEECH_RMS, 100 + BARGE_IN_MIN_SPEECH_MS - 1)).toBe(false);
    expect(onSpeech).not.toHaveBeenCalled();
  });
});
