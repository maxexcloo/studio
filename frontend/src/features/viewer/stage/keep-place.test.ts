import type PhotoSwipe from "photoswipe";
import { expect, test } from "vitest";

import { keepPlace } from "./keep-place";

const FIT = 0.5;
type Clip = { currentTime: number; duration: number };

/** A slide as PhotoSwipe keeps one: at its fit until zoomed, and put back there as it is left. */
function slideOf(index: number, width = 100, video?: Clip) {
  return {
    content: { element: { querySelector: () => video ?? null } },
    currentResolution: 0,
    currZoomLevel: FIT,
    height: 200,
    index,
    pan: { x: 0, y: 0 },
    width,
    applyCurrentZoomPan() {},
    setZoomLevel(zoom: number) {
      this.currZoomLevel = zoom;
    },
    updateContentSize() {},
  };
}
type Slide = ReturnType<typeof slideOf>;

/** PhotoSwipe's paging: the scroller moves, then the slide left goes back to its fit. */
function viewerOf(slides: Slide[], together: (from: number, to: number) => boolean = () => true) {
  const on: Record<string, () => void> = {};
  const mainScroll = {
    itemHolders: [] as { slide?: Slide }[],
    rest: 0,
    x: 0,
    getCurrSlideX() {
      return this.rest;
    },
    isShifted() {
      return this.x !== this.rest;
    },
  };
  const viewer = {
    currIndex: 0,
    currSlide: slides[0]!,
    mainScroll,
    potentialIndex: 0,
    on: (name: string, run: () => void) => (on[name] = run),
  };
  const hold = (at: number) =>
    (mainScroll.itemHolders = [-1, 0, 1].map((by) => ({ slide: slides[at + by] })));
  hold(0);
  keepPlace(viewer as unknown as PhotoSwipe, together);
  return {
    drag(x: number) {
      mainScroll.x = mainScroll.rest + x;
      on.moveMainScroll!();
    },
    goTo(to: number) {
      viewer.potentialIndex = to;
      mainScroll.x = mainScroll.rest = -to * 1000;
      on.moveMainScroll!();
      const was = viewer.currSlide;
      Object.assign(was, { currentResolution: 0, currZoomLevel: FIT, pan: { x: 0, y: 0 } });
      viewer.currIndex = to;
      viewer.currSlide = slides[to]!;
      hold(to);
      on.change!();
    },
  };
}
const zoomIn = (slide: Slide) =>
  Object.assign(slide, { currentResolution: 2, currZoomLevel: 2, pan: { x: -30, y: -40 } });
const place = ({ currZoomLevel, pan }: Slide) => [currZoomLevel, pan.x, pan.y];

test("a side of the same size opens at the zoom and place of the one before it", () => {
  const slides = [slideOf(0), slideOf(1), slideOf(2), slideOf(3)];
  const viewer = viewerOf(slides);
  zoomIn(slides[0]!);
  viewer.goTo(1);
  expect(place(slides[1]!)).toEqual([2, -30, -40]);
  viewer.goTo(0);
  expect(place(slides[0]!)).toEqual([2, -30, -40]);
  // One further off, as a thumbnail opens, has no slide until it shows.
  viewer.goTo(3);
  expect(place(slides[3]!)).toEqual([2, -30, -40]);
});

test("a side of another size, or an item that is no side, opens at its own fit", () => {
  const sized = [slideOf(0), slideOf(1, 160)];
  zoomIn(sized[0]!);
  viewerOf(sized).goTo(1);
  expect(place(sized[1]!)).toEqual([FIT, 0, 0]);
  const others = [slideOf(0), slideOf(1)];
  zoomIn(others[0]!);
  viewerOf(others, () => false).goTo(1);
  expect(place(others[1]!)).toEqual([FIT, 0, 0]);
});

test("the side a finger uncovers already has the zoom, and a later fit isn't left behind", () => {
  const slides = [slideOf(0), slideOf(1)];
  const viewer = viewerOf(slides);
  zoomIn(slides[0]!);
  viewer.drag(-20);
  expect(place(slides[1]!)).toEqual([2, -30, -40]);
  viewer.drag(0);
  Object.assign(slides[0]!, { currentResolution: 0, currZoomLevel: FIT, pan: { x: 0, y: 0 } });
  viewer.goTo(1);
  expect(place(slides[1]!)).toEqual([FIT, 0, 0]);
});

test("a clip goes on from where the side before it was, round again past its own end", () => {
  const clips = [8, 8, 5].map((duration) => ({ currentTime: 0, duration }));
  const viewer = viewerOf(clips.map((clip, i) => slideOf(i, 100, clip)));
  clips[0]!.currentTime = 3;
  viewer.goTo(1);
  expect(clips[1]!.currentTime).toBe(3);
  clips[1]!.currentTime = 7;
  viewer.goTo(2);
  expect(clips[2]!.currentTime).toBe(2);
});
