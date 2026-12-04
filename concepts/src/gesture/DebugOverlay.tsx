import { useEffect, useRef } from "react";

import { setDebug, useDebug } from "@/platform/environment";

import { meter } from "./meter";

import styles from "./DebugOverlay.module.css";

/** Input Hz (sensor samples, pointer and scroll events), main-thread frame rate, worker canvas rate and long tasks, measured each second. */
export function DebugOverlay() {
  const on = useDebug();
  const output = useRef<HTMLOutputElement>(null);

  useEffect(() => {
    if (!on) return;
    let frame = 0;
    let frames = 0;
    let since = performance.now();
    let input = meter.input;
    let present = meter.present;
    const tick = (now: number) => {
      frames += 1;
      if (now - since >= 1000 && output.current) {
        const seconds = (now - since) / 1000;
        const longTasks = PerformanceObserver.supportedEntryTypes?.includes("longtask")
          ? `${meter.longTasks} (max ${Math.round(meter.longestTask)} ms)`
          : "n/a";
        output.current.textContent = [
          `Input ${Math.round((meter.input - input) / seconds)} Hz`,
          `Frames ${Math.round(frames / seconds)} fps`,
          `Canvas ${Math.round(meter.present - present)} fps`,
          `Long tasks ${longTasks}`,
        ].join("\n");
        frames = 0;
        since = now;
        input = meter.input;
        present = meter.present;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Native scrolling and wheel or trackpad swipes count as input too, one sample per event.
    const onScroll = () => {
      meter.input += 1;
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.addEventListener("wheel", onScroll, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, { capture: true });
      document.removeEventListener("wheel", onScroll, { capture: true });
    };
  }, [on]);

  if (!on) return null;
  return (
    <button
      aria-label="Hide Performance Overlay"
      className={styles.overlay}
      onClick={() => setDebug(false)}
      type="button"
    >
      <output ref={output}>Measuring…</output>
    </button>
  );
}
