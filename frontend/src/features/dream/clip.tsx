import { useLocation } from "@solidjs/router";
import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";

import { fileUrl, posterUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { Icon } from "../../ui/icon";
import { page } from "../shell/pages";
import { prefs, savePrefs } from "./state";

/** A quiet round control over a card's media, as its corners and a video's own controls use. */
export const MEDIA_CONTROL =
  "flex h-11 min-w-11 items-center justify-center rounded-full bg-scrim text-white focus-visible:status-focused";

/**
 * Controls over media that show after a tap, as `on` says, and on desktop while the media is
 * hovered or holds focus.
 */
export const revealed = (on: boolean) =>
  on
    ? "transition-opacity duration-(--duration-base)"
    : "pointer-events-none opacity-0 transition-opacity duration-(--duration-base) group-has-focus-visible/media:pointer-events-auto group-has-focus-visible/media:opacity-100 group-hover/media:pointer-events-auto group-hover/media:opacity-100";

/**
 * The shown take's video, with Mute and Play at the media's top right, clear of the card's own
 * corners, and a progress bar along its foot to seek by. Switching takes keeps the playhead, so takes play in step; sound follows the remembered mute;
 * the clip also pauses when another page or a viewer shows. Cards behind the top one keep theirs
 * loaded and paused, so the next one plays the moment it comes up.
 */
export function Clip(props: {
  media: StoreMedia;
  active: boolean;
  controls: boolean;
  fill?: boolean;
}) {
  const location = useLocation();
  let video!: HTMLVideoElement;
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [framed, setFramed] = createSignal(false, { ownedWrite: true });
  const [shown, setShown] = createSignal(!document.hidden, { ownedWrite: true });
  const visibility = () => setShown(!document.hidden);
  document.addEventListener("visibilitychange", visibility);
  onCleanup(() => document.removeEventListener("visibilitychange", visibility));
  // Autoplay may be refused; falling back to muted keeps the clip moving.
  const play = () =>
    video.play().catch(() => {
      video.muted = true;
      return video.play().catch(() => {});
    });
  createEffect(
    () => fileUrl(props.media),
    (src) => {
      const at = video.currentTime;
      video.src = src;
      video.currentTime = at;
      if (props.active) void play();
    },
  );
  onCleanup(() => video.pause());
  // Dream stays mounted while another page shows, and beneath a viewer opened from it.
  createEffect(
    () =>
      props.active &&
      shown() &&
      page() === "dream" &&
      !/^\/(images|videos)\//.test(location.pathname),
    (on) => {
      if (on) void play();
      else video.pause();
    },
  );
  // The bar is measured once per press, not on every move.
  let bar = { left: 0, width: 1 };
  const seek = (e: PointerEvent) => {
    if (e.type === "pointerdown") bar = (e.currentTarget as HTMLElement).getBoundingClientRect();
    else if (!e.buttons) return;
    video.currentTime = Math.min(1, Math.max(0, (e.clientX - bar.left) / bar.width)) * length();
  };
  return (
    <>
      <video
        ref={video}
        preload="auto"
        muted={prefs.muted}
        loop
        playsinline
        onTimeUpdate={() => setTime(video.currentTime)}
        onPlay={() => setPlaying(true)}
        onPlaying={() => setFramed(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={() => setLength(video.duration || 0)}
        class={["size-full", props.fill ? "object-cover" : "object-contain"]}
      />
      {/* The still covers the video until its first frame plays: WebKit can paint a blank frame after a poster. */}
      <Show when={!framed()}>
        <img
          src={posterUrl(props.media)}
          alt=""
          draggable="false"
          class={[
            "pointer-events-none absolute inset-0 size-full",
            props.fill ? "object-cover" : "object-contain",
          ]}
        />
      </Show>
      <button
        type="button"
        aria-label="Seek"
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        onPointerDown={seek}
        onPointerMove={seek}
        class="absolute inset-x-0 bottom-0 flex h-6 touch-none items-end"
      >
        <span
          class="h-1 w-full origin-left bg-white shadow-[0_0_3px_rgb(0_0_0/0.8)] will-change-transform"
          style={{ transform: `scaleX(${length() ? time() / length() : 0})` }}
        />
      </button>
      <div
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        class={["absolute top-3 right-3 z-(--layer-raised) flex gap-2", revealed(props.controls)]}
      >
        <button
          type="button"
          aria-label={prefs.muted ? "Unmute" : "Mute"}
          class={MEDIA_CONTROL}
          onClick={() => {
            video.muted = !prefs.muted;
            savePrefs({ muted: video.muted });
          }}
        >
          <Icon of={prefs.muted ? VolumeX : Volume2} class="size-5" />
        </button>
        <button
          type="button"
          aria-label={playing() ? "Pause" : "Play"}
          class={MEDIA_CONTROL}
          onClick={() => (video.paused ? void play() : video.pause())}
        >
          <Icon of={playing() ? Pause : Play} class="size-5" />
        </button>
      </div>
    </>
  );
}
