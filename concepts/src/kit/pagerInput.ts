// Pager input beyond native scrolling: mouse drags and wheel swipes on desktop, and a swipe
// right on a pushed page going Back instead of changing space (the track stops scrolling while a
// page is pushed).
import { snapTo } from "@/gesture/snapDismiss";

const INTERACTIVE =
  "a, button, input, select, textarea, [role=button], [role=slider], [data-sensor]";
const DRAG_SLOP = 6;
/** A drag past this fraction of a pane steps one space. */
const STEP = 0.15;
const BACK_DISTANCE = 70;
/** Horizontal wheel travel that steps one space; a gesture steps once until it pauses. */
const WHEEL_STEP = 40;
const WHEEL_IDLE_MS = 220;

const pushedBack = (pane: Element | undefined) =>
  pane?.querySelector<HTMLElement>('[data-bar="top"][data-pushed] [data-back] button');

type PagerInput = {
  current: () => number;
  onIndexChange: (index: number) => void;
  track: HTMLElement;
};

export function attachPagerInput({ current, onIndexChange, track }: PagerInput) {
  const pane = () => track.children[current()];
  const width = () => (track.firstElementChild as HTMLElement | null)?.offsetWidth || 1;

  let drag: { id: number; moved: boolean; scroll: number; x: number } | undefined;
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    if ((event.target as Element).closest(INTERACTIVE) || pushedBack(pane())) return;
    drag = { id: event.pointerId, moved: false, scroll: track.scrollLeft, x: event.clientX };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < DRAG_SLOP) return;
    if (!drag.moved) {
      drag.moved = true;
      track.setPointerCapture(drag.id);
      track.dataset.dragging = "";
    }
    track.scrollLeft = drag.scroll - dx;
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, x } = drag;
    drag = undefined;
    if (!moved) return;
    delete track.dataset.dragging;
    const index = current();
    const dx = event.clientX - x;
    const step = Math.abs(dx) > width() * STEP ? -Math.sign(dx) : 0;
    const next = Math.min(track.children.length - 1, Math.max(0, index + step));
    if (next === index) snapTo(track, index * width(), { axis: "x" });
    else onIndexChange(next);
  };

  // Horizontal wheel and trackpad swipes step one space per gesture, as a flick does.
  let wheel = { stepped: false, timer: 0, travel: 0 };
  // Rows that scroll sideways themselves (strips, tables) keep their wheel.
  const scrollsSideways = (from: EventTarget | null) => {
    for (let node = from as HTMLElement | null; node && node !== track; node = node.parentElement) {
      const { overflowX } = getComputedStyle(node);
      if ((overflowX === "auto" || overflowX === "scroll") && node.scrollWidth > node.clientWidth) {
        return true;
      }
    }
    return false;
  };
  const onWheel = (event: WheelEvent) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || scrollsSideways(event.target)) return;
    event.preventDefault();
    window.clearTimeout(wheel.timer);
    wheel.timer = window.setTimeout(() => {
      wheel = { stepped: false, timer: 0, travel: 0 };
    }, WHEEL_IDLE_MS);
    if (wheel.stepped || pushedBack(pane())) return;
    wheel.travel += event.deltaX;
    if (Math.abs(wheel.travel) < WHEEL_STEP) return;
    wheel.stepped = true;
    const next = current() + Math.sign(wheel.travel);
    if (next >= 0 && next < track.children.length) onIndexChange(next);
  };

  let touch: { x: number; y: number } | undefined;
  const onTouchStart = (event: TouchEvent) => {
    const point = event.touches[0];
    touch =
      event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : undefined;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const point = event.changedTouches[0];
    const start = touch;
    touch = undefined;
    if (!start || !point) return;
    const dx = point.clientX - start.x;
    const dy = Math.abs(point.clientY - start.y);
    if (dx > BACK_DISTANCE && dy < dx * 0.6) pushedBack(pane())?.click();
  };

  track.addEventListener("pointerdown", onPointerDown);
  track.addEventListener("pointermove", onPointerMove);
  track.addEventListener("pointerup", onPointerUp);
  track.addEventListener("pointercancel", onPointerUp);
  track.addEventListener("touchstart", onTouchStart, { passive: true });
  track.addEventListener("touchend", onTouchEnd, { passive: true });
  track.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    track.removeEventListener("pointerdown", onPointerDown);
    track.removeEventListener("pointermove", onPointerMove);
    track.removeEventListener("pointerup", onPointerUp);
    track.removeEventListener("pointercancel", onPointerUp);
    track.removeEventListener("touchstart", onTouchStart);
    track.removeEventListener("touchend", onTouchEnd);
    track.removeEventListener("wheel", onWheel);
    window.clearTimeout(wheel.timer);
  };
}
