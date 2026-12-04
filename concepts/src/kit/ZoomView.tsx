import { type RefObject, useRef } from "react";

import { useZoom } from "@/gesture/hooks";
import type { ZoomStart } from "@/gesture/zoom";

import styles from "./ZoomView.module.css";

export type { ZoomStart };

type ZoomViewProps = {
  /** An ancestor whose touches drive the zoom, so a pinch that began on it carries on here. */
  input?: RefObject<HTMLElement | null>;
  label: string;
  /** Reports the scale each time the view settles; 1 means fitted. */
  onScale?: (scale: number) => void;
  src: string;
  /** Opens already zooming in around this point of the view. */
  start?: ZoomStart;
};

/**
 * Pinch, pan and double-tap zoom on one image, rendered off the main thread. Transparent until
 * the image is drawn, so whatever it covers shows meanwhile.
 */
export function ZoomView({ input, label, onScale, src, start }: ZoomViewProps) {
  const container = useRef<HTMLDivElement>(null);
  useZoom(container, src, { input, onScale, start });
  return <div aria-label={label} className={styles.zoom} ref={container} role="img" />;
}
