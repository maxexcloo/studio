import { createRoot, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("../../lib/playback/play", () => ({
  play: vi.fn<() => void>(),
  playWhileSeen: () => () => {},
  stop: vi.fn<() => void>(),
}));

afterEach(() => vi.unstubAllGlobals());

class FakeVideo extends EventTarget {
  buffered = { length: 0, start: () => 0, end: () => 0 };
  currentTime = 0;
  duration = 10;
  paused = true;
}

/** A playing video's playback, with `at` as the frame that shows it at a time. */
async function playback() {
  let next: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => ((next = run), 1));
  vi.stubGlobal("cancelAnimationFrame", () => (next = undefined));
  const { usePlayback } = await import("./playback.ts");
  const { createEffect } = await import("solid-js");
  const video = new FakeVideo(),
    frames = vi.fn<() => void>(),
    heard: number[] = [];
  const { dispose, state } = createRoot((dispose) => {
    const state = usePlayback(() => video as unknown as HTMLVideoElement, frames);
    createEffect(state.time, (t) => void heard.push(t));
    return { dispose, state };
  });
  flush();
  const at = (time: number) => {
    video.currentTime = time;
    const run = next;
    next = undefined;
    run?.(0);
    flush();
  };
  const tell = (type: string) => {
    video.dispatchEvent(new Event(type));
    flush();
  };
  return { at, dispose, frames, heard, state, tell, video };
}

test("A playing video moves its bar every frame and tells its time once a second", async () => {
  const { at, dispose, frames, heard, state, tell, video } = await playback();
  video.paused = false;
  tell("play");
  frames.mockClear();
  heard.length = 0;
  for (let i = 1; i <= 120; i++) at(i / 60);
  tell("timeupdate");
  expect(frames).toHaveBeenCalledTimes(121);
  expect(heard).toEqual([1, 2]);
  // Read by a key or a press, the time is exact all the same.
  video.currentTime = 2.4;
  expect(state.time()).toBe(2.4);
  dispose();
});

test("A seek is told at once, even within the second it was at", async () => {
  const { dispose, heard, tell, video } = await playback();
  heard.length = 0;
  video.currentTime = 0.5;
  tell("seeking");
  expect(heard).toEqual([0.5]);
  dispose();
});
