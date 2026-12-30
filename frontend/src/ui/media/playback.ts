import { createEffect, createSignal, untrack } from "solid-js";

import { play, playWhileSeen, stop } from "../../lib/playback/play";

/**
 * A video or clip's playing state, time and length as it plays; it plays only while seen. While it
 * plays, what follows `time` hears once per whole second, though it reads the exact time;
 * `onFrame` runs each frame, and at each seek, for what moves with it.
 */
export function usePlayback(video: () => HTMLVideoElement | undefined, onFrame?: () => void) {
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal(0);
  const [length, setLength] = createSignal(0);
  /** How far it has loaded past where it plays, in seconds. */
  const [loaded, setLoaded] = createSignal(0);
  createEffect(video, (v) => {
    if (!v) return;
    // `timeupdate` comes a few times a second, so while it plays the time is read each frame.
    let frame = 0,
      told = -1;
    const tell = () => {
      told = Math.floor(v.currentTime);
      setTime(v.currentTime);
    };
    const passed = () => {
      if (Math.floor(v.currentTime) !== told) tell();
      onFrame?.();
    };
    const tick = () => {
      passed();
      frame = v.paused ? 0 : requestAnimationFrame(tick);
    };
    const sync = (e?: Event) => {
      setPlaying(!v.paused);
      if (e?.type === "timeupdate" || e?.type === "progress") passed();
      else {
        tell();
        onFrame?.();
      }
      setLength(v.duration || 0);
      const b = v.buffered;
      let end = 0;
      for (let i = 0; i < b.length; i++)
        if (b.start(i) <= v.currentTime && v.currentTime <= b.end(i)) end = b.end(i);
      setLoaded(end);
      if (!v.paused && !frame) frame = requestAnimationFrame(tick);
    };
    const events = [
      "play",
      "pause",
      "seeking",
      "seeked",
      "timeupdate",
      "loadedmetadata",
      "progress",
    ];
    events.forEach((e) => v.addEventListener(e, sync));
    sync();
    const unwatch = playWhileSeen(v);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      cancelAnimationFrame(frame);
      unwatch();
    };
  });
  return {
    playing,
    time: () => {
      const told = time();
      return untrack(video)?.currentTime ?? told;
    },
    length,
    loaded,
    toggle: () => {
      const v = video();
      if (!v) return;
      // By what its button says, as a start under way or lost leaves the video itself saying otherwise.
      if (!playing()) return play(v);
      stop(v);
      setPlaying(false);
    },
    seek: (to: number) => {
      const v = video();
      if (!v) return;
      v.currentTime = Math.min(Math.max(to, 0), length());
      setTime(v.currentTime);
    },
  };
}
