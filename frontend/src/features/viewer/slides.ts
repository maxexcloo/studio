import type PhotoSwipe from "photoswipe";
import type { PhotoSwipeOptions, SlideData } from "photoswipe";
import { createSignal } from "solid-js";
import { toast } from "solid-sonner";

import { displayUrl, fileUrl, placeholderUrl, posterUrl, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { reducedMotion } from "../../theme/motion";
import { sound } from "./video";

/** The active slide's zoom as a fraction of the media's own size. */
export const [zoom, setZoom] = createSignal(0, { ownedWrite: true });
const [levels, setLevels] = createSignal({ fit: 0, fill: 0 }, { ownedWrite: true });
const near = (a: number, b: number) => Math.abs(a - b) < 0.005 * b;
/** The name of the zoom the slide rests at, if it is one of Fit, Fill or Actual Size. */
export const zoomName = () =>
  near(zoom(), levels().fit)
    ? "Fit"
    : near(zoom(), levels().fill)
      ? "Fill"
      : near(zoom(), 1)
        ? "Actual Size"
        : "Zoom";

export const slide = (m: StoreMedia): SlideData =>
  m.kind === "video"
    ? {
        type: "video",
        src: fileUrl(m),
        msrc: posterUrl(m),
        width: m.width,
        height: m.height,
        alt: m.title,
      }
    : { src: displayUrl(m), msrc: preview(m), width: m.width, height: m.height, alt: m.title };

/** The grid's thumbnail, or the ThumbHash where no tile has loaded it. */
const preview = (m: StoreMedia) =>
  (!document.querySelector(`[data-id="${m.id}"]`) && placeholderUrl(m)) || thumbUrl(m);

export function pauseAll(viewer: PhotoSwipe) {
  viewer.element?.querySelectorAll("video").forEach((v) => v.pause());
}

/** Videos as plain elements that play on the active slide, and the thumbnail PhotoSwipe takes its image from. */
export function slideContent(
  viewer: PhotoSwipe,
  items: () => StoreMedia[],
  onVideo: (v: HTMLVideoElement | undefined) => void,
) {
  viewer.on("contentLoad", (e) => {
    if (e.content.type !== "video") return;
    e.preventDefault();
    const active = !!e.content.slide?.isActive;
    const src = e.content.data.src!;
    const v = Object.assign(document.createElement("video"), {
      src,
      poster: e.content.data.msrc!,
      muted: sound.muted,
      loop: true,
      playsInline: true,
      preload: Math.abs(e.content.index - viewer.currIndex) <= 1 ? "auto" : "metadata",
      autoplay: active,
    });
    // A neighbour that fails says nothing until it is the one shown.
    v.addEventListener(
      "error",
      () => e.content.slide?.isActive && toast.error("This video couldn't be loaded.", { id: src }),
    );
    v.className = "pointer-events-none size-full object-contain";
    e.content.element = document.createElement("div");
    e.content.element.dataset.media = "";
    e.content.element.append(v);
    e.content.onLoaded();
  });
  viewer.on("zoomPanUpdate", ({ slide }) => {
    if (!slide.isActive) return;
    setZoom(slide.currZoomLevel);
    setLevels({ fit: slide.zoomLevels.fit, fill: slide.zoomLevels.fill });
    // Zooming in swaps the display copy for the original, which stays in place until it loads.
    const img = slide.content.element;
    if (slide.currZoomLevel > slide.zoomLevels.initial && img instanceof HTMLImageElement) {
      const original = fileUrl({ id: items()[slide.index].id });
      if (!img.src.endsWith(original)) img.src = original;
    }
  });
  viewer.on("contentActivate", ({ content }) => {
    setZoom(content.slide?.currZoomLevel ?? 0);
    if (content.slide)
      setLevels({ fit: content.slide.zoomLevels.fit, fill: content.slide.zoomLevels.fill });
    const v = content.element?.querySelector("video") ?? undefined;
    if (v) {
      v.muted = sound.muted;
      void v.play().catch(() => {
        v.muted = true;
        return v.play().catch(() => {});
      });
    }
    onVideo(v);
  });
  viewer.on("contentDeactivate", ({ content }) => content.element?.querySelector("video")?.pause());
  // The exit animation keeps the slides on screen, so a playing video stops as closing starts.
  viewer.on("close", () => pauseAll(viewer));
  viewer.on("destroy", () => pauseAll(viewer));
  // Every slide shows its thumbnail until its own image is decoded, so paging never shows a blank
  // or half-drawn slide (PhotoSwipe gives only the first slide a thumbnail and draws the shown one
  // as it loads).
  viewer.addFilter("placeholderSrc", (src, content) => content.data.msrc ?? src);
  viewer.on("contentAppend", (e) => {
    const img = e.content.element;
    if (!(img instanceof HTMLImageElement)) return;
    e.preventDefault();
    e.content.isDecoding = true;
    void img
      .decode()
      .catch(() => {})
      .finally(() => {
        e.content.isDecoding = false;
        e.content.appendImage();
      });
  });
  // A picture that fails keeps its thumbnail and loads again until the server is back.
  viewer.addFilter("contentErrorElement", (_el, content) =>
    Object.assign(document.createElement("img"), {
      src: content.data.msrc ?? "",
      className: "size-full object-contain",
    }),
  );
  viewer.on("loadError", ({ content }) => {
    if (!content.isImageContent()) return;
    const timer = setTimeout(() => {
      content.element?.remove();
      content.isAttached = false;
      content.load(false, true);
    }, 5000);
    viewer.on("destroy", () => clearTimeout(timer));
  });
  viewer.addFilter("thumbEl", (el, _data, i) => {
    const img = document.querySelector<HTMLElement>(`[data-id="${items()[i].id}"] img`),
      r = img?.getBoundingClientRect();
    return r && r.bottom > 0 && r.top < innerHeight ? img! : el!;
  });
}

/**
 * Calls `use` with the index of the slide shown or, once a swipe lets go, the one it moves to:
 * PhotoSwipe changes its current slide only when the animation ends.
 */
export function onSlide(viewer: PhotoSwipe, use: (index: number) => void) {
  let shown = -1;
  const follow = () => {
    if (viewer.potentialIndex !== shown) use((shown = viewer.potentialIndex));
  };
  viewer.on("change", follow);
  viewer.on("moveMainScroll", follow);
}

/** Whether the pointer last rose well beside the current media, more than 32 px off it. */
export function besideMedia(viewer: PhotoSwipe) {
  let x = 0,
    y = 0;
  viewer.on("pointerUp", ({ originalEvent: e }) => ((x = e.clientX), (y = e.clientY)));
  return () => {
    const r = viewer.currSlide?.holderElement
      ?.querySelector(".pswp__img, [data-media]")
      ?.getBoundingClientRect();
    return !r || x < r.left - 32 || x > r.right + 32 || y < r.top - 32 || y > r.bottom + 32;
  };
}

/**
 * Our own gestures replace PhotoSwipe's tap actions. On desktop the media sits clear of the header,
 * the bar, the thumbnail strip and a video's controls while they show, and of the details panel
 * (`inset`, its width).
 */
export const viewerOptions = (
  dataSource: SlideData[],
  index: number,
  inset: () => number,
  strip = () => false,
): PhotoSwipeOptions => ({
  dataSource,
  index,
  bgOpacity: 1,
  loop: false,
  preload: [2, 2],
  // Opening zooms from the tile; closing is immediate, as the grid then scrolls to the item.
  showHideAnimationType: "zoom",
  showAnimationDuration: reducedMotion.matches ? 0 : 200,
  hideAnimationDuration: 0,
  tapAction: false,
  doubleTapAction: false,
  imageClickAction: false,
  bgClickAction: false,
  clickToCloseNonZoomable: false,
  arrowPrev: desktop(),
  arrowNext: desktop(),
  trapFocus: false,
  returnFocus: true,
  wheelToZoom: true,
  zoom: false,
  close: false,
  counter: false,
  arrowKeys: false,
  escKey: false,
  // A 16 px edge inset and gap around the 58 px bars, 70 px for the strip and 56 px for video controls.
  paddingFn: (_size, data) =>
    desktop()
      ? {
          top: 90,
          bottom: 90 + (strip() ? 70 : 0) + (data.type === "video" ? 56 : 0),
          left: 24,
          right: inset() + 24,
        }
      : { top: 0, bottom: 0, left: 0, right: 0 },
});

export const zoomShortcuts = (pswp: () => PhotoSwipe | undefined) => [
  {
    keys: "+ or =",
    label: "Zoom In",
    run: () => pswp()?.currSlide && pswp()!.zoomTo(pswp()!.currSlide!.currZoomLevel * 1.5),
  },
  {
    keys: "-",
    label: "Zoom Out",
    run: () => pswp()?.currSlide && pswp()!.zoomTo(pswp()!.currSlide!.currZoomLevel / 1.5),
  },
  {
    keys: "0",
    label: "Cycle Fit, Fill & Actual Size",
    run: () => {
      const slide = pswp()?.currSlide;
      if (!slide) return;
      const next = [slide.zoomLevels.fill, 1].find((z) => z > slide.currZoomLevel * 1.005);
      pswp()!.zoomTo(next ?? slide.zoomLevels.fit);
    },
  },
];

const shell = () => document.querySelector("[data-shell]");
/** Makes the open viewer modal: the app behind it is inert and the viewer itself takes focus. */
export function modal(viewer: PhotoSwipe) {
  viewer.on("close", () => shell()?.removeAttribute("inert"));
  viewer.element?.setAttribute("role", "dialog");
  viewer.element?.setAttribute("aria-modal", "true");
  viewer.element?.setAttribute("aria-label", "Viewer");
  shell()?.setAttribute("inert", "");
  viewer.element?.setAttribute("tabindex", "-1");
  requestAnimationFrame(() => viewer.element?.focus({ preventScroll: true }));
}
