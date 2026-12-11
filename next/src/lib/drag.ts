export type Axis = "x" | "y";
/** A drag so far: its offset and, at release, its speed in px/ms over the last moments. */
export type Drag = { axis: Axis; x: number; y: number; vx: number; vy: number };

/** Movement before a drag picks its axis; anything less stays a tap. */
const SLOP = 8;
/** Release speed in px/ms that counts as a flick. */
const FLICK = 0.35;
/** How far back release speed looks, so a pause before letting go stops a flick. */
const RECENT = 100;

/** Whether a release commits along its axis: dragged `far`, or flicked that way. */
export const flung = (d: number, v: number, far: number) =>
  Math.abs(d) > far || (Math.abs(d) > 16 && Math.abs(v) > FLICK && Math.sign(v) === Math.sign(d));

/**
 * One-finger drags on an element whose `touch-action` leaves the axes it takes to script, so iOS
 * neither scrolls nor cancels them. A press past a few pixels locks to one axis; `take` may refuse
 * it, leaving that axis to the page. Moves arrive once per frame; a second finger, a cancelled
 * pointer or a lost capture calls `cancel`, and the click that ends a drag is swallowed.
 */
export function drag(
  el: HTMLElement,
  h: {
    /** Whether a press may start a drag. */
    start?: (e: PointerEvent) => boolean;
    take?: (axis: Axis, d: Drag) => boolean;
    move: (d: Drag) => void;
    end: (d: Drag) => void;
    cancel: () => void;
  },
) {
  let state: "idle" | "pending" | "active" | "refused" = "idle",
    id = -1,
    x0 = 0,
    y0 = 0,
    frame = 0,
    samples: { t: number; x: number; y: number }[] = [];
  const d: Drag = { axis: "x", x: 0, y: 0, vx: 0, vy: 0 };
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const was = state;
    state = "idle";
    return was === "active";
  };
  el.addEventListener("pointerdown", (e) => {
    // A second finger is never primary: it ends the drag rather than starting one.
    if (!e.isPrimary) return void (stop() && h.cancel());
    if (e.button || (h.start && !h.start(e))) return;
    state = "pending";
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    Object.assign(d, { x: 0, y: 0, vx: 0, vy: 0 });
    samples = [{ t: e.timeStamp, x: 0, y: 0 }];
  });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== id || state === "idle" || state === "refused") return;
    d.x = e.clientX - x0;
    d.y = e.clientY - y0;
    samples.push({ t: e.timeStamp, x: d.x, y: d.y });
    while (samples.length > 2 && e.timeStamp - samples[0].t > RECENT) samples.shift();
    if (state === "pending") {
      if (Math.hypot(d.x, d.y) < SLOP) return;
      d.axis = Math.abs(d.x) > Math.abs(d.y) ? "x" : "y";
      if (h.take && !h.take(d.axis, d)) return void (state = "refused");
      state = "active";
      el.setPointerCapture(e.pointerId);
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      h.move(d);
    });
  });
  el.addEventListener("pointerup", (e) => {
    if (e.pointerId !== id || !stop()) return;
    const first = samples.find((s) => e.timeStamp - s.t <= RECENT) ?? samples.at(-1)!,
      dt = e.timeStamp - first.t;
    d.vx = dt > 0 ? (d.x - first.x) / dt : 0;
    d.vy = dt > 0 ? (d.y - first.y) / dt : 0;
    const swallow = (c: Event) => c.stopPropagation();
    el.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => el.removeEventListener("click", swallow, { capture: true }));
    h.move(d);
    h.end(d);
  });
  const lost = (e: PointerEvent) => {
    if (e.pointerId === id && stop()) h.cancel();
  };
  el.addEventListener("pointercancel", lost);
  // Touch presses start captured by the pressed child, which hands over to `el` with a bubbling lost event.
  el.addEventListener("lostpointercapture", (e) => e.target === el && lost(e));
}
