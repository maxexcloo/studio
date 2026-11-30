import { useLayoutEffect, useRef } from "react";

import classes from "./VideoProgress.module.css";

function showPosition(input: HTMLInputElement) {
  const duration = Number(input.max);
  input.style.setProperty(
    "--video-played",
    `${duration ? (100 * input.valueAsNumber) / duration : 0}%`,
  );
}

/** A native scrubber styled as a track so the browser handles pointer, touch and keyboard input. */
export function VideoProgress({
  video,
  seek,
  className,
}: {
  video?: HTMLVideoElement;
  /** Comparisons seek all of their players together. */
  seek?: (time: number) => void;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const element = input.current!;
    const update = () => {
      const duration = video && Number.isFinite(video.duration) ? video.duration : 0;
      element.disabled = !duration || Boolean(video?.error);
      element.max = String(duration);
      element.value = String(video?.currentTime ?? 0);
      showPosition(element);
    };
    const events = ["durationchange", "timeupdate", "seeking", "emptied", "error"] as const;
    events.forEach((event) => video?.addEventListener(event, update));
    update();
    return () => events.forEach((event) => video?.removeEventListener(event, update));
  }, [video]);

  return (
    <input
      aria-label="Video Progress"
      className={[classes.progress, className].filter(Boolean).join(" ")}
      onChange={(event) => {
        const time = event.currentTarget.valueAsNumber;
        if (seek) seek(time);
        else if (video) video.currentTime = time;
        showPosition(event.currentTarget);
      }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      ref={input}
      type="range"
      min={0}
      step={0.01}
    />
  );
}
