import { useRef } from "react";

import { useDragSensor } from "@/gesture/hooks";
import { ZoomView } from "@/kit";
import { catalogue } from "@/media/catalogue";

import { KitSection } from "./KitSection";

import styles from "./KitPage.module.css";

const coarse = matchMedia("(pointer: coarse)").matches;
const zoomSource = catalogue.find((item) => item.kind === "image")?.src ?? "";

/** The gesture demos: the 120 Hz drag sensor and off-main-thread zoom. */
export default function KitGestures() {
  const pad = useRef<HTMLDivElement>(null);
  const dot = useRef<HTMLDivElement>(null);
  const position = useRef({ x: 0, y: 0 });

  // Moves the dot by writing a style directly: no React render per input sample.
  useDragSensor(pad, {
    onMove: (dx, dy) => {
      const element = pad.current;
      if (!element || !dot.current) return;
      const maxX = element.clientWidth / 2;
      const maxY = element.clientHeight / 2;
      position.current = {
        x: Math.max(-maxX, Math.min(maxX, position.current.x + dx)),
        y: Math.max(-maxY, Math.min(maxY, position.current.y + dy)),
      };
      dot.current.style.setProperty("--x", `${position.current.x}px`);
      dot.current.style.setProperty("--y", `${position.current.y}px`);
    },
  });

  return (
    <>
      <KitSection title="Drag Sensor">
        <div className={styles.pad} ref={pad}>
          <div className={styles.dot} ref={dot} />
        </div>
        <p className={styles.note}>
          {coarse
            ? "Touch: an invisible scroll controller sampled at up to 120 Hz, with native momentum."
            : "Mouse: coalesced pointer events."}{" "}
          Turn on the overlay to read the input rate.
        </p>
      </KitSection>
      <KitSection title="Zoom">
        <div className={styles.zoom}>
          <ZoomView label="Zoomable sample image" src={zoomSource} />
        </div>
        <p className={styles.note}>
          Pinch, drag or double-tap; trackpad pinch and wheel on desktop. Rendered in a worker.
        </p>
      </KitSection>
    </>
  );
}
