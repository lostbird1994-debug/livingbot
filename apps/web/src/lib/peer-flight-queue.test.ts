import { describe, expect, it } from "vitest";
import { resetPeerFlightQueueForTests, schedulePeerFlight } from "./peer-flight-queue";

describe("peer-flight-queue", () => {
  it("runs one flight at a time and starts the next after the previous lands", async () => {
    resetPeerFlightQueueForTests();
    const events: string[] = [];
    let release!: () => void;
    schedulePeerFlight(async () => {
      events.push("first:start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      events.push("first:end");
    });
    schedulePeerFlight(async () => {
      events.push("second:start");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["first:start"]);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
    resetPeerFlightQueueForTests();
  });

  it("skips a cancelled queued flight without holding up the ones behind it", async () => {
    resetPeerFlightQueueForTests();
    const events: string[] = [];
    let release!: () => void;
    schedulePeerFlight(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      events.push("first:end");
    });
    const cancel = schedulePeerFlight(async () => {
      events.push("cancelled:start");
    });
    schedulePeerFlight(async () => {
      events.push("next:start");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    cancel();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["first:end", "next:start"]);
    resetPeerFlightQueueForTests();
  });
});
