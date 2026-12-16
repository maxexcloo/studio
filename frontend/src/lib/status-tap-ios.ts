import { tops } from "./status-tap";
import { scrollTop } from "./taps";

/**
 * iOS sends a status-bar tap only to the document's own scroll, and Studio scrolls inside its
 * pages, so on iOS the document is 1 px taller than the screen and parked 1 px down: the tap
 * scrolls it to 0, which scrolls the top scroller instead, and it parks again. A finger on the
 * screen, the keyboard or the viewer leave it alone.
 */
export function statusTapToTop() {
  document.documentElement.dataset.statusTap = "";
  let touches = 0,
    lifted = 0;
  // The keyboard shrinks the visual viewport; a field merely focused, as Chat's box is, does not.
  const typing = () => {
    const vv = window.visualViewport!;
    return innerHeight - vv.height - vv.offsetTop > 100;
  };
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
      const top = !typing() && !document.querySelector(".pswp");
      // Parks before the smooth scroll starts, since scrolling the document stops it.
      requestAnimationFrame(() => {
        park();
        if (top) scrollTop(tops.at(-1)?.());
      });
    },
    { passive: true },
  );
  // Parks again once the keyboard closes.
  window.visualViewport!.addEventListener("resize", park, { passive: true });
  park();
}
