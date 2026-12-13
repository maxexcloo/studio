import { Pause, Play, Volume2, VolumeX } from "lucide";
import { createSignal, onSettled } from "solid-js";

import { duration } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";

/** The sound choice, remembered across items and visits. */
export const [sound, saveSound] = persisted("viewer-sound", { muted: true });

export const togglePlay = (v?: HTMLVideoElement) =>
  v && (v.paused ? void v.play().catch(() => {}) : v.pause());

/** Play, sound and a scrubber for the viewer's active video. */
export function VideoControls(props: { video: HTMLVideoElement }) {
  const [playing, setPlaying] = createSignal(false, { ownedWrite: true });
  const [time, setTime] = createSignal(0, { ownedWrite: true });
  const [length, setLength] = createSignal(0, { ownedWrite: true });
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
    // A hidden tab pauses; coming back resumes what was playing.
    let wasPlaying = false;
    const visibility = () => {
      if (document.hidden) {
        wasPlaying = !v.paused;
        v.pause();
      } else if (wasPlaying) void v.play().catch(() => {});
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      document.removeEventListener("visibilitychange", visibility);
    };
  });
  const toggleSound = () => {
    const muted = !sound.muted;
    saveSound({ muted });
    props.video.muted = muted;
    if (!muted) void props.video.play().catch(() => {});
  };
  return (
    <div class="pointer-events-auto flex w-full max-w-xl items-center gap-1 nest-bar bg-chrome text-white">
      <ActionButton label={playing() ? "Pause" : "Play"} onClick={() => togglePlay(props.video)}>
        <Icon of={playing() ? Pause : Play} />
      </ActionButton>
      <span class="w-10 shrink-0 text-right text-xs tabular-nums">{duration(time())}</span>
      <input
        type="range"
        aria-label="Position"
        min="0"
        max={length()}
        step="0.05"
        value={time()}
        onInput={(e) => (props.video.currentTime = Number(e.currentTarget.value))}
        class="mx-2 h-11 min-w-0 flex-1 accent-white"
      />
      <span class="w-10 shrink-0 text-xs text-white/60 tabular-nums">{duration(length())}</span>
      <ActionButton label={sound.muted ? "Unmute" : "Mute"} onClick={toggleSound}>
        <Icon of={sound.muted ? VolumeX : Volume2} />
      </ActionButton>
    </div>
  );
}
