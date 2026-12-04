import { useRef } from "react";

import { useZoom } from "@/gesture/hooks";

import styles from "./ZoomView.module.css";

/** Pinch, pan and double-tap zoom on one image, rendered off the main thread. */
export function ZoomView({ label, src }: { label: string; src: string }) {
  const container = useRef<HTMLDivElement>(null);
  useZoom(container, src);
  return <div aria-label={label} className={styles.zoom} ref={container} role="img" />;
}
