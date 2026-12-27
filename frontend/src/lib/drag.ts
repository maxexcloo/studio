type Axis = "x" | "y";
/** A drag so far: its offset and, at release, its speed in px/ms over the last moments. */
export type Drag = { axis: Axis; x: number; y: number; vx: number; vy: number };

/** How long a touch is held to act as a hold (a tile's menu, a drag to reorder). */
export const HOLD_MS = 400;
/** Movement before a drag picks its axis; anything less stays a tap. */
const SLOP = 8;
/** Release speed in px/ms that counts as a flick. */
const FLICK = 0.35;
/** How many times further a drag held to one axis goes along it than across, so a slanted scroll isn't one. */
const LEAD = 1.5;
/** How far back release speed looks, so a pause before letting go stops a flick. */
const RECENT = 100;

/** Whether a release commits along its axis: dragged `far`, or flicked that way. */
export const flung = (d: number, v: number, far: number) =>
  Math.abs(d) > far || (Math.abs(d) > 16 && Math.abs(v) > FLICK && Math.sign(v) === Math.sign(d));

/** The pointer a drag has taken, which drags on the elements around it then leave alone. */
let taken = -1;

/**
 * One-finger drags on an element whose `touch-action` leaves the axes it takes to script, so iOS
 * neither scrolls nor cancels them. A press past a few pixels locks to one axis. Moves arrive once
 * per frame; the innermost element's drag takes the press; a second finger, a cancelled pointer or a lost capture calls `cancel`, and the click
 * that ends a drag is swallowed.
 */
export function drag(
  el: HTMLElement,
  h: {
    /** Whether a press may start a drag. */
    start?: (e: PointerEvent) => boolean;
    /** Only take drags along this axis; motion on the other axis aborts without capturing the pointer. */
    axis?: Axis;
    /** Whether a drag that has picked its axis may go on, asked once; otherwise the press is left alone. */
    take?: (d: Drag) => boolean;
    /** What holds the pointer in place of `el`, where `move` moves `el` within the page: WebKit lets go of one that moves. */
    holder?: () => Element;
    move: (d: Drag) => void;
    end: (d: Drag) => void;
    cancel: () => void;
  },
) {
  let state: "idle" | "pending" | "active" = "idle",
    id = -1,
    x0 = 0,
    y0 = 0,
    frame = 0,
    samples: { t: number; x: number; y: number }[] = [],
    press: AbortController | undefined;
  const d: Drag = { axis: "x", x: 0, y: 0, vx: 0, vy: 0 };
  const stop = () => {
    press?.abort();
    cancelAnimationFrame(frame);
    frame = 0;
    const was = state;
    state = "idle";
    if (was === "active") taken = -1;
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
    // The window hears the press until capture takes it, as a mouse can leave `el` before then.
    press?.abort();
    press = new AbortController();
    const { signal } = press;
    window.addEventListener("pointermove", move, { signal });
    window.addEventListener("pointerup", up, { signal });
    window.addEventListener("pointercancel", lost, { signal });
  });
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id || state === "idle") return;
    d.x = e.clientX - x0;
    d.y = e.clientY - y0;
    samples.push({ t: e.timeStamp, x: d.x, y: d.y });
    while (samples.length > 2 && e.timeStamp - samples[0].t > RECENT) samples.shift();
    if (state === "pending") {
      if (taken === id) return void stop();
      if (Math.hypot(d.x, d.y) < SLOP) return;
      const along = Math.abs(d.x),
        across = Math.abs(d.y);
      d.axis = along > across ? "x" : "y";
      if (h.axis && (h.axis === "x" ? along < across * LEAD : across < along * LEAD))
        return void stop();
      if (h.take && !h.take(d)) return void stop();
      state = "active";
      taken = id;
      (h.holder?.() ?? el).setPointerCapture(e.pointerId);
      // The first move doesn't wait for a frame, which may be a slow one.
      return h.move(d);
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      h.move(d);
    });
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id || !stop()) return;
    d.x = e.clientX - x0;
    d.y = e.clientY - y0;
    const first = samples.find((s) => e.timeStamp - s.t <= RECENT) ?? samples.at(-1)!,
      dt = e.timeStamp - first.t;
    d.vx = dt > 0 ? (d.x - first.x) / dt : 0;
    d.vy = dt > 0 ? (d.y - first.y) / dt : 0;
    const swallow = (c: Event) => c.stopPropagation();
    el.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => el.removeEventListener("click", swallow, { capture: true }));
    h.move(d);
    h.end(d);
  };
  function lost(e: PointerEvent) {
    if (e.pointerId === id && stop()) h.cancel();
  }
  // Touch presses start captured by the pressed child, which hands over to `el` with a bubbling lost event.
  if (!h.holder) el.addEventListener("lostpointercapture", (e) => e.target === el && lost(e));
}

/** How far back a pan's release speed looks (ms), so a quick flick counts whole and a pause stops it. */
const PAN_RECENT = 90;
/** Estimates a finger's speed as it lifts, from its last moments. */
export function speedometer() {
  let samples: { t: number; x: number }[] = [];
  return {
    reset: () => void (samples = []),
    add(t: number, x: number) {
      samples.push({ t, x });
      while (samples.length > 2 && t - samples[0]!.t > PAN_RECENT) samples.shift();
    },
    /** The speed in px/s at `t`, when the finger lifts. */
    at(t: number) {
      const first = samples.find((s) => t - s.t <= PAN_RECENT),
        last = samples.at(-1);
      return first && last && t > first.t ? ((last.x - first.x) / (t - first.t)) * 1000 : 0;
    },
  };
}

/** Movement before a touch picks its axis; anything less stays a tap. */
const PAN_SLOP = 8;
/** How many times further than down a touch goes sideways to be a swipe, so a slanted scroll isn't one. */
const PAN_LEAD = 1.05;

type PanHandlers = {
  /** A finger is down: `false` leaves it alone, "caught" takes it at once, as when it stops a page mid-slide. */
  start: (e: TouchEvent) => boolean | "caught";
  /** Whether a touch heading `dx` sideways may go on, asked once; otherwise it is left alone. */
  take: (dx: number, target: Element) => boolean;
  /** Moved `dx` px since it was taken. */
  move: (dx: number) => void;
  /** Lifted `dx` px along, at `v` px/s. */
  end: (dx: number, v: number) => void;
  /** Stopped by a second finger or the system. */
  cancel: () => void;
};

const noop = () => {};
const hasTouch = () =>
  typeof window === "undefined" || "ontouchstart" in window || (navigator?.maxTouchPoints ?? 0) > 0;

/**
 * One-finger sideways pans inside an element with `touch-action: pan-y`, heard as touch events so
 * each move draws in the frame it arrives in. Once taken, moves are kept from the browser, so iOS
 * neither scrolls nor cancels the touch when it drifts.
 */
export function pan(el: HTMLElement, h: PanHandlers) {
  let press: AbortController | undefined,
    sentinel: AbortController | undefined,
    back: AbortController | undefined,
    taken = false,
    x0 = 0,
    y0 = 0,
    x = 0,
    frame = 0,
    startTarget: Element | null = null;
  const speed = speedometer();
  const arm = () => {
    if (sentinel || !hasTouch()) return;
    sentinel = new AbortController();
    // Browsers let a touch be kept from scrolling only where such a listener stood as it began.
    el.addEventListener("touchmove", noop, { passive: false, signal: sentinel.signal });
  };
  const disarm = () => {
    sentinel?.abort();
    sentinel = undefined;
  };
  /** Re-arms once the finger on `target` lifts, which only `target` hears once a render has taken it off the page. */
  const rearmAfterTouch = (target: EventTarget) => {
    disarm();
    back?.abort();
    back = new AbortController();
    const { signal } = back;
    const restore = () => {
      back?.abort();
      arm();
    };
    target.addEventListener("touchend", restore, { passive: true, signal });
    target.addEventListener("touchcancel", restore, { passive: true, signal });
  };
  const clearFrame = () => {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
  };
  /** Forgets the finger; returns whether it was taken. */
  const stop = () => {
    clearFrame();
    press?.abort();
    press = undefined;
    startTarget = null;
    const was = taken;
    taken = false;
    return was;
  };
  /** The finger has gone, so the sentinel stays armed for the next. */
  const lost = () => {
    if (stop()) h.cancel();
  };
  const drop = () => {
    if (!press) return;
    const target = startTarget!;
    if (stop()) h.cancel();
    // Release the non-passive sentinel for the rest of a rejected vertical scroll so subsequent
    // touchmove frames stay off the main thread, then re-arm once the finger lifts.
    else rearmAfterTouch(target);
  };
  const move = (e: TouchEvent) => {
    if (e.touches.length !== 1) return drop();
    const t = e.touches[0]!;
    x = t.clientX;
    if (!taken) {
      if (!e.cancelable) return drop();
      const dx = Math.abs(x - x0),
        dy = Math.abs(t.clientY - y0);
      if (Math.hypot(dx, dy) < PAN_SLOP) return;
      if (dx < dy * PAN_LEAD || !startTarget || !h.take(x - x0, startTarget)) return drop();
      taken = true;
      // Moves from here, so the page doesn't jump by the slop and velocity reflects the real drag.
      x0 = x;
      speed.reset();
      speed.add(e.timeStamp, x);
      e.preventDefault();
      h.move(0);
      return;
    }
    if (e.cancelable) e.preventDefault();
    speed.add(e.timeStamp, x);
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (taken) h.move(x - x0);
    });
  };
  const end = (e: TouchEvent) => {
    const pending = frame !== 0;
    if (!stop()) return;
    // No click follows a swipe.
    if (e.cancelable) e.preventDefault();
    if (pending) h.move(x - x0);
    h.end(x - x0, speed.at(e.timeStamp));
  };
  el.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return drop();
      lost();
      const start = h.start(e);
      if (!start) return;
      const t = e.touches[0]!;
      x = x0 = t.clientX;
      y0 = t.clientY;
      startTarget = e.target as Element | null;
      speed.reset();
      speed.add(e.timeStamp, x);
      if (start === "caught") taken = true;
      press = new AbortController();
      const { signal } = press;
      // The touched element hears the rest even once a render has taken it off the page.
      const target = e.target!;
      target.addEventListener("touchmove", move as EventListener, { signal, passive: false });
      target.addEventListener("touchend", end as EventListener, { signal, passive: false });
      target.addEventListener("touchcancel", lost, { signal });
    },
    { passive: true },
  );
  arm();
}

const PULL_IGNORE = "input, textarea, select, [contenteditable], [data-no-pull]";

/**
 * Pulls a sheet down from its scrollable body when every scroller under the finger is at its top.
 * Touches while scrolled stay completely native; at top, only a clearly downward drag takes over,
 * starting from zero offset once past slop so the sheet never jumps.
 */
export function pullDown(
  el: HTMLElement,
  h: {
    /** Whether a finger down on `target` may pull; any may without it. */
    from?: (target: Element) => boolean;
    start: () => void;
    move: (d: Drag) => void;
    end: (d: Drag) => void;
    cancel: () => void;
  },
  signal?: AbortSignal,
) {
  let press: AbortController | undefined,
    pulling = false,
    frame = 0,
    x0 = 0,
    y0 = 0;
  const speed = speedometer();
  const d: Drag = { axis: "y", x: 0, y: 0, vx: 0, vy: 0 };
  const atTop = (target: EventTarget | null) => {
    if (el === document.documentElement && scrollY > 0) return false;
    for (let n = target as Element | null; n; n = n === el ? null : n.parentElement)
      if (n.scrollTop > 0) return false;
    return true;
  };
  const clearFrame = () => {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const stop = () => {
    clearFrame();
    press?.abort();
    press = undefined;
    const was = pulling;
    pulling = false;
    return was;
  };
  const cancel = () => {
    if (stop()) h.cancel();
  };
  const move = (e: TouchEvent) => {
    if (e.touches.length !== 1) return cancel();
    const t = e.touches[0]!;
    if (!pulling) {
      if (!e.cancelable) return void stop();
      const dx = t.clientX - x0,
        dy = t.clientY - y0;
      if (Math.hypot(dx, dy) < SLOP) return;
      if (dy <= 0 || dy < Math.abs(dx) * LEAD || !atTop(e.target)) return void stop();
      pulling = true;
      y0 = t.clientY;
      speed.reset();
      speed.add(e.timeStamp, y0);
      h.start();
    }
    if (e.cancelable) e.preventDefault();
    d.y = t.clientY - y0;
    speed.add(e.timeStamp, t.clientY);
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (pulling) h.move(d);
    });
  };
  const end = (e: TouchEvent) => {
    const pending = frame !== 0;
    if (!stop()) return;
    if (e.cancelable) e.preventDefault();
    if (pending) h.move(d);
    d.vy = speed.at(e.timeStamp) / 1000;
    h.end(d);
  };
  el.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return cancel();
      const on = e.target as Element | null;
      if (on?.closest(PULL_IGNORE) || (on && h.from?.(on) === false) || !atTop(on)) return;
      const t = e.touches[0]!;
      x0 = t.clientX;
      y0 = t.clientY;
      Object.assign(d, { x: 0, y: 0, vx: 0, vy: 0 });
      press?.abort();
      press = new AbortController();
      const { signal } = press;
      const target = e.target!;
      target.addEventListener("touchmove", move as EventListener, { signal, passive: false });
      target.addEventListener("touchend", end as EventListener, { signal, passive: false });
      target.addEventListener("touchcancel", cancel, { signal });
    },
    { passive: true, signal },
  );
  // Only arm the non-passive sentinel while scrolled to the top, so scrolled sheets scroll natively on the compositor.
  let sentinel: AbortController | undefined;
  const syncSentinel = () => {
    const atZero = el === document.documentElement ? scrollY <= 0 : el.scrollTop <= 0;
    const need = !signal?.aborted && hasTouch() && atZero;
    if (need === !!sentinel) return;
    if (need) {
      sentinel = new AbortController();
      el.addEventListener("touchmove", noop, { passive: false, signal: sentinel.signal });
    } else {
      sentinel?.abort();
      sentinel = undefined;
    }
  };
  const scrollTarget: EventTarget = el === document.documentElement ? window : el;
  scrollTarget.addEventListener("scroll", syncSentinel, { passive: true, signal });
  signal?.addEventListener("abort", () => {
    stop();
    sentinel?.abort();
    sentinel = undefined;
  });
  syncSentinel();
}

/**
 * Reorders a list by dragging `handle`, by touch or mouse: as the pointer passes over another of
 * the list's items (marked `data-order` with their place) the dragged one takes that place. With
 * `hold`, a touch drags only once held, so a swipe still scrolls. With `follow`, the item follows
 * the pointer instead, marked `data-dragging`, and takes the nearest place once let go: places are
 * measured as the drag starts, and each frame writes only its transform. Arrow keys move it one place.
 */
export function reorder(
  handle: HTMLElement,
  h: {
    at: () => number;
    move: (from: number, to: number) => void;
    hold?: boolean;
    follow?: boolean;
  },
) {
  let x = 0,
    y = 0,
    from = 0,
    to = 0,
    down = 0,
    item: HTMLElement | undefined,
    places: { order: number; x: number; y: number }[] = [];
  const held = () => performance.now() - down >= HOLD_MS;
  const settle = () => {
    if (!item) return;
    item.style.transform = "";
    delete item.dataset.dragging;
    item = undefined;
  };
  // A held touch takes its movement from the browser's scroll.
  if (h.hold)
    handle.addEventListener("touchmove", (e) => held() && e.preventDefault(), { passive: false });
  handle.addEventListener("keydown", (e) => {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
    if (!by || h.at() + by < 0) return;
    e.preventDefault();
    h.move(h.at(), h.at() + by);
  });
  drag(handle, {
    holder: h.follow ? undefined : () => handle.closest("[data-reorder]")!,
    start: (e) => {
      ({ clientX: x, clientY: y } = e);
      from = to = h.at();
      down = h.hold && e.pointerType === "touch" ? performance.now() : -Infinity;
      return true;
    },
    take: () => {
      // A touch that moves before it is held is a scroll, which a later hold leaves be.
      if (!held()) {
        down = Infinity;
        return false;
      }
      if (!h.follow) return true;
      places = [
        ...handle.closest("[data-reorder]")!.querySelectorAll<HTMLElement>("[data-order]"),
      ].map((el) => {
        const r = el.getBoundingClientRect();
        return { order: +el.dataset.order!, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      item = handle.closest<HTMLElement>("[data-order]") ?? handle;
      item.dataset.dragging = "";
      return true;
    },
    move: (d) => {
      if (item) {
        item.style.transform = `translate(${d.x}px, ${d.y}px)`;
        const far = (p: (typeof places)[number]) => Math.hypot(p.x - x - d.x, p.y - y - d.y);
        to = places.reduce((a, b) => (far(b) < far(a) ? b : a)).order;
        return;
      }
      const over = document
        .elementFromPoint(x + d.x, y + d.y)
        ?.closest<HTMLElement>("[data-order]");
      const next =
        over && handle.closest("[data-reorder]")!.contains(over) ? +over.dataset.order! : from;
      if (next !== from) h.move(from, (from = next));
    },
    end: () => {
      if (!item) return;
      settle();
      if (to !== from) h.move(from, to);
    },
    cancel: settle,
  });
}
