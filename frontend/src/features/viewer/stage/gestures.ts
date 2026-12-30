import type PhotoSwipe from "photoswipe";

import { doubleTapper, TAP_SLOP } from "../../../lib/gestures/taps";

type Handlers = {
  /** `onMedia` is false when the tap landed beside the image or video. */
  onTap: (onMedia: boolean) => void;
  onDoubleTap: (x: number, y: number) => void;
  /** A vertical swipe at fit zoom. */
  onSwipe: (up: boolean) => void;
  /** Whether a downward drag should be kept from closing the viewer. */
  onVerticalDrag: () => boolean;
};

/**
 * Taps and vertical swipes on a PhotoSwipe whose own tap actions are off: a tap fires at once
 * (a double tap follows it), and upward drags never close the viewer.
 */
export function viewerGestures(pswp: PhotoSwipe, handlers: Handlers) {
  const isDouble = doubleTapper();
  let sx = 0,
    sy = 0,
    cy = 0,
    start = 0;
  const fit = () =>
    !pswp.currSlide || pswp.currSlide.currZoomLevel <= pswp.currSlide.zoomLevels.fit;
  pswp.on("pointerDown", ({ originalEvent: e }) => {
    sx = e.clientX;
    sy = cy = e.clientY;
    start = performance.now();
  });
  pswp.on("pointerMove", ({ originalEvent: e }) => {
    cy = e.clientY;
  });
  pswp.on("verticalDrag", (e) => {
    if (cy < sy || handlers.onVerticalDrag()) e.preventDefault();
  });
  pswp.on("pointerUp", ({ originalEvent: e }) => {
    if (pswp.gestures.isMultitouch || !e.isPrimary) return;
    const dx = e.clientX - sx,
      dy = e.clientY - sy;
    if (Math.abs(dx) < TAP_SLOP && Math.abs(dy) < TAP_SLOP && performance.now() - start < 400) {
      if (isDouble()) handlers.onDoubleTap(e.clientX, e.clientY);
      else handlers.onTap(!!(e.target as Element).closest(".pswp__img, [data-media]"));
    } else if (fit() && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 50) handlers.onSwipe(dy < 0);
  });
}
