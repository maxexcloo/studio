import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal } from "solid-js";

import { watchSeen } from "../lib/seen";
import { withKeys } from "../lib/shortcuts";
import { Icon } from "./icon";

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
    const sync = () => {
      setPlaying(!v.paused);
      setTime(v.currentTime);
      setLength(v.duration || 0);
    };
    const events = ["play", "pause", "timeupdate", "loadedmetadata"];
    events.forEach((e) => v.addEventListener(e, sync));
    sync();
    const unwatch = playWhileSeen(v);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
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
 * A video's controls over its media, in every screen: a thin progress bar along the foot to seek by,
 * and Mute and Play as round buttons placed by `class`. Its parent is the media's box.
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
  // The bar is measured once per press, not on every move.
  let bar = { left: 0, width: 1 };
  const scrub = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    if (e.type === "pointerdown") {
      bar = el.getBoundingClientRect();
      el.setPointerCapture(e.pointerId);
    } else if (!e.buttons) return;
    seek(((e.clientX - bar.left) / bar.width) * length());
  };
  return (
    <>
      <div
        role="slider"
        tabindex="0"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={length()}
        aria-valuenow={time()}
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        onPointerDown={scrub}
        onPointerMove={scrub}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          seek(time() + (e.key === "ArrowLeft" ? -1 : 1));
        }}
        class="pointer-events-auto absolute inset-x-0 bottom-0 flex h-6 cursor-pointer touch-none items-end focus-visible:status-focused"
      >
        <span
          class="h-1 w-full origin-left bg-on-media shadow-[0_0_3px_var(--color-shade)] will-change-transform"
          style={{ transform: `scaleX(${length() ? time() / length() : 0})` }}
        />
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
