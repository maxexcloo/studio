import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";

import type { MediaItem } from "@/media/catalogue";

import styles from "./Media.module.css";

/** Returns the latest src that has finished decoding, so a swap never shows a blank frame. */
function useDecoded(src: string | undefined) {
  const [shown, setShown] = useState<string>();
  useEffect(() => {
    if (!src) return;
    let current = true;
    const image = new Image();
    image.src = src;
    image
      .decode()
      .then(() => current && setShown(src))
      .catch(() => current && setShown(src));
    return () => {
      current = false;
    };
  }, [src]);
  return shown;
}

type MediaProps = {
  /** Plays video and loads full resolution; inactive neighbours stay prefetched but paused. */
  active?: boolean;
  fit?: "contain" | "cover";
  item: MediaItem;
  quality?: "full" | "thumb";
  /** Plays video with sound; muted by default, as browsers only autoplay muted video. */
  sound?: boolean;
  /** The video element, for custom controls such as scrubbing. */
  videoRef?: RefObject<HTMLVideoElement | null>;
};

/**
 * One media frame. The thumbnail paints first on a tinted, size-reserved box; full resolution
 * replaces it only once decoded. Video plays only while active.
 */
export function Media({
  active = false,
  fit = "cover",
  item,
  quality = "thumb",
  sound = false,
  videoRef,
}: MediaProps) {
  const ownVideo = useRef<HTMLVideoElement>(null);
  const video = videoRef ?? ownVideo;
  const full = useDecoded(item.kind === "image" && quality === "full" ? item.src : undefined);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (active) void element.play().catch(() => undefined);
    else element.pause();
  }, [video, active]);

  return (
    <div
      className={styles.frame}
      data-fit={fit}
      style={{ "--ratio": item.width / item.height, backgroundColor: item.tint } as CSSProperties}
    >
      <img
        alt={item.title}
        className={styles.layer}
        decoding="async"
        draggable={false}
        src={item.thumb}
      />
      {full && (
        <img alt="" aria-hidden="true" className={styles.layer} draggable={false} src={full} />
      )}
      {item.kind === "video" && quality === "full" && (
        <video
          className={styles.layer}
          loop
          muted={!sound}
          playsInline
          poster={item.thumb}
          preload={active ? "auto" : "metadata"}
          ref={video}
          src={item.src}
        />
      )}
    </div>
  );
}
