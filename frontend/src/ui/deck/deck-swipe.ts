import { drag, flung, type Drag } from "../../lib/gestures/drag";
import { motionScale, reducedMotion } from "../../lib/screen/motion";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, down Like. */
export type Fling = "right" | "left" | "down";

/** How far a drag goes before letting go commits it. */
export const FAR = 110;

/** The way a drag leans: its larger offset decides. */
export const lean = (x: number, y: number): Fling | "up" =>
  Math.abs(y) > Math.abs(x) ? (y < 0 ? "up" : "down") : x < 0 ? "left" : "right";

/**
 * What letting go of a drag does: the way it leans decides, and it commits that way once dragged
 * past `FAR` or flicked; up opens the details at half the distance. Anything less springs back.
 */
export function release({ x, y, vx, vy }: Pick<Drag, "x" | "y" | "vx" | "vy">) {
  const to = lean(x, y);
  if (to === "up") return flung(y, vy, FAR / 2) ? "details" : undefined;
  return flung(to === "down" ? y : x, to === "down" ? vy : vx, FAR) ? to : undefined;
}

/** The top card and the one behind it, which comes forward as the top one is dragged. */
type Parts<ID extends string | number> = { id: ID; card: HTMLElement; next?: HTMLElement };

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
const STYLES = ["transition", "transform", "opacity", "scale", "translate"];

/**
 * Drags the top card of `stage`. The card follows the finger freely, with the stamp of the way it
 * leans and the bar's light for it, while the next card comes forward beneath; only transforms and
 * opacity change, once a frame, with no layout read. A far drag or a flick right, left or down
 * commits; up opens the details; anything less settles back through the cards' own transition.
 * The clip's controls keep their presses.
 */
export function swipe<ID extends string | number>(
  stage: HTMLElement,
  h: {
    parts: () => Parts<ID> | undefined;
    element?: (id: ID) => HTMLElement | undefined;
    /** A swipe committed toward `to` on the card `id` it grabbed. */
    commit: (to: Fling, id: ID) => void;
    details: () => void;
    /** Called as a drag takes the cards and as it hands them back. */
    dragging: (on: boolean) => void;
    /** The bar whose `data-fling` lights show with their stamp. */
    bar?: () => HTMLElement | undefined;
    /**
     * Swiping is paused, as while an original or a viewer covers the card: a drag that is ever locked
     * moves nothing, judges nothing and opens nothing, though its click is swallowed as any drag's is.
     */
    locked?: () => boolean;
  },
) {
  let parts: Parts<ID> | undefined,
    stamps: Partial<Record<Fling, HTMLElement>> = {},
    lights: Partial<Record<Fling, HTMLElement>> = {},
    // Each verdict's stamp and light start hidden by their classes.
    shown: Record<Fling, number> = { right: 0, left: 0, down: 0 },
    x = 0,
    y = 0,
    speed = 0,
    // Whether this drag was locked at any time.
    barred = false;
  const isBarred = () => (barred ||= !!h.locked?.());
  const show = (dx: number, dy: number) => {
    if (!parts) return;
    const to = lean(dx, dy);
    // Up only pulls a little: it opens the details rather than moving the card away.
    x = to === "up" ? 0 : dx;
    y = to === "up" ? dy / 3 : dy;
    parts.card.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x / 24}deg)`;
    const next = parts.next;
    if (next) {
      const p = to === "up" ? 0 : clamp(Math.hypot(x, y) / (FAR * 1.5));
      next.style.scale = String(0.95 + 0.05 * p);
      next.style.translate = `0 ${10 * (1 - p)}px`;
    }
    for (const way of ["right", "left", "down"] as const) {
      const p = way !== to ? 0 : clamp((way === "down" ? y : Math.abs(x)) / FAR);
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
    if (parts) h.dragging(false);
    parts = undefined;
    stamps = {};
    lights = {};
    shown = { right: 0, left: 0, down: 0 };
    x = y = speed = 0;
  };
  /** Takes the cards, stamps and lights from their classes once a press becomes a drag; a tap leaves them be. */
  const grab = () => {
    parts = h.parts();
    if (!parts) return;
    h.dragging(true);
    stamps = stampsOf(parts.card);
    lights = marked(h.bar?.(), "fling");
    // Each frame sets them, so their own transitions wait for the settle.
    for (const el of [parts.card, parts.next, ...Object.values(stamps), ...Object.values(lights)])
      if (el) el.style.transition = "none";
  };
  drag(stage, {
    start: (e) => {
      barred = !!h.locked?.();
      return !(e.target as Element).closest("[data-no-swipe], [data-page-swipe]") && !!h.parts();
    },
    move: ({ x, y }) => {
      if (isBarred()) return settle();
      if (!parts) grab();
      show(x, y);
    },
    end: (d) => {
      if (isBarred()) return settle();
      const to = release(d);
      speed = Math.abs(to === "left" || to === "right" ? d.vx : d.vy);
      if (to && to !== "details" && parts) return h.commit(to, parts.id);
      if (to === "details") h.details();
      settle();
    },
    cancel: settle,
  });
  return {
    settle,
    /**
     * Sends the judged card off the way it was judged, from wherever a drag left it, without
     * disturbing an overlapping drag on the next card; resolves once it has gone.
     */
    fly(to: Fling, targetId?: ID): Promise<void> {
      const fromDrag = parts && (targetId === undefined || parts.id === targetId);
      const card = fromDrag
        ? parts!.card
        : ((targetId !== undefined ? h.element?.(targetId) : undefined) ?? h.parts()?.card);
      const [fx, fy, fast] = fromDrag ? [x, y, speed] : [0, 0, 0];
      const start = `translate3d(${fx}px, ${fy}px, 0) rotate(${fx / 24}deg)`;
      const cardStamps = card ? stampsOf(card) : {};
      // Settle the next card and bar lights (and drag state if this was the dragged card) without
      // stripping the flying card's transform before WAAPI takes over, preventing a 1-frame snap.
      if (fromDrag) {
        const nextEl = parts?.next;
        for (const el of Object.values(lights)) for (const p of STYLES) el?.style.removeProperty(p);
        for (const [way, el] of Object.entries(cardStamps))
          if (way !== to) for (const p of STYLES) el?.style.removeProperty(p);
        // Clear the promoted next card's drag overrides after onJudge promotes it to top so it
        // never snaps back down to scale-95 for a frame.
        if (nextEl) {
          queueMicrotask(() => {
            for (const p of STYLES) nextEl.style.removeProperty(p);
          });
        }
        h.dragging(false);
        parts = undefined;
        stamps = {};
        lights = {};
        shown = { right: 0, left: 0, down: 0 };
        x = y = speed = 0;
      }
      if (!card || reducedMotion.matches) {
        if (card) for (const p of STYLES) card.style.removeProperty(p);
        return Promise.resolve();
      }
      const s = cardStamps[to];
      if (s) {
        s.style.transition = "none";
        s.style.opacity = "1";
        s.style.scale = "1";
      }
      const down = to === "down";
      const ex = down ? fx : (to === "right" ? 1 : -1) * innerWidth;
      const ey = down ? innerHeight : fy;
      const left = down ? Math.abs(ey - fy) : Math.abs(ex - fx);
      const flight = fast ? Math.min(LEAVE.max, Math.max(LEAVE.min, left / fast)) : LEAVE.max;
      // At the speed Animations sets, as every animation is.
      const duration = flight * motionScale();
      card.style.transition = "none";
      const anim = card.animate(
        {
          transform: [
            start,
            `translate3d(${ex}px, ${ey}px, 0) rotate(${down ? fx / 24 : ex / 24}deg)`,
          ],
          opacity: [1, 0],
        },
        // Ease-in, so the card speeds away; the theme has no ease-in token to read.
        { duration, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
      );
      card.style.removeProperty("transform");
      return anim.finished.then(
        () => {
          for (const p of STYLES) card.style.removeProperty(p);
          if (s) for (const p of STYLES) s.style.removeProperty(p);
        },
        () => {
          for (const p of STYLES) card.style.removeProperty(p);
          if (s) for (const p of STYLES) s.style.removeProperty(p);
        },
      );
    },
  };
}
