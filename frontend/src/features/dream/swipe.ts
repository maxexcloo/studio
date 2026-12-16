import { drag, flung } from "../../lib/drag";
import { reducedMotion } from "../../theme/motion";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, up Like. */
export type Fling = "right" | "left" | "up";

/** The top card and the one behind it, which comes forward as the top one is dragged. */
export type Parts = { card: HTMLElement; next?: HTMLElement };

const FAR = 110;
/** A flung card leaves within these times (ms), at the finger's speed where they allow. */
const LEAVE = { min: 120, max: 260 };

const clamp = (n: number) => Math.min(1, Math.max(0, n));
/** The way a drag leans: its larger offset decides. */
const lean = (x: number, y: number): Fling | "down" =>
  Math.abs(y) > Math.abs(x) ? (y < 0 ? "up" : "down") : x < 0 ? "left" : "right";
const marked = (root: HTMLElement | undefined, attr: "stamp" | "fling") =>
  Object.fromEntries(
    [...(root?.querySelectorAll<HTMLElement>(`[data-${attr}]`) ?? [])].map((s) => [
      s.dataset[attr],
      s,
    ]),
  ) as Partial<Record<Fling, HTMLElement>>;
const stampsOf = (card: HTMLElement) => marked(card, "stamp");
const STYLES = ["transition", "transform", "opacity", "scale", "translate", "will-change"];

/**
 * Drags the top card of `stage`. The card follows the finger freely, with the stamp of the way it
 * leans and the bar's light for it, while the next card comes forward beneath; only transforms and
 * opacity change, once a frame, with no layout read. A far drag or a flick right, left or up
 * commits; down opens the details; anything less settles back through the cards' own transition.
 * The clip's controls keep their presses.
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
    const to = lean(dx, dy);
    // Down only pulls a little: it opens the details rather than moving the card away.
    x = to === "down" ? 0 : dx;
    y = to === "down" ? dy / 3 : dy;
    parts.card.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
    const next = parts.next;
    if (next) {
      const p = to === "down" ? 0 : clamp(Math.hypot(x, y) / (FAR * 1.5));
      next.style.scale = String(0.95 + 0.05 * p);
      next.style.translate = `0 ${10 * (1 - p)}px`;
    }
    for (const way of ["right", "left", "up"] as const) {
      const p = way !== to ? 0 : clamp((way === "up" ? -y : Math.abs(x)) / FAR);
      // Unchanged, as most are on any frame, it writes nothing, leaving only the transforms.
      if (shown[way] === p) continue;
      shown[way] = p;
      const el = stamps[way];
      // The stamp lands: it comes down from larger as the drag nears a verdict.
      if (el) {
        el.style.opacity = String(p);
        if (p > 0 && !reducedMotion.matches) el.style.scale = String(1.4 - 0.4 * p);
      }
      const light = lights[way];
      if (light) light.style.opacity = String(p);
    }
  };
  /** Hands the cards, the stamps and the lights back to their classes, which transition them home. */
  const settle = () => {
    for (const el of [parts?.card, parts?.next, ...Object.values(stamps), ...Object.values(lights)])
      for (const p of STYLES) el?.style.removeProperty(p);
    parts = undefined;
    stamps = {};
    lights = {};
    shown = { right: 0, left: 0, up: 0 };
    x = y = speed = 0;
  };
  /** Takes the cards, stamps and lights from their classes once a press becomes a drag; a tap leaves them be. */
  const grab = () => {
    parts = h.parts();
    if (!parts) return;
    stamps = stampsOf(parts.card);
    lights = marked(h.bar?.(), "fling");
    // Each frame sets them, so their own transitions wait for the settle. Each on its own layer,
    // a frame moves layers rather than repainting the card's media.
    for (const el of [parts.card, parts.next, ...Object.values(stamps), ...Object.values(lights)])
      if (el) {
        el.style.transition = "none";
        el.style.willChange = "transform, opacity, scale, translate";
      }
  };
  drag(stage, {
    start: (e) => !(e.target as Element).closest("[data-no-swipe]") && !!h.parts(),
    move: ({ x, y }) => {
      if (!parts) grab();
      show(x, y);
    },
    end: ({ x, y, vx, vy }) => {
      const to = lean(x, y);
      const across = to === "left" || to === "right";
      speed = Math.abs(across ? vx : vy);
      if (across && flung(x, vx, FAR)) return h.commit(to);
      if (to === "up" && flung(y, vy, FAR)) return h.commit("up");
      if (to === "down" && flung(y, vy, FAR / 2)) h.details();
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
