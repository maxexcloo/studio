import { animate } from "motion";

import { drag, flung } from "../../lib/drag";
import { reducedMotion, SPRING } from "../../theme/motion";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, up Like. */
export type Fling = "right" | "left" | "up";
export type Stamps = Record<Fling, HTMLElement>;

const FAR = 110;

/**
 * Drags on the top card, which follows the finger with the stamp it would give. A far drag or a
 * flick right, left or up commits; down opens the details; anything less springs back. Buttons
 * and the take strip keep their own presses.
 */
export function swipe(
  card: HTMLElement,
  stamps: Stamps,
  commit: (to: Fling) => void,
  details: () => void,
) {
  let settling: { stop: () => void } | undefined;
  const show = (x: number, y: number) => {
    card.style.transform = `translate(${x}px, ${y}px) rotate(${x / 24}deg)`;
    stamps.right.style.opacity = String(Math.min(1, Math.max(0, x / FAR)));
    stamps.left.style.opacity = String(Math.min(1, Math.max(0, -x / FAR)));
    stamps.up.style.opacity = String(Math.min(1, Math.max(0, -y / FAR)));
  };
  const back = (x: number, y: number) => {
    if (reducedMotion.matches) return show(0, 0);
    settling = animate(1, 0, { ...SPRING, onUpdate: (p) => show(x * p, y * p) });
  };
  drag(card, {
    start: (e) => {
      if ((e.target as Element).closest("[data-take], button")) return false;
      settling?.stop();
      return true;
    },
    // Down only pulls a little: it opens the details rather than moving the card away.
    move: ({ axis, x, y }) => (axis === "x" ? show(x, 0) : show(0, y < 0 ? y : y / 3)),
    end: ({ axis, x, y, vx, vy }) => {
      if (axis === "x" && flung(x, vx, FAR)) return commit(x > 0 ? "right" : "left");
      if (axis === "y" && y < 0 && flung(y, vy, FAR)) return commit("up");
      if (axis === "y" && y > 0 && flung(y, vy, FAR / 2)) details();
      back(axis === "x" ? x : 0, axis === "y" ? (y < 0 ? y : y / 3) : 0);
    },
    cancel: () => {
      const m = new DOMMatrix(getComputedStyle(card).transform);
      back(m.m41, m.m42);
    },
  });
}

/**
 * Sends the top card off the way it was judged, from wherever a drag left it. It stays gone until
 * the deck cancels the animation: Motion would write the end state onto the card once its finish
 * event ran, which WebKit runs after the deck has already reset the card for the next one.
 */
export async function flyOut(card: HTMLElement, to: Fling) {
  if (reducedMotion.matches) return;
  const m = new DOMMatrix(getComputedStyle(card).transform),
    x = m.m41,
    y = m.m42;
  const end =
    to === "up"
      ? `translate(${x}px, ${-innerHeight}px) rotate(${x / 24}deg)`
      : `translate(${to === "right" ? innerWidth : -innerWidth}px, ${y}px) rotate(${to === "right" ? 12 : -12}deg)`;
  await card.animate(
    { transform: [`translate(${x}px, ${y}px) rotate(${x / 24}deg)`, end], opacity: [1, 0] },
    { duration: 280, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
  ).finished;
}
