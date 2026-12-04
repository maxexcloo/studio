import { useRef } from "react";

import { useZoom } from "@/gesture/hooks";
import type { ZoomStart } from "@/gesture/zoom";

import styles from "./ZoomView.module.css";

export type { ZoomStart };

type ZoomViewProps = {
  label: string;
  /** Reports the scale each time the view settles; 1 means fitted. */
  onScale?: (scale: number) => void;
  src: string;
  /** Opens already zooming in around this point of the view. */
  start?: ZoomStart;
};

/** Pinch, pan and double-tap zoom on one image, rendered off the main thread. */
export function ZoomView({ label, onScale, src, start }: ZoomViewProps) {
  const container = useRef<HTMLDivElement>(null);
  useZoom(container, src, { onScale, start });
  return <div aria-label={label} className={styles.zoom} ref={container} role="img" />;
}
