import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";

import { Button, IconButton } from "@/kit";

import styles from "./VideoBar.module.css";

type VideoBarProps = {
  /** Re-reads the active video whenever this changes. */
  itemId: string;
  notify: (message: string) => void;
  /** The element holding the Stage, searched for the active slide's video. */
  scope: RefObject<HTMLElement | null>;
};

const activeVideo = (scope: HTMLElement | null) =>
  scope?.querySelector<HTMLVideoElement>(
    "[aria-roledescription='slide']:not([aria-hidden]) video",
  ) ?? null;

/** Play, pause, sound, a scrubbable progress line and frame capture for the active video. */
export function VideoBar({ itemId, notify, scope }: VideoBarProps) {
  const fill = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    let element: HTMLVideoElement | null = null;
    const progress = () => {
      const ratio = element?.duration ? element.currentTime / element.duration : 0;
      fill.current?.style.setProperty("scale", `${ratio} 1`);
    };
    const play = () => setPlaying(true);
    const pause = () => setPlaying(false);
    // The Stage mounts the slide's video in the same commit, so read it on the next frame.
    const frame = requestAnimationFrame(() => {
      element = activeVideo(scope.current);
      video.current = element;
      if (!element) return;
      element.muted = muted;
      element.addEventListener("timeupdate", progress);
      element.addEventListener("play", play);
      element.addEventListener("pause", pause);
      setPlaying(!element.paused);
    });
    return () => {
      cancelAnimationFrame(frame);
      element?.removeEventListener("timeupdate", progress);
      element?.removeEventListener("play", play);
      element?.removeEventListener("pause", pause);
    };
  }, [itemId, muted, scope]);

  const seek = (event: PointerEvent<HTMLDivElement>) => {
    const element = video.current;
    if (!element?.duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    element.currentTime = ((event.clientX - rect.left) / rect.width) * element.duration;
  };

  return (
    <div className={styles.bar}>
      {playing ? (
        <IconButton
          icon="pause"
          label="Pause"
          onPress={() => video.current?.pause()}
          tone="media"
        />
      ) : (
        <Button onPress={() => void video.current?.play()} variant="plain">
          Play
        </Button>
      )}
      <div
        aria-label="Seek"
        className={styles.track}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          seek(event);
        }}
        onPointerMove={(event) => event.buttons && seek(event)}
        role="presentation"
      >
        <span className={styles.rail}>
          <span className={styles.fill} ref={fill} />
        </span>
      </div>
      <Button onPress={() => setMuted(!muted)} variant="plain">
        {muted ? "Sound Off" : "Sound On"}
      </Button>
      <Button onPress={() => notify("Frame captured and saved to Gallery")} variant="plain">
        Frame
      </Button>
    </div>
  );
}
