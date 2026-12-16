import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeechFeed, stableSpeechPrefix, VoicePlayback } from "./voice-playback.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streaming reply text", () => {
  it("schedules continuous audio and discards late chunks after interruption", async () => {
    const starts: number[] = [];
    const stops = vi.fn();
    class Context {
      currentTime = 1;
      state = "running";
      destination = {};
      close = vi.fn(async () => undefined);
      createBuffer(_channels: number, length: number, rate: number) {
        return { duration: length / rate, getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: (at: number) => starts.push(at),
          stop: stops,
        };
      }
    }
    vi.stubGlobal("AudioContext", Context);
    let live = true;
    const playback = new VoicePlayback(
      () => live,
      () => {},
    );
    playback.setTurn("turn-a");
    await playback.push(new Uint8Array(1024), 16000, 1, "第一句。", "turn-a");
    await playback.push(new Uint8Array(1024), 16000, 1, "第一句。", "turn-a");
    expect(starts).toEqual([1.05, 1.082]);
    live = false;
    playback.stop();
    await playback.push(new Uint8Array(1024), 16000, 2, "不应播放。", "turn-a");
    expect(starts).toHaveLength(2);
    expect(stops).toHaveBeenCalledTimes(2);
  });
  it("drops queued audio and a cancelled turn instead of playing the tail", async () => {
    const starts: string[] = [];
    class Context {
      currentTime = 0;
      state = "running";
      destination = {};
      close = vi.fn(async () => undefined);
      createBuffer(_channels: number, length: number, rate: number) {
        return { duration: length / rate, getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        let turn = "";
        return {
          buffer: null as { duration: number } | null,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: () => starts.push(turn),
          stop: vi.fn(),
          set turnId(value: string) {
            turn = value;
          },
        };
      }
    }
    vi.stubGlobal("AudioContext", Context);
    const playback = new VoicePlayback(
      () => true,
      () => {},
    );
    playback.setTurn("turn-a");
    const pending: Promise<void>[] = [];
    for (let i = 0; i < 8; i++)
      pending.push(playback.push(new Uint8Array(6400), 8000, i, "旧的一句。", "turn-a"));
    playback.stop();
    playback.setTurn("turn-b");
    pending.push(playback.push(new Uint8Array(6400), 8000, 9, "新的一句。", "turn-a"));
    await Promise.all(pending);
    expect(starts.length).toBeLessThan(8);
    await playback.push(new Uint8Array(6400), 8000, 10, "新的一句。", "turn-b");
    expect(starts.length).toBeLessThan(8);
  });
  it("holds unfinished sentences and open quotes while releasing a stable Chinese prefix", () => {
    expect(stableSpeechPrefix("已经检查完。还有一")).toBe("已经检查完。");
    expect(stableSpeechPrefix("已经看过今天的结果，后面还有")).toBe("已经看过今天的结果，");
    expect(stableSpeechPrefix("好，后面还有很多")).toBe("");
    expect(stableSpeechPrefix("他说“请稍等。")).toBe("");
    expect(stableSpeechPrefix("已经检查完。还有一", true)).toBe("已经检查完。还有一");
  });
  it("does not synthesize unfinished code blocks", () => {
    expect(stableSpeechPrefix("完成了。\n```ts\nconst name = 'test.'")).toBe("完成了。");
  });
  it("delivers appended text in order, including a close while waiting", async () => {
    const feed = createSpeechFeed();
    const iterator = feed[Symbol.asyncIterator]();
    const first = iterator.next();
    feed.append("第一句。");
    expect(await first).toEqual({ value: "第一句。", done: false });
    feed.append("第二句。");
    feed.close();
    expect(await iterator.next()).toEqual({ value: "第二句。", done: false });
    expect((await iterator.next()).done).toBe(true);
    feed.append("不能复活。");
    expect((await iterator.next()).done).toBe(true);
  });
});
