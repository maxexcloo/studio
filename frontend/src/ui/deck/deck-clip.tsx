import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";

import { play, playOn, releaseVideo } from "../../lib/playback/play";
import { watchSeen } from "../../lib/playback/seen";
import { saveSound, sound } from "../../lib/playback/sound";
import { attached } from "../../lib/screen/ref";
import { LoadingSign, useLoading } from "../marks/loading-sign";
import { VideoControls } from "../media/video-controls";

/** Controls over media, which show as `on` says or while the media holds focus. */
export const revealed = (on: boolean) =>
  on
    ? "transition-opacity duration-(--duration-base)"
    : "pointer-events-none opacity-0 transition-opacity duration-(--duration-base) group-has-focus-visible/media:pointer-events-auto group-has-focus-visible/media:opacity-100";

/** Where a deck's video plays from. */
export type ClipSource = {
  /** Its address, read as the clip mounts. */
  readonly clip: string;
  /** Where it plays from once `clip`, a copy loaded ahead, can't be read. */
  lost?: () => string;
};

/**
 * The shown card's video, with Mute and Play at the media's bottom right, as the viewer has them,
 * and a progress bar along its foot to seek by. Switching takes keeps the playhead, so takes play in step; sound follows the remembered mute;
 * the clip also pauses when another page or a viewer shows. Cards behind the top one keep theirs
 * loaded and paused, so the next one plays the moment it comes up.
 */
export function Clip(props: {
  media: ClipSource;
  active: boolean;
  controls: boolean;
  fill?: boolean;
  /** Full Screen: the buttons clear the home indicator. */
  alone?: boolean;
}) {
  let video!: HTMLVideoElement;
  const [mounted, setMounted] = createSignal<HTMLVideoElement | undefined>(undefined);
  const [framed, setFramed] = createSignal(false);
  const [seen, setSeen] = createSignal(true);
  const on = createMemo(() => props.active && seen());
  const load = useLoading();
  createEffect(
    () => props.media.clip,
    (src, was) => {
      const at = video.currentTime;
      if (was) setFramed(false);
      video.src = src;
      video.currentTime = at;
      if (was && untrack(on)) play(video);
    },
  );
  // Emptied, not only paused: WebKit keeps a removed video's decoder until it is collected.
  onCleanup(() => releaseVideo(video));
  createEffect(on, (now) => {
    if (now) {
      // From the start, also on returning to the deck, rather than partway through a word.
      if (video.currentTime) video.currentTime = 0;
      play(video);
    } else video.pause();
  });
  return (
    <>
      <video
        ref={attached((v: HTMLVideoElement) => {
          video = v;
          setMounted(v);
          load.video(v);
          return watchSeen(v, setSeen);
        })}
        preload="auto"
        muted={sound.muted}
        loop
        playsinline
        onPlaying={() => setFramed(true)}
        onTimeUpdate={() => {
          if (!untrack(framed) && video.currentTime > 0) setFramed(true);
        }}
        onCanPlay={() => {
          // WebKit can silently drop an initial play() called before metadata arrives.
          if (untrack(on) && !untrack(framed)) playOn(video);
        }}
        onError={() => {
          if (!props.media.lost || !video.src.startsWith("blob:")) return;
          video.src = props.media.lost();
          if (untrack(on)) playOn(video);
        }}
        // Clear until its first frame plays, showing the card's still: WebKit can paint a blank frame first.
        class={[
          "absolute inset-0 size-full",
          props.fill ? "object-cover" : "object-contain",
          { "opacity-0": !framed() },
        ]}
      />
      {/* Loading, or stalled mid-play, it says so quietly in the corner. */}
      <Show when={on() && load.loading()}>
        <LoadingSign class={props.alone ? "top-3 right-3" : "top-3 right-16"} />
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
