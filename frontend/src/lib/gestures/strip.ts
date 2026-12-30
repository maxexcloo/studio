import { motionScale, reducedMotion } from "../screen/motion";

/** A spring of unit mass, underdamped so it passes its target a little before it rests. */
export type Spring = { stiffness: number; damping: number };
/** A place in px and its speed in px/s. */
export type Motion = { x: number; v: number };

/** Turns a page: crisp, fluid, with a hint of settle. */
export const TURN: Spring = { stiffness: 440, damping: 36 };
/** Brings a page back from a drag let go early, or past an end. */
export const RETURN: Spring = { stiffness: 500, damping: 32 };

/** How readily a scroller's end gives, as UIScrollView's. */
const GIVE = 0.55;

/** Where a spring let go at `from` is after `t` seconds, solved exactly rather than stepped. */
export function springAt(from: Motion, to: number, s: Spring, t: number): Motion {
  const decay = s.damping / 2,
    w = Math.sqrt(s.stiffness - decay * decay),
    a = from.x - to,
    b = (from.v + decay * a) / w,
    fade = Math.exp(-decay * t),
    cos = Math.cos(w * t),
    sin = Math.sin(w * t);
  return {
    x: to + fade * (a * cos + b * sin),
    v: fade * ((b * w - decay * a) * cos - (a * w + decay * b) * sin),
  };
}

/** The same spring taking `scale` times as long, for Animations set to Fast. */
export const paced = (s: Spring, scale: number): Spring => ({
  stiffness: s.stiffness / scale ** 2,
  damping: s.damping / scale,
});

/** Whether a spring has come to rest, to the eye. */
export const rested = (m: Motion, to: number) => Math.abs(m.x - to) < 1 && Math.abs(m.v) < 35;

/** How far a page shows past an end when pulled `x` px, giving ever less. */
export const band = (x: number, width: number) => (x * GIVE * width) / (width + GIVE * Math.abs(x));
/** The pull that shows as `y` px past an end: `band` undone, so a page caught there doesn't jump. */
export const unband = (y: number, width: number) => (y * width) / (GIVE * (width - Math.abs(y)));
/** How much of the finger's speed a page pulled `x` px past an end moves at. */
export const bandSpeed = (x: number, width: number) =>
  (GIVE * width * width) / (width + GIVE * Math.abs(x)) ** 2;

/** The space between two pages in px, as a paged UIScrollView's gutter. */
const GAP = 16;
/** Release speed in px/s that counts as a flick. */
const FLICK = 240;
/** The least a flick travels, in px. */
const TRAVEL = 14;

/**
 * The page a finger let go at: `at` is how many pages along the strip it stands, `base` the page it
 * was nearest when grabbed, `dx` how far it was dragged and `v` its speed. A flick turns one page its
 * way, a flick back returns, and a slow drag turns past 28% of the way.
 */
export function landing(at: number, base: number, dx: number, v: number) {
  if (Math.abs(v) > FLICK) {
    const way = -Math.sign(v);
    if (Math.sign(v) !== Math.sign(dx)) return way > 0 ? Math.ceil(at) : Math.floor(at);
    if (Math.abs(dx) > TRAVEL) return base + way;
  }
  const along = at - base;
  return Math.abs(along) > 1 / 3 && Math.sign(along) === -Math.sign(dx)
    ? base + Math.sign(along)
    : base;
}

/**
 * The motion of a row of pages beneath a finger. Page 0 is the one shown at rest and page `i` sits
 * at `x + i * step`; `place` draws each change and `rest` runs once page `i` has come to rest.
 */
export function strip(h: { place: (x: number) => void; rest: (i: number) => void }) {
  let now: Motion = { x: 0, v: 0 },
    step = 1,
    first = 0,
    last = 0,
    frame = 0,
    base = 0,
    pulled = 0,
    goal = 0,
    goalX = 0;
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  /** The nearest place within the ends to `x`. */
  const inside = (x: number) => clamp(x, -last * step, -first * step);
  const halt = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const finish = () => {
    halt();
    now = { x: goalX, v: 0 };
    h.place(goalX);
    h.rest(goal);
  };
  /** Springs page `i` into place from wherever the pages are, at the speed they have. */
  const to = (i: number, spring: Spring) => {
    halt();
    goal = i;
    goalX = i ? -i * step : 0;
    if (reducedMotion.matches) return finish();
    const from = now,
      s = paced(spring, motionScale());
    let began: number | undefined;
    const tick = (time: number) => {
      // Its first frame is one frame on however late it comes, as after mounting a page, so none is skipped.
      began ??= time - 1000 / 60;
      now = springAt(from, goalX, s, (time - began) / 1000);
      if (rested(now, goalX)) return finish();
      frame = requestAnimationFrame(tick);
      h.place(now.x);
    };
    frame = requestAnimationFrame(tick);
  };
  return {
    /** Whether the pages are springing into place. */
    get moving() {
      return frame !== 0;
    },
    /** Whether the active spring is already visually settled so a tap should pass through. */
    get nearRest() {
      return frame !== 0 && Math.abs(now.x - goalX) < 16 && Math.abs(now.v) < 180;
    },
    /** Finishes an in-flight settle immediately. */
    landNow: () => {
      if (frame !== 0) finish();
    },
    get now() {
      return now;
    },
    /** Lays the strip out: pages `first` to `last`, a step apart, at `at`. */
    set(width: number, from: number, till: number, at: Motion = { x: 0, v: 0 }) {
      halt();
      [step, first, last, now] = [width + GAP, from, till, at];
      return step;
    },
    /** Takes hold of the pages where they are, mid-slide or not. */
    grab() {
      halt();
      base = clamp(Math.round(-now.x / step), first, last);
      const edge = inside(now.x);
      pulled = edge + unband(now.x - edge, step);
    },
    drag(dx: number) {
      const edge = inside(pulled + dx);
      now = { x: edge + band(pulled + dx - edge, step), v: 0 };
      h.place(now.x);
    },
    release(dx: number, v: number) {
      const past = pulled + dx - inside(pulled + dx);
      now.v = past ? v * bandSpeed(past, step) : v;
      const i = clamp(landing(-now.x / step, base, dx, v), first, last);
      to(i, i === base ? RETURN : TURN);
    },
    /** Slides page `i` into place. */
    turn: (i: number) => to(i, TURN),
    stop: halt,
  };
}
