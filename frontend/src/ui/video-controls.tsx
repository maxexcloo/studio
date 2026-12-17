import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createSignal, onSettled, Show } from "solid-js";

import { duration } from "../lib/format";
import { ActionButton } from "./action-bar";
import { Icon } from "./icon";

/**
 * The one row of video and audio controls, in the bar beneath the media: Play, then with `seek` the
 * playhead, then Mute. The video pauses while the tab is hidden and plays on when it
 * returns.
 */
export function VideoControls(props: {
  video: HTMLVideoElement;
  muted: boolean;
  /** Without it, as for a clip, there is no Mute. */
  onMute?: (muted: boolean) => void;
  seek?: boolean;
  class?: string;
}) {
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
  const play = () => void props.video.play().catch(() => {});
  onSettled(() => {
    const v = props.video;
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
      } else if (resume) play();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      document.removeEventListener("visibilitychange", visibility);
    };
  });
  return (
    <div
      data-no-swipe
      onClick={(e) => e.stopPropagation()}
      class={["pointer-events-none flex items-center gap-2", props.class]}
    >
      <ActionButton
        label={playing() ? "Pause" : "Play"}
        class="pointer-events-auto"
        onClick={() => (props.video.paused ? play() : props.video.pause())}
      >
        <Icon of={playing() ? Pause : Play} />
      </ActionButton>
      <div class="flex min-w-0 flex-1 justify-center">
        <Show when={props.seek}>
          <div class="pointer-events-auto flex h-12 w-full items-center gap-2 px-2">
            <span class="w-9 shrink-0 text-right text-xs tabular-nums">{duration(time())}</span>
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
            <span class="w-9 shrink-0 text-xs text-on-media/60 tabular-nums">
              {duration(length())}
            </span>
          </div>
        </Show>
      </div>
      <Show when={props.onMute}>
        {(onMute) => (
          <ActionButton
            label={props.muted ? "Unmute" : "Mute"}
            class="pointer-events-auto"
            onClick={() => {
              const muted = !props.muted;
              props.video.muted = muted;
              onMute()(muted);
            }}
          >
            <Icon of={props.muted ? VolumeX : Volume2} />
          </ActionButton>
        )}
      </Show>
    </div>
  );
}
