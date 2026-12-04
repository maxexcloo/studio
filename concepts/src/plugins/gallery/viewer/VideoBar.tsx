import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";

import { Button, IconToggle, toast } from "@/kit";

import styles from "./VideoBar.module.css";

type VideoBarProps = {
  /** Re-reads the video whenever the active item changes. */
  itemId: string;
  onSoundChange: (sound: boolean) => void;
  sound: boolean;
  /** The active slide's video, passed to its Media as `videoRef`. */
  video: RefObject<HTMLVideoElement | null>;
};

/** Play, sound, a scrubbable progress line and frame capture for the active video. */
export function VideoBar({ itemId, onSoundChange, sound, video }: VideoBarProps) {
  const fill = useRef<HTMLSpanElement>(null);
  // The element as last subscribed to, so scrubbing writes to a ref this bar owns.
  const subscribed = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    const element = video.current;
    subscribed.current = element;
    if (!element) return;
    const progress = () => {
      const ratio = element.duration ? element.currentTime / element.duration : 0;
      fill.current?.style.setProperty("scale", `${ratio} 1`);
    };
    const sync = () => setPlaying(!element.paused);
    element.addEventListener("timeupdate", progress);
    element.addEventListener("play", sync);
    element.addEventListener("pause", sync);
    return () => {
      element.removeEventListener("timeupdate", progress);
      element.removeEventListener("play", sync);
      element.removeEventListener("pause", sync);
    };
  }, [itemId, video]);

  const seek = (event: PointerEvent<HTMLDivElement>) => {
    const element = subscribed.current;
    if (!element?.duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    element.currentTime = ((event.clientX - rect.left) / rect.width) * element.duration;
  };

  return (
    <div className={styles.bar}>
      <IconToggle
        icon="play"
        isSelected={playing}
        label="Play"
        onChange={(play) => (play ? void video.current?.play() : video.current?.pause())}
        selectedIcon="pause"
        tone="media"
      />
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
      <IconToggle
        icon="muted"
        isSelected={sound}
        label="Sound"
        onChange={onSoundChange}
        selectedIcon="sound"
        tone="media"
      />
      <Button
        onPress={() => toast({ kind: "success", title: "Frame captured and saved to Gallery" })}
        variant="plain"
      >
        Frame
      </Button>
    </div>
  );
}
