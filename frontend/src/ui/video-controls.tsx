import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import { duration } from "../lib/format";
import { ActionButton } from "./action-bar";
import { Icon } from "./icon";

/**
 * A video or clip's playing state, time and length as it plays. It pauses while the tab is hidden and
 * plays on when it returns.
 */
export function usePlayback(video: () => HTMLVideoElement | undefined) {
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
  const play = (v: HTMLVideoElement) => void v.play().catch(() => {});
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
    let resume = false;
    const visibility = () => {
      if (document.hidden) {
        resume = !v.paused;
        v.pause();
      } else if (resume) play(v);
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      document.removeEventListener("visibilitychange", visibility);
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

/** The one row of video controls, in the bar beneath the media: Play, then with `seek` the playhead, then Mute. */
export function VideoControls(props: {
  video: HTMLVideoElement;
  muted: boolean;
  onMute: (muted: boolean) => void;
  seek?: boolean;
  class?: string;
}) {
  const { playing, time, length, toggle } = usePlayback(() => props.video);
  return (
    <div
      data-no-swipe
      onClick={(e) => e.stopPropagation()}
      class={["pointer-events-none flex items-center gap-2", props.class]}
    >
      <ActionButton
        label={playing() ? "Pause" : "Play"}
        class="pointer-events-auto"
        onClick={toggle}
      >
        <Icon of={playing() ? Pause : Play} />
      </ActionButton>
      <div class="flex min-w-0 flex-1 justify-center">
        <Show when={props.seek}>
          <div class="pointer-events-auto flex h-12 w-full items-center gap-2 px-2">
            <span class="shrink-0 text-xs tabular-nums">{duration(time())}</span>
            <input
              type="range"
              aria-label="Position"
              min="0"
              max={length()}
              step="0.05"
              value={time()}
              onInput={(e) => (props.video.currentTime = Number(e.currentTarget.value))}
              class="h-11 min-w-0 flex-1 accent-on-media"
            />
            <span class="shrink-0 text-xs text-on-media/60 tabular-nums">{duration(length())}</span>
          </div>
        </Show>
      </div>
      <ActionButton
        label={props.muted ? "Unmute" : "Mute"}
        class="pointer-events-auto"
        onClick={() => {
          const muted = !props.muted;
          props.video.muted = muted;
          props.onMute(muted);
        }}
      >
        <Icon of={props.muted ? VolumeX : Volume2} />
      </ActionButton>
    </div>
  );
}
