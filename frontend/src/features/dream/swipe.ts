import { drag, flung } from "../../lib/drag";
import { reducedMotion } from "../../theme/motion";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, up Like. */
export type Fling = "right" | "left" | "up";

/** The top card's element. */
export type Parts = { card: HTMLElement };

const FAR = 110;
/** A flung card leaves within these times (ms), at the finger's speed where they allow. */
const LEAVE = { min: 120, max: 260 };

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const marked = (root: HTMLElement | undefined, attr: "stamp" | "fling") =>
  Object.fromEntries(
    [...(root?.querySelectorAll<HTMLElement>(`[data-${attr}]`) ?? [])].map((s) => [
      s.dataset[attr],
      s,
    ]),
  ) as Partial<Record<Fling, HTMLElement>>;
const stampsOf = (card: HTMLElement) => marked(card, "stamp");

/**
 * Drags the top card of `stage`. The card follows the finger with the stamp it would give and the
 * bar's light for it; only transforms and opacity change, once a frame, with no layout read. A far
 * drag or a flick right, left or up commits; down opens the details; anything less settles back
 * through the cards' own transition. The clip's controls keep their presses.
 */
export function swipe(
  stage: HTMLElement,
  h: {
    parts: () => Parts | undefined;
    commit: (to: Fling) => void;
    details: () => void;
    /** The bar whose `data-fling` lights show with their stamp. */
    bar?: () => HTMLElement | undefined;
  },
) {
  let parts: Parts | undefined,
    stamps: Partial<Record<Fling, HTMLElement>> = {},
    lights: Partial<Record<Fling, HTMLElement>> = {},
    // Each verdict's stamp and light start hidden by their classes.
    shown: Record<Fling, number> = { right: 0, left: 0, up: 0 },
    x = 0,
    y = 0,
    speed = 0;
  const show = (dx: number, dy: number) => {
    if (!parts) return;
    x = dx;
    y = dy;
    parts.card.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
    for (const [to, amount] of [
      ["right", x / FAR],
      ["left", -x / FAR],
      ["up", -y / FAR],
    ] as const) {
      const p = clamp(amount);
      // Unchanged, as every one is on a drag down, it writes nothing, leaving only the transform.
      if (shown[to] === p) continue;
      shown[to] = p;
      const el = stamps[to];
      // The stamp lands: it comes down from larger as the drag nears a verdict.
      if (el) {
        el.style.opacity = String(p);
        if (p > 0 && !reducedMotion.matches) el.style.scale = String(1.4 - 0.4 * p);
      }
      const light = lights[to];
      if (light) light.style.opacity = String(p);
    }
  };
  /** Hands the card, its stamps and the lights back to their classes, which transition them home. */
  const settle = () => {
    const card = parts?.card;
    if (card) for (const p of ["transition", "transform", "opacity"]) card.style.removeProperty(p);
    for (const el of [...Object.values(stamps), ...Object.values(lights)])
      for (const p of ["transition", "opacity", "scale"]) el.style.removeProperty(p);
    parts = undefined;
    stamps = {};
    lights = {};
    shown = { right: 0, left: 0, up: 0 };
    x = y = speed = 0;
  };
  drag(stage, {
    start: (e) => {
      if ((e.target as Element).closest("[data-no-swipe]")) return false;
      parts = h.parts();
      if (!parts) return false;
      stamps = stampsOf(parts.card);
      lights = marked(h.bar?.(), "fling");
      // Each frame sets them, so their own transitions wait for the settle.
      for (const el of [parts.card, ...Object.values(stamps), ...Object.values(lights)])
        el.style.transition = "none";
      return true;
    },
    // Down only pulls a little: it opens the details rather than moving the card away.
    move: ({ axis, x, y }) => (axis === "x" ? show(x, 0) : show(0, y < 0 ? y : y / 3)),
    end: ({ axis, x, y, vx, vy }) => {
      speed = Math.abs(axis === "x" ? vx : vy);
      if (axis === "x" && flung(x, vx, FAR)) return h.commit(x > 0 ? "right" : "left");
      if (axis === "y" && y < 0 && flung(y, vy, FAR)) return h.commit("up");
      if (axis === "y" && y > 0 && flung(y, vy, FAR / 2)) h.details();
      settle();
    },
    cancel: settle,
  });
  return {
    settle,
    /**
     * Sends the top card off the way it was judged, from wherever a drag left it, and lets the
     * next card take its place; resolves once it has gone.
     */
    fly(to: Fling): Promise<void> {
      const from = parts ?? h.parts();
      const card = from?.card;
      const start = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
      const [fx, fy, fast] = [x, y, speed];
      parts = from;
      settle();
      if (!card || reducedMotion.matches) return Promise.resolve();
      const s = stampsOf(card)[to];
      if (s) {
        s.style.opacity = "1";
        s.style.scale = "1";
      }
      const up = to === "up";
      const ex = up ? fx : (to === "right" ? 1 : -1) * innerWidth;
      const ey = up ? -innerHeight : fy;
      const left = up ? Math.abs(ey - fy) : Math.abs(ex - fx);
      const duration = fast ? Math.min(LEAVE.max, Math.max(LEAVE.min, left / fast)) : LEAVE.max;
      card.style.transition = "none";
      return card
        .animate(
          {
            transform: [
              start,
              `translate3d(${ex}px, ${ey}px, 0) rotate(${up ? fx / 24 : ex / 24}deg)`,
            ],
            opacity: [1, 0],
          },
          { duration, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
        )
        .finished.then(
          () => {},
          () => {},
        );
    },
  };
}
