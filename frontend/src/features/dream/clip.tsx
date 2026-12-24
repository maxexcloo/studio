import { useLocation } from "@solidjs/router";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { play } from "../../lib/play";
import { saveSound, sound } from "../../lib/sound";
import { LoadingSign, useLoading } from "../../ui/loading-sign";
import { VideoControls } from "../../ui/video-controls";
import { clipUrl } from "./clip-ahead";

/** Controls over media, which show as `on` says or while the media holds focus. */
export const revealed = (on: boolean) =>
  on
    ? "transition-opacity duration-(--duration-base)"
    : "pointer-events-none opacity-0 transition-opacity duration-(--duration-base) group-has-focus-visible/media:pointer-events-auto group-has-focus-visible/media:opacity-100";

/**
 * The shown take's video, with Mute and Play at the media's bottom right, as the viewer has them,
 * and a progress bar along its foot to seek by. Switching takes keeps the playhead, so takes play in step; sound follows the remembered mute;
 * the clip also pauses when another page or a viewer shows. Cards behind the top one keep theirs
 * loaded and paused, so the next one plays the moment it comes up.
 */
export function Clip(props: {
  media: StoreMedia;
  active: boolean;
  controls: boolean;
  fill?: boolean;
  /** Full Screen: the buttons clear the home indicator. */
  alone?: boolean;
}) {
  const location = useLocation();
  let video!: HTMLVideoElement;
  const [mounted, setMounted] = createSignal<HTMLVideoElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const [framed, setFramed] = createSignal(false, { ownedWrite: true });
  const [shown, setShown] = createSignal(!document.hidden, { ownedWrite: true });
  const visibility = () => setShown(!document.hidden);
  document.addEventListener("visibilitychange", visibility);
  onCleanup(() => document.removeEventListener("visibilitychange", visibility));
  // The deck stays mounted beneath a viewer, Settings and Administration.
  const on = createMemo(
    () =>
      props.active &&
      shown() &&
      !/^\/((images|videos|audio)\/.|library|settings)/.test(location.pathname),
  );
  const load = useLoading();
  createEffect(
    () => clipUrl(props.media),
    (src, was) => {
      const at = video.currentTime;
      video.src = src;
      video.currentTime = at;
      if (was && untrack(on)) play(video);
    },
  );
  // Emptied, not only paused: WebKit keeps a removed video's decoder until it is collected.
  onCleanup(() => {
    video.pause();
    video.removeAttribute("src");
    video.load();
  });
  createEffect(on, (now) => {
    if (now) {
      // From the start, also on returning to Dream, rather than partway through a word.
      if (video.currentTime) video.currentTime = 0;
      play(video);
    } else video.pause();
  });
  return (
    <>
      <video
        ref={(v) => {
          video = v;
          setMounted(v);
          load.video(v);
        }}
        preload="auto"
        muted={sound.muted}
        loop
        playsinline
        onPlaying={() => setFramed(true)}
        // Clear until its first frame plays, showing the card's still: WebKit can paint a blank frame first.
        class={[
          "absolute inset-0 size-full",
          props.fill ? "object-cover" : "object-contain",
          { "opacity-0": !framed() },
        ]}
      />
      {/* Loading, or stalled mid-play, it says so quietly in the corner. */}
      <Show when={on() && load.loading()}>
        <LoadingSign class="top-3 right-3" />
      </Show>
      <Show when={mounted()}>
        {(v) => (
          <VideoControls
            video={v()}
            muted={sound.muted}
            onMute={(muted) => saveSound({ muted })}
            // A double tap on a card likes it.
            skipTaps={false}
            class={revealed(props.controls)}
            lift={props.alone ? "mb-(--safe-bottom)" : undefined}
          />
        )}
      </Show>
    </>
  );
}
