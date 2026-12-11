import { animate } from "motion";

import { reducedMotion, SPRING } from "../../theme/motion";

const FAR = 120;

/**
 * Horizontal drags on the top card. Stamps fade in with distance; a far or quick flick commits
 * (right Accept, left Dislike), anything less springs back. Vertical drags and the take strip are left alone.
 */
export function swipe(
  card: HTMLElement,
  stamps: { accept: HTMLElement; dislike: HTMLElement },
  commit: (dir: 1 | -1) => void,
  pull?: (up: boolean) => void,
) {
  let x0 = 0,
    y0 = 0,
    t0 = 0,
    dx = 0,
    dy = 0,
    state: "idle" | "pending" | "dragging" | "pulling" = "idle";
  const show = (x: number) => {
    card.style.transform = `translateX(${x}px) rotate(${x / 24}deg)`;
    stamps.accept.style.opacity = String(Math.min(1, Math.max(0, x / FAR)));
    stamps.dislike.style.opacity = String(Math.min(1, Math.max(0, -x / FAR)));
  };
  card.addEventListener("pointerdown", (e) => {
    if (e.button || (e.target as Element).closest("[data-take], button")) return;
    x0 = e.clientX;
    y0 = e.clientY;
    t0 = performance.now();
    dx = dy = 0;
    state = "pending";
  });
  card.addEventListener("pointermove", (e) => {
    if (state === "idle") return;
    const mx = e.clientX - x0,
      my = e.clientY - y0;
    if (state === "pending") {
      if (Math.hypot(mx, my) < 8) return;
      state = Math.abs(my) > Math.abs(mx) ? "pulling" : "dragging";
      card.setPointerCapture(e.pointerId);
    }
    if (state === "pulling") return void (dy = my);
    show((dx = mx));
  });
  const end = () => {
    if (state === "idle" || state === "pending") return void (state = "idle");
    const pulled = state === "pulling";
    state = "idle";
    // The click that ends a drag shouldn't also tap the image.
    const swallow = (e: Event) => e.stopPropagation();
    card.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => card.removeEventListener("click", swallow, { capture: true }));
    if (pulled) return Math.abs(dy) > 60 ? pull?.(dy < 0) : undefined;
    const quick = Math.abs(dx) > 40 && Math.abs(dx) / (performance.now() - t0) > 0.6;
    if (Math.abs(dx) > FAR || quick) return commit(dx > 0 ? 1 : -1);
    const from = dx;
    if (reducedMotion.matches) return show(0);
    void animate(0, 1, { ...SPRING, onUpdate: (p) => show(from * (1 - p)) });
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
}

/**
 * Sends the top card off the side it was judged towards, from wherever a drag left it. It stays
 * gone until the deck cancels the animation: Motion would write the end state onto the card once
 * its finish event ran, which WebKit runs after the deck has already reset the card for the next one.
 */
export async function flyOut(card: HTMLElement, dir: 1 | -1) {
  if (reducedMotion.matches) return;
  const x = new DOMMatrix(getComputedStyle(card).transform).m41;
  await card.animate(
    {
      transform: [
        `translateX(${x}px) rotate(${x / 24}deg)`,
        `translateX(${dir * innerWidth}px) rotate(${dir * 12}deg)`,
      ],
      opacity: [1, 0],
    },
    { duration: 280, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
  ).finished;
}
