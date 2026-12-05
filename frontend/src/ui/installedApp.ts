const standalone = matchMedia("(display-mode: standalone)").matches;
/** iOS's installed app, which has no browser chrome or system Back. */
export const iosStandalone =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  (standalone &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)));
if (standalone || iosStandalone) document.documentElement.dataset.standalone = "";

/** Keeps iOS history gestures from taking over Studio's swipes, preserving native control touches. */
export function suppressEdgeSwipes() {
  document.addEventListener(
    "touchstart",
    (event) => {
      if (!event.cancelable || event.touches.length !== 1) return;
      const edge = 20;
      const start = event.touches[0];
      const { clientX } = start;
      if (clientX > edge && clientX < window.innerWidth - edge) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (
        target.closest("input, textarea, select, label") ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return;
      const zoomSurface =
        target.closest("[data-zoom-mode]") && !target.closest("[data-zoom-controls]");
      if (!zoomSurface && (iosStandalone || target.closest("a, button"))) {
        // Leave taps and vertical scrolls alone where the browser has no history entry to reveal.
        const edgeGesture = new AbortController();
        const { signal } = edgeGesture;
        const finish = () => edgeGesture.abort();
        document.addEventListener("touchend", finish, { capture: true, signal });
        document.addEventListener("touchcancel", finish, { capture: true, signal });
        document.addEventListener(
          "touchmove",
          (move) => {
            const touch = move.touches[0];
            if (move.touches.length !== 1 || touch.identifier !== start.identifier) {
              finish();
              return;
            }
            const inward = (touch.clientX - clientX) * (clientX <= edge ? 1 : -1);
            const vertical = Math.abs(touch.clientY - start.clientY);
            if (vertical >= 8 && vertical >= inward) finish();
            else if (inward >= 8 && move.cancelable) move.preventDefault();
          },
          { capture: true, passive: false, signal },
        );
        return;
      }
      event.preventDefault();
    },
    { capture: true, passive: false },
  );
}
