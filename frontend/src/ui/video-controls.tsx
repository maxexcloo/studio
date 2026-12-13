import { Maximize, Pause, Play, Volume2, VolumeX } from "lucide";
import { createSignal, onSettled, Show } from "solid-js";

import { duration } from "../lib/format";
import { ActionButton } from "./action-bar";
import { Icon } from "./icon";

type Lockable = ScreenOrientation & { lock?: (o: "landscape") => Promise<void> };

/**
 * Shows the video full screen with its own controls; a landscape video turns the phone sideways
 * where the browser allows it. iPhones only take a video full screen through WebKit's own call.
 */
async function fullScreen(v: HTMLVideoElement) {
  if (!v.requestFullscreen) {
    (v as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
    return;
  }
  await v.requestFullscreen().catch(() => {});
  if (document.fullscreenElement !== v) return;
  v.controls = true;
  const orientation = screen.orientation as Lockable | undefined;
  if (v.videoWidth > v.videoHeight) await orientation?.lock?.("landscape").catch(() => {});
  const exit = () => {
    if (document.fullscreenElement) return;
    v.controls = false;
    orientation?.unlock();
    document.removeEventListener("fullscreenchange", exit);
  };
  document.addEventListener("fullscreenchange", exit);
}

const ROUND = "pointer-events-auto rounded-full! bg-chrome text-white";

/**
 * The one layout for video controls over media: Full Screen at the bottom left, Mute then Play at
 * the bottom right and, with `seek`, the playhead between them. The video pauses while the tab is
 * hidden and plays on when it returns. `play` replaces a plain `play()`, as for an autoplay fallback.
 */
export function VideoControls(props: {
  video: HTMLVideoElement;
  muted: boolean;
  onMute: (muted: boolean) => void;
  play?: () => void;
  seek?: boolean;
  class?: string;
}) {
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
  const play = () => (props.play ? props.play() : void props.video.play().catch(() => {}));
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
      <ActionButton label="Full Screen" class={ROUND} onClick={() => void fullScreen(props.video)}>
        <Icon of={Maximize} />
      </ActionButton>
      <div class="flex min-w-0 flex-1 justify-center">
        <Show when={props.seek}>
          <div class="pointer-events-auto flex h-12 w-full items-center gap-2 rounded-full bg-chrome px-4 text-white">
            <span class="w-9 shrink-0 text-right text-xs tabular-nums">{duration(time())}</span>
            <input
              type="range"
              aria-label="Position"
              min="0"
              max={length()}
              step="0.05"
              value={time()}
              onInput={(e) => (props.video.currentTime = Number(e.currentTarget.value))}
              class="h-11 min-w-0 flex-1 accent-white"
            />
            <span class="w-9 shrink-0 text-xs text-white/60 tabular-nums">
              {duration(length())}
            </span>
          </div>
        </Show>
      </div>
      <ActionButton
        label={props.muted ? "Unmute" : "Mute"}
        class={ROUND}
        onClick={() => {
          const muted = !props.muted;
          props.video.muted = muted;
          props.onMute(muted);
        }}
      >
        <Icon of={props.muted ? VolumeX : Volume2} />
      </ActionButton>
      <ActionButton
        label={playing() ? "Pause" : "Play"}
        class={ROUND}
        onClick={() => (props.video.paused ? play() : props.video.pause())}
      >
        <Icon of={playing() ? Pause : Play} />
      </ActionButton>
    </div>
  );
}
