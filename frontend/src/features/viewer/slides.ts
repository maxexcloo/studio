import type PhotoSwipe from "photoswipe";
import type { PhotoSwipeOptions, SlideData } from "photoswipe";
import { createSignal } from "solid-js";

import { displayUrl, fileUrl, placeholderUrl, posterUrl, shown, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS } from "../../lib/shortcuts";
import { sound } from "../../lib/sound";
import { desktop } from "../../lib/viewport";
import { ENTER, LEAVE, motionScale, reducedMotion } from "../../theme/motion";
import { toast } from "../../ui/toast";

/** The active slide's zoom as a fraction of the media's own size. */
export const [zoom, setZoom] = createSignal(0, { ownedWrite: true });
const [levels, setLevels] = createSignal({ fit: 0, fill: 0 }, { ownedWrite: true });
const near = (a: number, b: number) => Math.abs(a - b) < 0.005 * b;
/** The slide is zoomed in past its fit. */
export const zoomed = () => zoom() > levels().fit && !near(zoom(), levels().fit);
/** The name of the zoom the slide rests at, if it is one of Fit, Fill or Actual Size. */
export const zoomName = () =>
  near(zoom(), levels().fit)
    ? "Fit"
    : near(zoom(), levels().fill)
      ? "Fill"
      : near(zoom(), 1)
        ? "Actual Size"
        : "Zoom";
/** The shown item's media while it waits to show: loading, or failed with the `retry` that loads it again. */
export const [loadState, setLoadState] = createSignal<
  { id: number; retry?: () => void } | undefined
>(undefined, { ownedWrite: true });

// Audio plays in a video element too, hidden behind the clip's words (`AudioPanel`). An upscaled
// item shows its chosen upscale at that upscale's size, starting from the item's thumbnail.
export const slide = (m: StoreMedia): SlideData => {
  const s = shown(m);
  return m.kind !== "image"
    ? {
        type: "video",
        audio: m.kind === "audio",
        src: m.kind === "audio" ? fileUrl(s) : displayUrl(s),
        msrc: posterUrl(m),
        width: s.width,
        height: s.height,
        alt: m.title,
      }
    : { src: displayUrl(s), msrc: thumbUrl(m), width: s.width, height: s.height, alt: m.title };
};

/** What the item's tile shows, decoded already (its thumbnail or display copy), else the ThumbHash. */
const preview = (m: StoreMedia) => {
  const img = document.querySelector<HTMLImageElement>(`[data-id="${m.id}"] img`);
  return img?.complete && img.naturalWidth ? img.currentSrc : placeholderUrl(m) || thumbUrl(m);
};

// PhotoSwipe reads the viewport as it opens and on every slide; `clientWidth` forces a layout of the
// whole gallery beneath, so it is read once per resize instead.
let viewport = { x: 0, y: 0 };
const measure = () => (viewport = { x: document.documentElement.clientWidth, y: innerHeight });
addEventListener("resize", measure);
measure();

export function pauseAll(viewer: PhotoSwipe) {
  viewer.element?.querySelectorAll("video").forEach((v) => v.pause());
}

/** Stops a slide's video from loading and frees its decoder buffer when dropped or closed. */
export function releaseVideo(el: Element | undefined) {
  const v = el?.querySelector("video");
  if (!v) return;
  v.pause();
  v.removeAttribute("src");
  v.load();
}

/** The shown picture, while it still sharpens from its thumbnail to its display copy or original. */
export const [sharpening, setSharpening] = createSignal<number | undefined>(undefined, {
  ownedWrite: true,
});

/** Whether a picture's own copy is loaded, decoded and drawn in place of its thumbnail. */
const sharp = (content: { element?: HTMLElement; state: string; isDecoding: boolean }) =>
  content.element instanceof HTMLImageElement &&
  content.state === "loaded" &&
  !content.isDecoding &&
  !!content.element.parentNode;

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
    // A clip waits for Play and plays with sound once, as a player does.
    const audio = !!e.content.data.audio;
    // Set when another version took this slide: where its video left off, to wait at paused.
    const at = e.content.data.at as number | undefined;
    const v = Object.assign(document.createElement("video"), {
      src,
      poster: e.content.data.msrc!,
      muted: !audio && sound.muted,
      loop: !audio,
      playsInline: true,
      preload: Math.abs(e.content.index - viewer.currIndex) <= 1 ? "auto" : "metadata",
      autoplay: active && !audio && at === undefined,
    });
    if (at !== undefined) v.currentTime = at;
    // A neighbour says nothing; it loads again once it is the one shown.
    const state = (retry?: () => void) =>
      e.content.slide?.isActive && setLoadState({ id: items()[e.content.index].id, retry });
    const reload = () => {
      v.load();
      void v.play().catch(() => {});
    };
    if (audio)
      v.addEventListener(
        "error",
        () =>
          e.content.slide?.isActive &&
          toast.error("Couldn't load the clip.", {
            id: src,
            action: { label: "Try Again", onClick: () => v.load() },
          }),
      );
    else {
      for (const name of ["loadstart", "waiting"]) v.addEventListener(name, () => state());
      for (const name of ["canplay", "playing"])
        v.addEventListener(name, () => e.content.slide?.isActive && setLoadState(undefined));
      v.addEventListener("error", () => state(reload));
    }
    v.className = `pointer-events-none size-full object-contain ${audio ? "invisible" : ""}`;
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
      const original = fileUrl(shown(items()[slide.index]));
      if (!img.src.endsWith(original)) {
        img.src = original;
        const id = items()[slide.index].id;
        setSharpening(id);
        const done = () => sharpening() === id && setSharpening(undefined);
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      }
    }
  });
  // Pictures that failed, by their slide's content, with what loads each again.
  const reloads = new WeakMap<object, () => void>();
  viewer.on("contentActivate", ({ content }) => {
    setZoom(content.slide?.currZoomLevel ?? 0);
    if (content.slide)
      setLevels({ fit: content.slide.zoomLevels.fit, fill: content.slide.zoomLevels.fill });
    const v = content.element?.querySelector("video") ?? undefined;
    const id = items()[content.index].id;
    setSharpening(content.isImageContent() && !sharp(content) ? id : undefined);
    if (v?.error) v.load();
    setLoadState(
      (v && !content.data.audio && v.readyState < v.HAVE_FUTURE_DATA) || reloads.has(content)
        ? { id, retry: reloads.get(content) }
        : undefined,
    );
    if (v && content.data.at !== undefined) delete content.data.at;
    else if (v && !content.data.audio) {
      v.muted = sound.muted;
      void v.play().catch(() => {
        v.muted = true;
        return v.play().catch(() => {});
      });
    }
    onVideo(v);
  });
  viewer.on("contentDeactivate", ({ content }) => content.element?.querySelector("video")?.pause());
  // A video dropped from PhotoSwipe's cache, or with the viewer, stops loading and frees its buffer.
  viewer.on("contentDestroy", ({ content }) => releaseVideo(content.element));
  // The exit animation keeps the slides on screen, so a playing video stops as closing starts.
  viewer.on("close", () => {
    pauseAll(viewer);
    setLoadState(undefined);
    setSharpening(undefined);
  });
  viewer.on("destroy", () => pauseAll(viewer));
  // Every slide shows its thumbnail until its own image is decoded, so paging never shows a blank
  // or half-drawn slide (PhotoSwipe gives only the first slide a thumbnail and draws the shown one
  // as it loads).
  viewer.addFilter("placeholderSrc", (src, content) =>
    content.type === "video" ? (content.data.msrc ?? src) : preview(items()[content.index]),
  );
  // Decoding starts as soon as the image arrives, while the opening zoom still runs.
  const decoded = new WeakMap<HTMLImageElement, Promise<void>>();
  const decode = (img: HTMLImageElement) => {
    let done = decoded.get(img);
    if (!done) decoded.set(img, (done = img.decode().catch(() => {})));
    return done;
  };
  viewer.on("loadComplete", ({ content, isError }) => {
    if (!(content.element instanceof HTMLImageElement)) return;
    if (isError && content.slide?.isActive) setSharpening(undefined);
    void decode(content.element);
    if (!isError && reloads.delete(content) && content.slide?.isActive) setLoadState(undefined);
  });
  viewer.on("contentAppend", (e) => {
    const img = e.content.element;
    if (!(img instanceof HTMLImageElement)) return;
    e.preventDefault();
    e.content.isDecoding = true;
    void decode(img).then(() => {
      e.content.isDecoding = false;
      e.content.appendImage();
      if (e.content.slide?.isActive && sharp(e.content)) setSharpening(undefined);
    });
  });
  // A picture that fails keeps its thumbnail, says so while shown and loads again until the server is back.
  viewer.addFilter("contentErrorElement", (_el, content) =>
    Object.assign(document.createElement("img"), {
      src: content.data.msrc ?? "",
      className: "size-full object-contain",
    }),
  );
  viewer.on("loadError", ({ content }) => {
    if (!content.isImageContent()) return;
    const retry = () => {
      clearTimeout(timer);
      content.element?.remove();
      content.isAttached = false;
      content.load(false, true);
    };
    const timer = setTimeout(retry, 5000);
    viewer.on("destroy", () => clearTimeout(timer));
    reloads.set(content, retry);
    if (content.slide?.isActive) setLoadState({ id: items()[content.index].id, retry });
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

const within = (r: DOMRect, x: number, y: number, by = 0) =>
  x >= r.left - by && x <= r.right + by && y >= r.top - by && y <= r.bottom + by;
/**
 * Whether the pointer last rose well beside the current media, more than 32 px off it, off the
 * arrows and clear of the bands the header and bar run along (`data-chrome`), whose gaps are no
 * place to close from.
 */
export function besideMedia(viewer: PhotoSwipe) {
  let x = 0,
    y = 0,
    arrow = false;
  viewer.on("pointerUp", ({ originalEvent: e }) => {
    x = e.clientX;
    y = e.clientY;
    arrow = !!(e.target as Element).closest(".pswp__button");
  });
  return () => {
    if (arrow) return false;
    const r = viewer.currSlide?.holderElement
      ?.querySelector(".pswp__img, [data-media]")
      ?.getBoundingClientRect();
    const bands = [...document.querySelectorAll("[data-chrome]")];
    return (
      (!r || !within(r, x, y, 32)) && !bands.some((b) => within(b.getBoundingClientRect(), x, y))
    );
  };
}

/**
 * Our own gestures replace PhotoSwipe's tap actions. The media sits between the bars (`bars`, their
 * heights, or undefined while hidden, which gives their space to the media) and clear of the details
 * panel (`inset`, its width).
 */
export const viewerOptions = (
  dataSource: SlideData[],
  index: number,
  inset: () => number,
  bars: () => { top: number; bottom: number } | undefined,
): PhotoSwipeOptions => ({
  dataSource,
  index,
  bgOpacity: 1,
  // Browse's viewer shows it; the main viewer swaps in its own (`contentErrorElement`).
  errorMsg: "Couldn't load the image.",
  loop: false,
  preload: [2, 2],
  // Opening zooms from the tile and closing back to it while it is in view (`thumbEl`), else fades.
  showHideAnimationType: "zoom",
  showAnimationDuration: reducedMotion.matches ? 0 : ENTER.duration * motionScale(),
  hideAnimationDuration: reducedMotion.matches ? 0 : LEAVE.duration * motionScale(),
  easing: ENTER.easing,
  tapAction: false,
  doubleTapAction: false,
  imageClickAction: false,
  bgClickAction: false,
  clickToCloseNonZoomable: false,
  arrowPrev: desktop(),
  arrowNext: desktop(),
  trapFocus: false,
  // Studio's own reveal focuses the tile the viewer closed on without scrolling back to the opening one.
  returnFocus: false,
  wheelToZoom: true,
  zoom: false,
  close: false,
  counter: false,
  arrowKeys: false,
  escKey: false,
  getViewportSizeFn: () => viewport,
  paddingFn: () => {
    const b = bars() ?? { top: 0, bottom: 0 };
    return { top: b.top, bottom: b.bottom, left: 0, right: inset() };
  },
});

export const zoomShortcuts = (pswp: () => PhotoSwipe | undefined) => [
  {
    ...SHORTCUTS.Viewer.zoomIn,
    run: () => pswp()?.currSlide && pswp()!.zoomTo(pswp()!.currSlide!.currZoomLevel * 1.5),
  },
  {
    ...SHORTCUTS.Viewer.zoomOut,
    run: () => pswp()?.currSlide && pswp()!.zoomTo(pswp()!.currSlide!.currZoomLevel / 1.5),
  },
  {
    ...SHORTCUTS.Viewer.fit,
    run: () => {
      const slide = pswp()?.currSlide;
      if (!slide) return;
      const next = [slide.zoomLevels.fill, 1].find((z) => z > slide.currZoomLevel * 1.005);
      pswp()!.zoomTo(next ?? slide.zoomLevels.fit);
    },
  },
];

const shell = () => document.querySelector("[data-shell]");
/**
 * Makes the open viewer modal, as Kobalte's dialogs are: the app behind it is hidden from assistive
 * technology, focus that reaches it goes back to the viewer, and the viewer itself takes focus. Not
 * `inert`, which inherits, so setting it restyled the whole app, and each page shown after it again.
 */
export function modal(viewer: PhotoSwipe) {
  const keepFocus = (e: FocusEvent) => {
    if (shell()?.contains(e.target as Node)) viewer.element?.focus({ preventScroll: true });
  };
  viewer.on("openingAnimationEnd", () => {
    shell()?.setAttribute("aria-hidden", "true");
    document.addEventListener("focusin", keepFocus);
  });
  // As it starts closing, so what takes its place, such as the composer, can hold focus.
  viewer.on("close", () => document.removeEventListener("focusin", keepFocus));
  viewer.on("destroy", () => {
    shell()?.removeAttribute("aria-hidden");
    document.removeEventListener("focusin", keepFocus);
  });
  viewer.element?.setAttribute("role", "dialog");
  // Leave aria-modal unset: [data-shell] is already hidden, and the viewer HUD/Details sit in a sibling portal.
  viewer.element?.setAttribute("aria-label", "Viewer");
  viewer.element?.setAttribute("tabindex", "-1");
  requestAnimationFrame(() => viewer.element?.focus({ preventScroll: true }));
}
