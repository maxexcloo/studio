import { Minus, Plus } from "lucide";
import type PhotoSwipe from "photoswipe";

import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { afterPaint } from "../../../lib/screen/after-paint";
import { ActionButton } from "../../../ui/bars/action-bar";
import { Icon } from "../../../ui/marks/icon";
import { zoom, zoomName, type zoomShortcuts } from "./slides";

/** Desktop zoom: out, the current size (which cycles Fit, Fill and Actual Size) and in; phones pinch. */
export function ZoomControls(props: { by: ReturnType<typeof zoomShortcuts> }) {
  return (
    <div class="flex items-center">
      <ActionButton
        label="Zoom Out"
        keys={SHORTCUTS.Viewer.zoomOut.keys}
        onClick={() => props.by[1].run()}
      >
        <Icon of={Minus} />
      </ActionButton>
      <ActionButton
        label={zoomName()}
        keys={SHORTCUTS.Viewer.fit.keys}
        class="w-16! text-sm tabular-nums"
        onClick={() => props.by[2].run()}
      >
        {Math.round(zoom() * 100)}%
      </ActionButton>
      <ActionButton
        label="Zoom In"
        keys={SHORTCUTS.Viewer.zoomIn.keys}
        onClick={() => props.by[0].run()}
      >
        <Icon of={Plus} />
      </ActionButton>
    </div>
  );
}

type Opener = {
  isOpening: boolean;
  _placeholder?: HTMLElement;
  _start(): void;
  _initiate(): void;
};
/**
 * PhotoSwipe holds its opening zoom at least 50 ms while the thumbnail it zooms from decodes; the
 * tile has decoded it already, so the zoom waits only for that decode, up to 250 ms as before.
 * PhotoSwipe 5.4 offers no option for this; recheck `PhotoSwipe.opener._start` when upgrading.
 */
export function zoomAtOnce(viewer: PhotoSwipe) {
  const opener = viewer.opener as unknown as Opener;
  const start = opener._start.bind(opener);
  opener._start = () => {
    const img = opener._placeholder;
    if (!opener.isOpening || !(img instanceof HTMLImageElement)) return start();
    const late = new Promise((done) => setTimeout(done, 250));
    void Promise.race([img.decode().catch(() => {}), late]).then(() => opener._initiate());
  };
}

/**
 * Calls `use` once the opening zoom has ended and the first slide shows its own media (or has
 * failed to): what loads after it then never holds it up.
 */
export function onShown(viewer: PhotoSwipe, use: () => void) {
  let done = false;
  const once = () => done || ((done = true), afterPaint(use));
  viewer.on("contentAppendImage", ({ content }) => {
    if (content.slide?.isActive) once();
  });
  viewer.on("openingAnimationEnd", () => {
    const c = viewer.currSlide?.content;
    if (!c?.isImageContent() || c.state === "error") once();
    else setTimeout(once, 1000);
  });
}

/**
 * A sideways trackpad swipe pages, once per swipe however long its momentum runs; zoomed in, it
 * pans instead. Upright wheel turns still zoom.
 */
export function swipeToPage(viewer: PhotoSwipe) {
  let travel = 0,
    spent = false,
    rest: ReturnType<typeof setTimeout> | undefined;
  viewer.on("wheel", ({ originalEvent: e }) => {
    const slide = viewer.currSlide;
    if (e.ctrlKey || !slide || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    clearTimeout(rest);
    rest = setTimeout(() => ((travel = 0), (spent = false)), 200);
    if (slide.currZoomLevel > slide.zoomLevels.initial) {
      slide.panTo(slide.pan.x - e.deltaX, slide.pan.y);
      return;
    }
    travel += e.deltaX;
    if (spent || Math.abs(travel) < 60) return;
    spent = true;
    if (travel > 0) viewer.next();
    else viewer.prev();
  });
}
