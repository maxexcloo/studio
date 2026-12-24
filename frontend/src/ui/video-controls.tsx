import { Pause, Play, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";

import { duration } from "../lib/format";
import { watchSeen } from "../lib/seen";
import { withKeys } from "../lib/shortcuts";
import { doubleTapper, TAP_SLOP } from "../lib/taps";
import { Icon } from "./icon";

/** A position in a video as minutes and seconds, "0:07". */
const clock = (s: number) => duration(Math.floor(s));

/** A quiet round control over media, as a card's corners use. */
export const MEDIA_CONTROL =
  "flex h-11 min-w-11 items-center justify-center rounded-full bg-scrim text-on-media focus-visible:status-focused";

/** One of a video's own controls, inside the pill they share. */
const CONTROL =
  "flex size-11 items-center justify-center rounded-full hover:bg-on-media/15 focus-visible:status-focused";

/** How far Back and Forward skip, in seconds. */
export const SKIP = 5;

/** Skips a video back or forward, stopping at its start or its end. */
export const skip = (v: HTMLVideoElement, by: number) => {
  v.currentTime = Math.min(Math.max(v.currentTime + by, 0), v.duration || 0);
};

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
  /** How far it has loaded past where it plays, in seconds. */
  const [loaded, setLoaded] = createSignal(0, { ownedWrite: true });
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
    time,
    length,
    loaded,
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
 * A video's controls over its media, in every screen: one progress bar along the foot to seek by
 * (thin at rest; what has played in the brand colour over what has loaded), as far from the foot as
 * from the sides, and Back, Play, Forward and Mute in one pill above its right end. Its parent is the
 * media's box. A press on the
 * bar jumps there and a drag scrubs: the video waits, showing the nearest frame it can find fast,
 * with the time over the thumb, and lands exactly on release. Back and Forward skip five seconds from
 * either side of Play, as a phone's double tap on the picture's left or right third does.
 */
export function VideoControls(props: {
  video: HTMLVideoElement;
  muted: boolean;
  onMute: (muted: boolean) => void;
  /** The keys that play and pause it here, which Play's tooltip names. */
  keys?: string;
  /** The keys that skip it here, which Back's and Forward's tooltips name. */
  skipKeys?: { back: string; forward: string };
  /** Off where a double tap on the picture means something else. */
  skipTaps?: boolean;
  /** When the buttons show. */
  class?: string | (string | undefined)[];
  /** What lifts the bar and the buttons, as over a phone's home indicator. */
  lift?: string;
}) {
  const { playing, time, length, loaded, toggle, seek } = usePlayback(() => props.video);
  /** Where a drag is, in seconds, while it lasts. */
  const [drag, setDrag] = createSignal<number>();
  const at = () => drag() ?? time();
  const part = () => (length() ? Math.min(at() / length(), 1) : 0);
  // The bar is measured once per press, not on every move.
  let bar = { left: 0, width: 1 };
  let resume = false;
  // The drag's place, read at once: the signal's write shows only after the handler.
  let held: number | undefined;
  // The place to show next: one seek at a time, and only the last place asked for. The first waits
  // for the pause, as WebKit can lose a seek that overlaps one and then never end it. A seek that
  // isn't the drag's (a loop starting again) isn't waited for, since a pause can lose that too.
  let next: number | undefined;
  let pausing = false;
  let seeking = false;
  const step = () => {
    const v = props.video;
    if (pausing || seeking) return;
    if (!v.paused) {
      pausing = true;
      return v.pause();
    }
    if (next === undefined) return;
    const to = next;
    next = undefined;
    seeking = true;
    if (v.fastSeek) v.fastSeek(to);
    else v.currentTime = to;
  };
  const paused = () => {
    pausing = false;
    step();
  };
  const seeked = () => {
    // Another seek's end can arrive during the drag's own.
    if (props.video.seeking) return;
    seeking = false;
    step();
  };
  const rough = (to: number) => {
    next = to;
    step();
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
    props.video.addEventListener("pause", paused);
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
    props.video.removeEventListener("pause", paused);
    props.video.removeEventListener("seeked", seeked);
    pausing = seeking = false;
    next = undefined;
    seek(to);
    setDrag(undefined);
    if (resume) play(props.video);
  };
  /** The side a double tap just skipped to, shown for a moment. */
  const [skipped, setSkipped] = createSignal(0);
  const isDouble = doubleTapper();
  let down = { x: 0, y: 0, at: 0 };
  let fade = 0;
  const pressed = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY, at: performance.now() };
  };
  // Heard on the window: a viewer or a deck takes the picture's own pointer events.
  const lifted = (e: PointerEvent) => {
    if (props.skipTaps === false || e.pointerType !== "touch") return;
    if (
      Math.abs(e.clientX - down.x) >= TAP_SLOP ||
      Math.abs(e.clientY - down.y) >= TAP_SLOP ||
      performance.now() - down.at >= 400
    )
      return;
    const v = props.video;
    const on = document.elementFromPoint(e.clientX, e.clientY);
    if (
      !on ||
      (on !== v && !v.parentElement?.contains(on)) ||
      on.closest("button, a, [role=slider]")
    )
      return;
    const box = v.getBoundingClientRect();
    const third = box.width / 3;
    const side = e.clientX < box.left + third ? -1 : e.clientX > box.right - third ? 1 : 0;
    if (!isDouble(side) || !side) return;
    skip(v, side * SKIP);
    setSkipped(side);
    clearTimeout(fade);
    fade = window.setTimeout(() => setSkipped(0), 600);
  };
  window.addEventListener("pointerdown", pressed, true);
  window.addEventListener("pointerup", lifted, true);
  onCleanup(() => {
    window.removeEventListener("pointerdown", pressed, true);
    window.removeEventListener("pointerup", lifted, true);
    clearTimeout(fade);
  });
  const skipButton = (by: number) => (
    <button
      type="button"
      aria-label={by < 0 ? `Back ${SKIP} Seconds` : `Forward ${SKIP} Seconds`}
      title={withKeys(
        by < 0 ? `Back ${SKIP} Seconds` : `Forward ${SKIP} Seconds`,
        by < 0 ? props.skipKeys?.back : props.skipKeys?.forward,
      )}
      class={[CONTROL, "relative"]}
      onClick={() => skip(props.video, by)}
    >
      <Icon of={by < 0 ? RotateCcw : RotateCw} class="size-6" />
      <span class="absolute inset-0 grid place-items-center text-[0.5rem] font-bold">{SKIP}</span>
    </button>
  );
  return (
    <>
      <Show when={skipped()}>
        <span
          class={[
            "pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-scrim px-3 py-1.5 text-sm font-medium text-on-media tabular-nums",
            skipped() < 0 ? "left-[12%]" : "right-[12%]",
          ]}
        >
          {skipped() < 0 ? "−" : "+"}
          {SKIP} s
        </span>
      </Show>
      {/* A soft shade under the bar, so it reads on a light frame too. */}
      <span class="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-shade/40 to-transparent" />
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
        class={[
          "group/seek pointer-events-auto absolute inset-x-[min(--spacing(3),8%)] bottom-0 h-6 cursor-pointer touch-none rounded-sm select-none focus-visible:status-focused pointer-coarse:h-11",
          props.lift,
        ]}
      >
        {/* Thin at rest; it doubles under the pointer or a drag. */}
        <span class="absolute inset-x-0 bottom-[10.5px] h-[3px] overflow-hidden rounded-full bg-on-media/25 transition-transform duration-(--duration-fast) group-hover/seek:scale-y-200 group-focus-visible/seek:scale-y-200 group-data-scrubbing/seek:scale-y-200 motion-reduce:transition-none">
          <span
            class="absolute inset-0 origin-left bg-on-media/35"
            style={{ transform: `scaleX(${length() ? Math.min(loaded() / length(), 1) : 0})` }}
          />
          <span
            class="absolute inset-0 origin-left bg-star will-change-transform"
            style={{ transform: `scaleX(${part()})` }}
          />
        </span>
        <span
          class="absolute bottom-1.5 -ml-1.5 size-3 scale-0 rounded-full bg-on-media shadow-[0_0_3px_var(--color-shade)] transition-transform duration-(--duration-fast) group-hover/seek:scale-100 group-focus-visible/seek:scale-100 group-data-scrubbing/seek:scale-125 motion-reduce:transition-none"
          style={{ left: `${part() * 100}%` }}
        />
        <Show when={drag() !== undefined}>
          <span
            class="absolute bottom-7 -translate-x-1/2 rounded-full bg-scrim px-2 py-0.5 text-xs font-medium whitespace-nowrap text-on-media tabular-nums"
            style={{ left: `clamp(2.5rem, ${part() * 100}%, calc(100% - 2.5rem))` }}
          >
            {clock(at())} / {clock(length())}
          </span>
        </Show>
      </div>
      <div
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        class={[
          "absolute right-3 bottom-7 z-(--layer-raised) flex rounded-full bg-scrim text-on-media",
          // The time over the thumb takes their place during a drag.
          { invisible: drag() !== undefined },
          props.class,
          props.lift,
        ]}
      >
        {skipButton(-SKIP)}
        <button
          type="button"
          aria-label={playing() ? "Pause" : "Play"}
          title={withKeys(playing() ? "Pause" : "Play", props.keys)}
          class={CONTROL}
          onClick={toggle}
        >
          <Icon of={playing() ? Pause : Play} class="size-5" />
        </button>
        {skipButton(SKIP)}
        <button
          type="button"
          aria-label={props.muted ? "Unmute" : "Mute"}
          title={props.muted ? "Unmute" : "Mute"}
          class={CONTROL}
          onClick={() => {
            const muted = !props.muted;
            props.video.muted = muted;
            props.onMute(muted);
          }}
        >
          <Icon of={props.muted ? VolumeX : Volume2} class="size-5" />
        </button>
      </div>
    </>
  );
}
