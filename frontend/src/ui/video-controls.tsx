import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import { duration } from "../lib/format";
import { watchSeen } from "../lib/seen";
import { withKeys } from "../lib/shortcuts";
import { Icon } from "./icon";

/** A position in a video as minutes and seconds, "0:07". */
const clock = (s: number) => duration(Math.floor(s));

/** A quiet round control over media, as a video's own controls and a card's corners use. */
export const MEDIA_CONTROL =
  "flex h-11 min-w-11 items-center justify-center rounded-full bg-scrim text-on-media focus-visible:status-focused";

/**
 * Plays a video. Autoplay may be refused; falling back to muted keeps it moving. A pause also rejects
 * a play still starting, which stays paused. A video that failed to load is loaded again, so Play retries it.
 */
export const play = (v: HTMLVideoElement) => {
  if (v.error) v.load();
  void v.play().catch((error: unknown) => {
    if (!(error instanceof DOMException) || error.name !== "NotAllowedError") return;
    v.muted = true;
    return v.play().catch(() => {});
  });
};

/**
 * Keeps a video from playing unseen (`lib/seen.ts`): it pauses as it leaves sight, however it was
 * started, and plays on when it is back. Returns what stops this.
 */
export function playWhileSeen(v: HTMLVideoElement) {
  let seen = true;
  // Paused here, so it plays on once seen again.
  let held = false;
  const hold = () => {
    if (seen || v.paused) return;
    held = true;
    v.pause();
  };
  v.addEventListener("play", hold);
  const stop = watchSeen(v, (now) => {
    seen = now;
    if (!now) return hold();
    if (held) play(v);
    held = false;
  });
  return () => {
    v.removeEventListener("play", hold);
    stop();
  };
}

/** A video or clip's playing state, time and length as it plays; it plays only while seen. */
export function usePlayback(video: () => HTMLVideoElement | undefined) {
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
  createEffect(video, (v) => {
    if (!v) return;
    // `timeupdate` comes a few times a second, so while it plays the time is read each frame.
    let frame = 0;
    const tick = () => {
      setTime(v.currentTime);
      frame = v.paused ? 0 : requestAnimationFrame(tick);
    };
    const sync = () => {
      setPlaying(!v.paused);
      setTime(v.currentTime);
      setLength(v.duration || 0);
      if (!v.paused && !frame) frame = requestAnimationFrame(tick);
    };
    const events = ["play", "pause", "seeking", "seeked", "timeupdate", "loadedmetadata"];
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
    time,
    length,
    toggle: () => {
      const v = video();
      if (v?.paused) play(v);
      else v?.pause();
    },
    seek: (to: number) => {
      const v = video();
      if (!v) return;
      v.currentTime = Math.min(Math.max(to, 0), length());
      setTime(v.currentTime);
    },
  };
}

/**
 * A video's controls over its media, in every screen: a progress bar along the foot to seek by, and
 * Mute and Play as round buttons placed by `class`. Its parent is the media's box. A press on the
 * bar jumps there and a drag scrubs: the video waits, showing the nearest frame it can find fast,
 * with the time over the thumb, and lands exactly on release.
 */
export function VideoControls(props: {
  video: HTMLVideoElement;
  muted: boolean;
  onMute: (muted: boolean) => void;
  /** The keys that play and pause it here, which Play's tooltip names. */
  keys?: string;
  /** Where the buttons sit, and when they show. */
  class?: string | (string | undefined)[];
}) {
  const { playing, time, length, toggle, seek } = usePlayback(() => props.video);
  /** Where a drag is, in seconds, while it lasts. */
  const [drag, setDrag] = createSignal<number>();
  const at = () => drag() ?? time();
  const part = () => (length() ? Math.min(at() / length(), 1) : 0);
  // The bar is measured once per press, not on every move.
  let bar = { left: 0, width: 1 };
  let resume = false;
  // The drag's place, read at once: the signal's write shows only after the handler.
  let held: number | undefined;
  // One seek at a time: a move during one waits, and only the last is made.
  let next: number | undefined;
  const seeked = () => {
    if (next === undefined) return;
    const to = next;
    next = undefined;
    rough(to);
  };
  const rough = (to: number) => {
    const v = props.video;
    if (v.seeking) return void (next = to);
    if (v.fastSeek) v.fastSeek(to);
    else v.currentTime = to;
  };
  const where = (e: PointerEvent) =>
    Math.min(Math.max((e.clientX - bar.left) / bar.width, 0), 1) * length();
  const press = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    // The bar's own, so the viewer or a deck never takes it for a swipe.
    e.stopPropagation();
    bar = el.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    resume = !props.video.paused;
    props.video.pause();
    props.video.addEventListener("seeked", seeked);
    held = where(e);
    setDrag(held);
    rough(held);
  };
  const move = (e: PointerEvent) => {
    if (held === undefined) return;
    held = where(e);
    setDrag(held);
    rough(held);
  };
  const release = () => {
    const to = held;
    if (to === undefined) return;
    held = undefined;
    props.video.removeEventListener("seeked", seeked);
    next = undefined;
    seek(to);
    setDrag(undefined);
    if (resume) play(props.video);
  };
  return (
    <>
      <div
        role="slider"
        tabindex="0"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={length()}
        aria-valuenow={at()}
        aria-valuetext={`${clock(at())} of ${clock(length())}`}
        data-no-swipe
        data-scrubbing={drag() === undefined ? undefined : ""}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          seek(time() + (e.key === "ArrowLeft" ? -1 : 1));
        }}
        class="group/seek pointer-events-auto absolute inset-x-0 bottom-0 flex h-6 cursor-pointer touch-none items-end select-none focus-visible:status-focused pointer-coarse:h-11"
      >
        <span class="relative h-1 w-full bg-on-media/30 shadow-[0_0_3px_var(--color-shade)]">
          <span
            class="absolute inset-0 origin-left bg-on-media will-change-transform"
            style={{ transform: `scaleX(${part()})` }}
          />
          <span
            class="absolute top-1/2 -mt-1.5 -ml-1.5 size-3 rounded-full bg-on-media shadow-[0_0_3px_var(--color-shade)] transition-transform duration-(--duration-fast) group-data-scrubbing/seek:scale-150 motion-reduce:transition-none"
            style={{ left: `clamp(0.375rem, ${part() * 100}%, calc(100% - 0.375rem))` }}
          />
          <Show when={drag() !== undefined}>
            <span
              class="absolute bottom-5 -translate-x-1/2 rounded-full bg-scrim px-2 py-0.5 text-xs font-medium whitespace-nowrap text-on-media tabular-nums"
              style={{ left: `clamp(2.5rem, ${part() * 100}%, calc(100% - 2.5rem))` }}
            >
              {clock(at())} / {clock(length())}
            </span>
          </Show>
        </span>
      </div>
      <div
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        class={["absolute z-(--layer-raised) flex gap-2", props.class]}
      >
        <button
          type="button"
          aria-label={props.muted ? "Unmute" : "Mute"}
          title={props.muted ? "Unmute" : "Mute"}
          class={MEDIA_CONTROL}
          onClick={() => {
            const muted = !props.muted;
            props.video.muted = muted;
            props.onMute(muted);
          }}
        >
          <Icon of={props.muted ? VolumeX : Volume2} class="size-5" />
        </button>
        <button
          type="button"
          aria-label={playing() ? "Pause" : "Play"}
          title={withKeys(playing() ? "Pause" : "Play", props.keys)}
          class={MEDIA_CONTROL}
          onClick={toggle}
        >
          <Icon of={playing() ? Pause : Play} class="size-5" />
        </button>
      </div>
    </>
  );
}
