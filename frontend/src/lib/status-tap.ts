import { scrollTop } from "./taps";
import { ios } from "./viewport";

/** What a status-bar tap scrolls to the top: the page's scroller, then each open layer's. */
const tops: (() => HTMLElement | undefined)[] = [];

/** Lets a status-bar tap scroll this to the top while its owner shows. */
export function scrollsOnStatusTap(scroller: () => HTMLElement | undefined) {
  tops.push(scroller);
  return () => void tops.splice(tops.indexOf(scroller), 1);
}

/**
 * iOS sends a status-bar tap only to the document's own scroll, and Studio scrolls inside its
 * pages, so on iOS the document is 1 px taller than the screen and parked 1 px down: the tap
 * scrolls it to 0, which scrolls the top scroller instead, and it parks again. A finger on the
 * screen, typing or the viewer leave it alone.
 */
export function statusTapToTop() {
  if (!ios) return;
  document.documentElement.dataset.statusTap = "";
  let touches = 0,
    lifted = 0;
  const typing = () =>
    !!document.activeElement?.matches("input, textarea, select, [contenteditable='true']");
  const park = () => {
    if (!touches && !typing() && scrollY !== 1) scrollTo(0, 1);
  };
  const touch = (e: TouchEvent) => {
    touches = e.touches.length;
    if (!touches) {
      lifted = performance.now();
      park();
    }
  };
  for (const type of ["touchstart", "touchend", "touchcancel"] as const)
    addEventListener(type, touch, { capture: true, passive: true });
  addEventListener(
    "scroll",
    () => {
      // A drag's last momentum can reach 0 just after the finger lifts.
      if (scrollY > 0 || touches || performance.now() - lifted < 500) return;
      if (!typing() && !document.querySelector(".pswp")) scrollTop(tops.at(-1)?.());
      requestAnimationFrame(park);
    },
    { passive: true },
  );
  addEventListener("focusout", () => requestAnimationFrame(park));
  park();
}
