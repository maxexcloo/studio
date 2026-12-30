import { expect, test, vi } from "vitest";

vi.mock("./seen", () => ({ watchSeen: () => () => {} }));
const { play, playOn, stop } = await import("./play");

/** A video whose start waits to be answered. */
function video() {
  let refuse: (error: unknown) => void = () => {};
  const v = {
    paused: true,
    muted: false,
    error: null,
    play: vi.fn(() => {
      v.paused = false;
      return new Promise<void>((_, reject) => (refuse = reject));
    }),
    pause: () => (v.paused = true),
  };
  return { v: v as unknown as HTMLVideoElement, plays: v.play, refuse: (e: unknown) => refuse(e) };
}

test("a video paused as it starts stays paused once it can play", () => {
  const { v, plays } = video();
  play(v);
  stop(v);
  playOn(v);
  expect([v.paused, plays.mock.calls.length]).toEqual([true, 1]);
  // Play takes the pause back, so a start lost after it is made again.
  play(v);
  v.pause();
  playOn(v);
  expect([v.paused, plays.mock.calls.length]).toEqual([false, 3]);
});

test("a start refused after a pause isn't made again muted", async () => {
  const { v, plays, refuse } = video();
  play(v);
  stop(v);
  refuse(new DOMException("", "NotAllowedError"));
  await Promise.resolve();
  await Promise.resolve();
  expect([v.muted, plays.mock.calls.length]).toEqual([false, 1]);
});
