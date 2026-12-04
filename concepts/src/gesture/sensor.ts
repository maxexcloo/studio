// Drag input. On touch screens an invisible scroll controller is the input device: the
// compositor tracks the finger (with native momentum) and the loop samples its offsets at up
// to 120 Hz. The controller is scaled up by the device pixel ratio and back down again, so
// integer scroll offsets resolve device pixels. Mouse and pen use coalesced pointer events.
import { addSampler } from "./loop";
import { meter } from "./meter";
import { holdHighRefresh } from "./refresh";

export type DragHandlers = {
  onEnd?: () => void;
  onMove: (dx: number, dy: number) => void;
  onStart?: () => void;
};

const SURFACE = 200_000;
const IDLE_MS = 120;

function scrollSensor(target: HTMLElement, handlers: DragHandlers, axis: SensorAxis) {
  const dpr = window.devicePixelRatio || 1;
  const controller = document.createElement("div");
  controller.dataset.sensor = "scroll";
  Object.assign(controller.style, {
    blockSize: `${dpr * 100}%`,
    inlineSize: `${dpr * 100}%`,
    insetBlockStart: "0",
    insetInlineStart: "0",
    // Scrollable only on the claimed axis, so pans on the other axis reach the page (a Pager).
    overflowX: axis === "y" ? "hidden" : "scroll",
    overflowY: axis === "x" ? "hidden" : "scroll",
    overscrollBehaviorX: axis === "y" ? "auto" : "contain",
    overscrollBehaviorY: axis === "x" ? "auto" : "contain",
    position: "absolute",
    scrollbarWidth: "none",
    transform: `scale(${1 / dpr})`,
    transformOrigin: "0 0",
  });
  const surface = document.createElement("div");
  Object.assign(surface.style, { blockSize: `${SURFACE}px`, inlineSize: `${SURFACE}px` });
  controller.append(surface);
  target.append(controller);

  let lastX = 0;
  let lastY = 0;
  let lastChange = 0;
  let touching = false;
  let removeSampler: (() => void) | undefined;

  const centre = () => {
    controller.scrollTo({ behavior: "instant", left: SURFACE / 2, top: SURFACE / 2 });
    lastX = controller.scrollLeft;
    lastY = controller.scrollTop;
  };

  const sample = (now: number) => {
    const x = controller.scrollLeft;
    const y = controller.scrollTop;
    if (x !== lastX || y !== lastY) {
      // Scrolling moves content opposite to the finger; report finger movement.
      handlers.onMove((lastX - x) / dpr, (lastY - y) / dpr);
      meter.input += 1;
      lastX = x;
      lastY = y;
      lastChange = now;
    } else if (!touching && now - lastChange > IDLE_MS) {
      removeSampler?.();
      removeSampler = undefined;
      handlers.onEnd?.();
      centre();
    }
  };

  const begin = () => {
    lastChange = performance.now();
    if (removeSampler) return;
    handlers.onStart?.();
    removeSampler = addSampler(sample);
  };
  const onTouchStart = () => {
    touching = true;
    begin();
  };
  const onTouchEnd = () => {
    touching = false;
  };
  const onScroll = () => {
    if (!removeSampler) begin();
  };

  centre();
  controller.addEventListener("touchstart", onTouchStart, { passive: true });
  controller.addEventListener("touchend", onTouchEnd, { passive: true });
  controller.addEventListener("touchcancel", onTouchEnd, { passive: true });
  controller.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    removeSampler?.();
    controller.remove();
  };
}

function pointerSensor(target: HTMLElement, handlers: DragHandlers, axis: SensorAxis) {
  let pointer: number | undefined;
  let release: (() => void) | undefined;
  // Deltas come from positions: movementX/Y is missing on some synthetic and pen events.
  let last = { x: 0, y: 0 };
  const onDown = (event: PointerEvent) => {
    if (pointer !== undefined || event.button !== 0) return;
    pointer = event.pointerId;
    last = { x: event.clientX, y: event.clientY };
    target.setPointerCapture(pointer);
    release = holdHighRefresh();
    handlers.onStart?.();
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    for (const sample of event.getCoalescedEvents?.() ?? [event]) {
      handlers.onMove(sample.clientX - last.x, sample.clientY - last.y);
      last = { x: sample.clientX, y: sample.clientY };
      meter.input += 1;
    }
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    release?.();
    handlers.onEnd?.();
  };
  // Touch on a mouse-first device (or one that gained touch later) still leaves the other axis
  // to the page; the browser then cancels the pointer and the drag ends.
  target.style.touchAction = { both: "none", x: "pan-y", y: "pan-x" }[axis];
  target.addEventListener("pointerdown", onDown);
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onUp);
  target.addEventListener("pointercancel", onUp);
  return () => {
    target.removeEventListener("pointerdown", onDown);
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
    target.removeEventListener("pointercancel", onUp);
    release?.();
  };
}

export type SensorMode = "auto" | "pointer" | "scroll";
/** The axis the sensor claims; pans along the other axis pass to whatever scrolls behind. */
export type SensorAxis = "both" | "x" | "y";

/** Attaches a drag sensor to a positioned element; returns the detach function. */
export function attachDragSensor(
  target: HTMLElement,
  handlers: DragHandlers,
  mode: SensorMode = "auto",
  axis: SensorAxis = "both",
) {
  const useScroll =
    mode === "scroll" || (mode === "auto" && matchMedia("(pointer: coarse)").matches);
  return useScroll ? scrollSensor(target, handlers, axis) : pointerSensor(target, handlers, axis);
}
