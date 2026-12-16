import { useLocation } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import { fileUrl, posterUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { VideoControls } from "../../ui/video-controls";
import { page } from "../shell/pages";
import { prefs, savePrefs } from "./state";

/**
 * The shown take's video, with the shared video controls and a progress bar along its foot to seek
 * by. Switching takes keeps the playhead, so takes play in step; sound follows the remembered mute;
 * the clip also pauses when another page or a viewer shows. Cards behind the top one keep theirs
 * loaded and paused, so the next one plays the moment it comes up.
 */
export function Clip(props: { media: StoreMedia; active: boolean; fill?: boolean }) {
  const location = useLocation();
  let video!: HTMLVideoElement;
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
      if (props.active) void play();
    },
  );
  onCleanup(() => video.pause());
  // The pager keeps Dream mounted while another page shows, and beneath a viewer opened from it.
  createEffect(
    () => props.active && page() === "dream" && !/^\/(images|videos)\//.test(location.pathname),
    (on) => {
      if (on) void play();
      else video.pause();
    },
  );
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
        preload="auto"
        muted={prefs.muted}
        loop
        playsinline
        onTimeUpdate={() => setTime(video.currentTime)}
        onLoadedMetadata={() => setLength(video.duration || 0)}
        class={["size-full", props.fill ? "object-cover" : "object-contain"]}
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
          class="h-1 w-full origin-left bg-white shadow-[0_0_3px_rgb(0_0_0/0.8)] will-change-transform"
          style={{ transform: `scaleX(${length() ? time() / length() : 0})` }}
        />
      </button>
      <VideoControls
        video={video}
        muted={prefs.muted}
        onMute={(muted) => savePrefs({ muted })}
        play={() => void play()}
        class="absolute inset-x-3 bottom-3 z-(--layer-raised)"
      />
    </>
  );
}
