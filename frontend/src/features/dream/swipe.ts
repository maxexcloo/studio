import { drag, flung } from "../../lib/drag";
import { reducedMotion } from "../../theme/motion";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, up Like. */
export type Fling = "right" | "left" | "up";

/** The top card's element and the card behind it, which the drag reveals. */
export type Parts = { card: HTMLElement; next?: HTMLElement };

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

/** How a bar button lights as its stamp lands, by how far (0–1) the drag has gone. */
const LIGHT: Record<Fling, (p: number) => [string, string]> = {
  up: (p) => ["background-color", `color-mix(in oklab, var(--brand) ${p * 100}%, transparent)`],
  left: (p) => ["background-color", `color-mix(in oklab, var(--danger) ${p * 25}%, transparent)`],
  right: (p) => [
    "box-shadow",
    `0 0 0 ${p * 3}px color-mix(in oklab, var(--accent) 40%, transparent)`,
  ],
};
/** Lights follow the finger through a short fade, so a stamp never steps on or flickers off. */
const FADE = "background-color var(--duration-fast) linear, box-shadow var(--duration-fast) linear";

/**
 * Drags the top card of `stage`. The card follows the finger with the stamp it would give and
 * brings the next card forward; only transforms and opacity change, once a frame, with no layout
 * read. A far drag or a flick right, left or up commits; down opens the details; anything less
 * settles back through the cards' own transition. The clip's controls keep their presses.
 */
export function swipe(
  stage: HTMLElement,
  h: {
    parts: () => Parts | undefined;
    commit: (to: Fling) => void;
    details: () => void;
    /** The bar whose `data-fling` buttons light with their stamp. */
    bar?: () => HTMLElement | undefined;
  },
) {
  let parts: Parts | undefined,
    stamps: Partial<Record<Fling, HTMLElement>> = {},
    lights: Partial<Record<Fling, HTMLElement>> = {},
    x = 0,
    y = 0,
    speed = 0;
  const show = (dx: number, dy: number) => {
    if (!parts) return;
    x = dx;
    y = dy;
    const { card, next } = parts;
    card.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
    for (const [to, amount] of [
      ["right", x / FAR],
      ["left", -x / FAR],
      ["up", -y / FAR],
    ] as const) {
      const p = clamp(amount);
      const el = stamps[to];
      // The stamp lands: it comes down from larger as the drag nears a verdict.
      if (el) {
        el.style.opacity = String(p);
        if (!reducedMotion.matches) el.style.scale = String(1.4 - 0.4 * p);
      }
      const light = lights[to];
      if (light) light.style.setProperty(...LIGHT[to](p));
    }
    if (!next) return;
    const p = clamp(Math.hypot(x, Math.min(y, 0)) / (FAR * 2));
    next.style.translate = `0 ${10 * (1 - p)}px`;
    next.style.scale = String(0.95 + 0.05 * p);
    next.style.opacity = String(0.5 + 0.5 * p);
  };
  /** Hands both cards back to their classes, which transition them home. */
  const settle = () => {
    for (const el of [parts?.card, parts?.next]) {
      if (!el) continue;
      for (const p of ["transition", "transform", "translate", "scale", "opacity"])
        el.style.removeProperty(p);
    }
    for (const s of Object.values(stamps)) {
      s.style.removeProperty("opacity");
      s.style.removeProperty("scale");
    }
    for (const [to, el] of Object.entries(lights)) {
      el.style.removeProperty(LIGHT[to as Fling](0)[0]);
      el.addEventListener("transitionend", () => el.style.removeProperty("transition"), {
        once: true,
      });
    }
    parts = undefined;
    stamps = {};
    lights = {};
    x = y = speed = 0;
  };
  drag(stage, {
    start: (e) => {
      if ((e.target as Element).closest("[data-no-swipe]")) return false;
      parts = h.parts();
      if (!parts) return false;
      stamps = stampsOf(parts.card);
      lights = marked(h.bar?.(), "fling");
      for (const el of Object.values(lights)) el.style.transition = FADE;
      parts.card.style.transition = "none";
      if (parts.next) parts.next.style.transition = "none";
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
     * next card take its place; resolves once it has gone. A picked winner leaves unstamped.
     */
    fly(to: Fling, stamp = true): Promise<void> {
      const from = parts ?? h.parts();
      const card = from?.card;
      const start = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
      const [fx, fy, fast] = [x, y, speed];
      parts = from;
      settle();
      if (!card || reducedMotion.matches) return Promise.resolve();
      const s = stamp && stampsOf(card)[to];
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
