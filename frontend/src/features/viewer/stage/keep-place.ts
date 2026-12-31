import type PhotoSwipe from "photoswipe";

type Slide = NonNullable<PhotoSwipe["currSlide"]>;

const videoIn = (slide: Slide) => slide.content.element?.querySelector("video") ?? undefined;

/** Where a slide is zoomed to, and how far its clip has played. */
const placeOf = (slide: Slide) => ({
  height: slide.height,
  index: slide.index,
  resolution: slide.currentResolution,
  time: videoIn(slide)?.currentTime,
  width: slide.width,
  x: slide.pan.x,
  y: slide.pan.y,
  zoom: slide.currZoomLevel,
});
type Place = ReturnType<typeof placeOf>;

/** Zooms a slide to where one of the same size was, leaving any other at its own fit. */
function put(slide: Slide, at: Place) {
  if (slide.width !== at.width || slide.height !== at.height) return;
  if (slide.currZoomLevel === at.zoom && slide.pan.x === at.x && slide.pan.y === at.y) return;
  slide.setZoomLevel(at.zoom);
  slide.pan.x = at.x;
  slide.pan.y = at.y;
  slide.currentResolution = at.resolution;
  slide.updateContentSize();
  slide.applyCurrentZoomPan();
}

/**
 * Paging between items that are `together`, a comparison's sides, keeps the zoom and place in the
 * picture where they are the same size, and a clip's place in time, as that is how differences are
 * seen. PhotoSwipe puts a slide back to its fit as it is left, so its place is taken as it starts
 * to move, and the slide coming in is put there before it shows.
 */
export function keepPlace(viewer: PhotoSwipe, together: (from: number, to: number) => boolean) {
  let left: Place | undefined;
  viewer.on("moveMainScroll", () => {
    const { currIndex, currSlide, mainScroll, potentialIndex } = viewer;
    const paging = potentialIndex !== currIndex;
    if (!currSlide || (!paging && !mainScroll.isShifted())) return;
    // Still under the finger, it heads for the neighbour it uncovers.
    const ahead = mainScroll.x < mainScroll.getCurrSlideX() ? 1 : -1;
    const to = paging ? potentialIndex : currIndex + ahead;
    const at = together(currIndex, to) ? placeOf(currSlide) : undefined;
    left = paging ? at : undefined;
    const next = mainScroll.itemHolders.find((h) => h.slide?.index === to)?.slide;
    if (at && next) put(next, at);
  });
  viewer.on("change", () => {
    const slide = viewer.currSlide;
    if (!left || !slide || slide.index === left.index) return;
    const at = left;
    left = undefined;
    // One further off, as the strip picks, is made only now.
    put(slide, at);
    const video = videoIn(slide);
    if (video && at.time !== undefined) video.currentTime = at.time % (video.duration || Infinity);
  });
}
