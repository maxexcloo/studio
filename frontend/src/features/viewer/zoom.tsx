import type { JSX } from "@solidjs/web";
import { Minus, Plus } from "lucide";
import type PhotoSwipe from "photoswipe";

import { desktop } from "../../lib/viewport";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { zoom, zoomName, type zoomShortcuts } from "./slides";

/** Desktop zoom: out, the current size (which cycles Fit, Fill and Actual Size) and in; phones pinch. */
export function ZoomControls(props: {
  by: ReturnType<typeof zoomShortcuts>;
  class: string;
  style?: JSX.CSSProperties;
}) {
  return (
    <div class={["flex items-center", props.class]} style={props.style}>
      <ActionButton label="Zoom Out" onClick={() => props.by[1].run()}>
        <Icon of={Minus} />
      </ActionButton>
      <ActionButton
        label={zoomName()}
        class="w-16! text-sm tabular-nums"
        onClick={() => props.by[2].run()}
      >
        {Math.round(zoom() * 100)}%
      </ActionButton>
      <ActionButton label="Zoom In" onClick={() => props.by[0].run()}>
        <Icon of={Plus} />
      </ActionButton>
    </div>
  );
}

/** On desktop, media smaller than the stage fills it as larger media does, rather than showing at its size. */
export function fillStage(viewer: PhotoSwipe) {
  viewer.on("zoomLevelsUpdate", ({ zoomLevels: z }) => {
    if (!desktop() || !z.panAreaSize || !z.elementSize) return;
    const x = z.panAreaSize.x / z.elementSize.x,
      y = z.panAreaSize.y / z.elementSize.y;
    const fit = Math.min(x, y);
    if (fit <= 1) return;
    z.fit = z.initial = z.min = fit;
    z.fill = Math.max(x, y);
    z.vFill = y;
    z.secondary = Math.max(z.secondary, fit * 2);
    z.max = Math.max(z.max, z.secondary);
  });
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
  // After the frame that paints it.
  const once = () => done || ((done = true), requestAnimationFrame(() => setTimeout(use)));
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
