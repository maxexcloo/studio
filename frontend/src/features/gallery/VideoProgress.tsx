import { useLayoutEffect, useState } from "react";

import { useVideoFrame } from "./videoPlayback";

import classes from "./VideoProgress.module.css";

function showPosition(input: HTMLInputElement) {
  const duration = Number(input.max);
  input.style.setProperty(
    "--video-played",
    `${duration ? (100 * input.valueAsNumber) / duration : 0}%`,
  );
}

/** Shows the video's length and position on its scrubber. */
function follow(input: HTMLInputElement, video?: HTMLVideoElement) {
  const duration = video && Number.isFinite(video.duration) ? video.duration : 0;
  input.disabled = !duration || Boolean(video?.error);
  input.max = String(duration);
  input.value = String(video?.currentTime ?? 0);
  showPosition(input);
}

function seekTo(video: HTMLVideoElement, time: number) {
  video.currentTime = time;
}

/** A native scrubber styled as a track so the browser handles pointer, touch and keyboard input. */
export function VideoProgress({
  video,
  seek,
  className,
  framed,
}: {
  video?: HTMLVideoElement;
  /** Comparisons seek all of their players together. */
  seek?: (time: number) => void;
  className?: string;
  /** Sets --frame-* on the track for placing it on the video's picture. */
  framed?: boolean;
}) {
  const [element, setElement] = useState<HTMLInputElement | null>(null);
  useVideoFrame(framed ? video : undefined, element);
  useLayoutEffect(() => {
    if (!element) return;
    const update = () => follow(element, video);
    const events = ["durationchange", "timeupdate", "seeking", "emptied", "error"] as const;
    events.forEach((event) => video?.addEventListener(event, update));
    update();
    return () => events.forEach((event) => video?.removeEventListener(event, update));
  }, [video, element]);

  return (
    <input
      aria-label="Video Progress"
      className={[classes.progress, className].filter(Boolean).join(" ")}
      onChange={(event) => {
        const time = event.currentTarget.valueAsNumber;
        if (seek) seek(time);
        else if (video) seekTo(video, time);
        showPosition(event.currentTarget);
      }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      ref={setElement}
      type="range"
      min={0}
      step={0.01}
    />
  );
}
