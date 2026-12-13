import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, onCleanup, onSettled } from "solid-js";

import { fileUrl, posterUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { Icon } from "../../ui/icon";
import { page } from "../shell/pages";
import { prefs, savePrefs } from "./state";

const round = "grid size-11 place-items-center rounded-full bg-scrim text-white";

/**
 * The shown take's video, with Play or Pause, sound and a progress bar to seek by. Switching
 * takes keeps the playhead, so takes play in step; sound follows the remembered mute; the clip
 * pauses while the page is hidden, and when another page shows, and plays on when the tab returns.
 */
export function Clip(props: { media: StoreMedia }) {
  let video!: HTMLVideoElement;
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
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
      void play();
    },
  );
  onCleanup(() => video.pause());
  // The pager keeps Dream mounted while another page shows.
  createEffect(page, (p) => {
    if (p !== "dream") video.pause();
  });
  onSettled(() => {
    let resume = false;
    const visibility = () => {
      if (document.hidden) {
        resume = !video.paused;
        video.pause();
      } else if (resume) void play();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  });
  const seek = (e: PointerEvent) => {
    if (e.type === "pointermove" && !e.buttons) return;
    const bar = e.currentTarget as HTMLElement;
    const { left, width } = bar.getBoundingClientRect();
    video.currentTime = Math.min(1, Math.max(0, (e.clientX - left) / width)) * length();
  };
  return (
    <>
      <video
        ref={video}
        poster={posterUrl(props.media)}
        muted={prefs.muted}
        loop
        playsinline
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={() => setTime(video.currentTime)}
        onLoadedMetadata={() => setLength(video.duration || 0)}
        class="size-full object-contain"
      />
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
          class="h-1 w-full origin-left bg-white shadow-[0_0_3px_rgb(0_0_0/0.8)]"
          style={{ transform: `scaleX(${length() ? time() / length() : 0})` }}
        />
      </button>
      <div class="absolute right-3 bottom-3 z-10 flex gap-2">
        <button
          type="button"
          aria-label={playing() ? "Pause" : "Play"}
          onClick={(e) => {
            e.stopPropagation();
            if (video.paused) void play();
            else video.pause();
          }}
          class={round}
        >
          <Icon of={playing() ? Pause : Play} class="size-5 fill-current" />
        </button>
        <button
          type="button"
          aria-label={prefs.muted ? "Unmute" : "Mute"}
          onClick={(e) => {
            e.stopPropagation();
            const muted = !prefs.muted;
            savePrefs({ muted });
            video.muted = muted;
          }}
          class={round}
        >
          <Icon of={prefs.muted ? VolumeX : Volume2} class="size-5" />
        </button>
      </div>
    </>
  );
}
