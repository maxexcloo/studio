import { scrollTop } from "../gestures/taps";
import { tops } from "./status-tap";

/**
 * iOS sends a status-bar tap only to the document's own scroll, and Studio scrolls inside its
 * pages, so on iOS the document is 1 px taller than the screen and parked 1 px down: the tap
 * scrolls it to 0, which scrolls the top scroller instead, and it parks again. A finger on the
 * screen, the keyboard or the viewer leave it alone.
 */
export function statusTapToTop() {
  document.documentElement.dataset.statusTap = "";
  let touches = 0,
    lifted = -Infinity;
  // The keyboard shrinks the visual viewport; a field merely focused, as Chat's box is, does not.
  const typing = () => {
    const vv = window.visualViewport!;
    return innerHeight - vv.height - vv.offsetTop > 100;
  };
  // A page scrolling with the window gets the tap natively, so the document stays where it is.
  const owned = () => "scroll" in document.documentElement.dataset;
  const park = () => {
    if (!owned() && !touches && !typing() && scrollY !== 1) scrollTo(0, 1);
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
      if (owned() || scrollY > 0 || touches || performance.now() - lifted < 500) return;
      // Instantly, as parking the document stops a smooth scroll in Chromium and WebKit.
      if (!typing() && !document.querySelector(".pswp")) scrollTop(tops.at(-1)?.(), false);
      requestAnimationFrame(park);
    },
    { passive: true },
  );
  // Parks again once the keyboard closes, and after WebKit lays out the 1 px body height.
  window.visualViewport!.addEventListener("resize", park, { passive: true });
  park();
  requestAnimationFrame(park);
}
