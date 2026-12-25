import { Portal, type JSX } from "@solidjs/web";
import { Info, Maximize, X, type IconNode } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";

import { useBack } from "../../lib/back";
import { viewerGestures } from "../../lib/gestures";
import { play } from "../../lib/play";
import { isTyping, SHORTCUTS } from "../../lib/shortcuts";
import { saveSound, sound } from "../../lib/sound";
import { desktop, wide as roomy } from "../../lib/viewport";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { LoadingSign, useLoading } from "../../ui/loading-sign";
import type { MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { Sheet } from "../../ui/sheet";
import { SKIP, skip, VideoControls } from "../../ui/video-controls";
import { PANEL } from "../viewer/chrome";
import { bars, togglePanel, trackBar, wide } from "../viewer/layout";
import { MediaBox } from "../viewer/media-box";
import {
  besideMedia,
  pauseAll,
  releaseVideo,
  setZoom,
  viewerOptions,
  zoomShortcuts,
} from "../viewer/slides";
import { STRIP_HEIGHT } from "../viewer/strip";
import { swipeToPage, ZoomControls } from "../viewer/zoom";
import { BarAction } from "./bar-action";
import { noteLength } from "./clip-length";
import { hideItem, type Offer } from "./offer";
import { OfferBar } from "./offer-bar";
import { setPlaying, setViewing, viewing } from "./open";
import { ThumbsStrip } from "./thumbs-strip";

/** One image, video or sound shown in the viewer without its Library item's actions, such as an outside source's. */
export type ExternalItem = {
  key: string;
  kind: "image" | "video" | "audio";
  url: string;
  /** A picture's full-size file, which takes the place of `url` once zoomed in. */
  original?: string;
  /** A video's HLS playlist, played where the browser can. */
  stream?: string;
  thumbnail: string;
  /** The picture's size where the source gives it; otherwise it comes once loaded. */
  width?: number;
  height?: number;
  title: string;
  subtitle?: string;
  /** What a sound shows between the bars, given the element that plays it. */
  stage?: (player: HTMLVideoElement | undefined) => JSX.Element;
};

export type ExternalAction = {
  label: string;
  /** The icon itself, drawn anew wherever the action shows, as one drawn twice leaves the first blank. */
  icon: IconNode;
  run: () => unknown;
  /** Its choices, which a press opens in place of `run`, as the main viewer's create menus. */
  items?: () => MenuItem[];
  busy?: boolean;
  /** Shows as a toggle, shaded while on. */
  on?: boolean;
};

/** Whether `el` lies over the viewer: what opens later follows it in the page, and what it opened over comes before. */
const above = (viewer: HTMLElement | undefined, el: Node) =>
  !!viewer && !!(viewer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);

/** A dialog, menu or list opened over the viewer, ignoring those playing their exit. */
const layerAbove = (viewer: HTMLElement | undefined) =>
  [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
    ),
  ].some((el) => !el.closest("[inert]") && above(viewer, el));

/** A video's size, or a wide frame's while it isn't known. */
const videoSize = (m?: ExternalItem) => ({ width: m?.width || 1600, height: m?.height || 900 });
const slide = (m: ExternalItem): SlideData =>
  m.kind !== "image"
    ? { type: "video", src: m.url, msrc: m.thumbnail, ...videoSize(m), alt: m.title }
    : {
        src: m.url,
        msrc: m.thumbnail,
        width: m.width ?? 0,
        height: m.height ?? 0,
        alt: m.title,
      };

/**
 * The viewer for media from an outside source, as Studio's own: the media between two solid bars,
 * the title and place in the header, the caller's actions in the bottom bar, and details beside it on
 * desktop or in a sheet on phones.
 */
export function ExternalViewer(props: {
  items: ExternalItem[];
  start: number;
  /** The items belong together, as a model's previews do, so their thumbnails show under the media. */
  strip?: boolean;
  /** The bar's actions for the item at `index`, by name. */
  actions?: (index: number) => ExternalAction[];
  /** What a browsed item offers in their place: its first part by name, then Like, Dislike and ⋯. */
  offer?: (index: number) => Offer;
  details?: (index: number) => JSX.Element;
  /** What Details chooses about the item, pinned under them while they scroll. */
  detailActions?: (index: number) => JSX.Element;
  /** Called with the index shown as it changes, so the caller can load more at the end. */
  onChange?: (index: number) => void;
  onClose: () => void;
  /** The layer it takes when opened from a popup, which lies over dialogs: a z-index token. */
  layer?: string;
}) {
  const layer = () => props.layer ?? "var(--z-index-overlay)";
  const [index, setIndex] = createSignal(untrack(() => props.start));
  const [ui, setUi] = createSignal(true);
  const [sheet, setSheet] = createSignal(false);
  const [started, setStarted] = createSignal(false, { ownedWrite: true });
  /** The shown slide's video, which the controls play. */
  const [video, setVideo] = createSignal<HTMLVideoElement | undefined>(undefined, {
    ownedWrite: true,
  });
  /** The shown picture's key while it still loads, or sharpens to its original once zoomed. */
  const [sharpening, setSharpening] = createSignal<string | undefined>(undefined, {
    ownedWrite: true,
  });
  /** Each loaded clip's own size, by its item's key. */
  const [sizes, setSizes] = createSignal<Record<string, { width: number; height: number }>>(
    {},
    { ownedWrite: true },
  );
  // Beside the media only with room for it, so portrait tablets keep the whole width for the media.
  const panel = () => !!props.details && roomy() && wide();
  const showDetails = () => (roomy() ? togglePanel() : setSheet(true));
  let pswp: PhotoSwipe | undefined;
  const zoom = zoomShortcuts(() => pswp);
  /** The first item's key, which tells a list that grew from another one. */
  let shownKey: string | undefined;
  const item = () => props.items[index()];
  const offer = () => props.offer?.(index());
  const actions = () => props.actions?.(index()) ?? [];
  const itemAt = (i: number) => props.items[i];
  const changed = (i: number) => props.onChange?.(i);
  const closed = () => props.onClose();

  function show() {
    // One opened over another, as a reference's is, leaves that one showing.
    const beneath = viewing();
    setViewing(true);
    shownKey = props.items[0]?.key;
    const viewer = new PhotoSwipe({
      ...viewerOptions(
        props.items.map(slide),
        props.start,
        () => (untrack(panel) ? PANEL : 0),
        // Desktop gives the hidden bars' space to the media; a phone keeps it.
        () => (untrack(ui) || !desktop() ? untrack(bars) : undefined),
      ),
    });
    pswp = viewer;
    swipeToPage(viewer);
    // Sizes come from the loaded picture; a video plays as a plain element.
    // oxlint-disable-next-line solid/reactivity
    viewer.on("contentLoad", (e) => {
      const data = itemAt(e.content.index);
      if (!data || (data.kind === "image" && e.content.data.width)) return;
      e.preventDefault();
      if (data.kind === "image") {
        // Measured first, over its thumbnail, as a slide made without its size would stretch it.
        const img = Object.assign(new Image(), { src: data.url });
        img.onload = () => {
          e.content.data.width = img.naturalWidth;
          e.content.data.height = img.naturalHeight;
          const show = () => pswp === viewer && viewer.refreshSlideContent(e.content.index);
          if (viewer.opener.isOpen) show();
          else viewer.on("openingAnimationEnd", show);
        };
        img.onerror = () => e.content.onError();
        return;
      }
      const v = document.createElement("video");
      const native = !!data.stream && !!v.canPlayType("application/vnd.apple.mpegurl");
      Object.assign(v, {
        src: native ? data.stream : data.url,
        poster: data.thumbnail,
        muted: sound.muted,
        loop: true,
        playsInline: true,
        preload: "metadata",
      });
      v.className = "pointer-events-none size-full object-contain";
      // A sound plays from its own stage.
      v.hidden = data.kind === "audio";
      // A source may name no size, or another than the clip's own; the clip's sizes its slide and
      // the box its controls sit on, so they keep to its picture.
      v.addEventListener("loadedmetadata", () => {
        noteLength(data.key, v);
        const { content } = e;
        if (!v.videoWidth || (content.width === v.videoWidth && content.height === v.videoHeight))
          return;
        content.width = content.data.width = v.videoWidth;
        content.height = content.data.height = v.videoHeight;
        setSizes((sizes) => ({
          ...sizes,
          [data.key]: { width: v.videoWidth, height: v.videoHeight },
        }));
        const slide = content.slide;
        if (!slide) return;
        slide.width = v.videoWidth;
        slide.height = v.videoHeight;
        slide.resize();
      });
      e.content.element = document.createElement("div");
      e.content.element.dataset.media = "";
      e.content.element.append(v);
      e.content.onLoaded();
    });
    // Zooming in swaps a display copy for its original, which stays in place until that loads.
    // oxlint-disable-next-line solid/reactivity
    viewer.on("zoomPanUpdate", ({ slide }) => {
      if (slide === viewer.currSlide) setZoom(slide.currZoomLevel);
      const img = slide.content.element;
      const original = itemAt(slide.index)?.original;
      if (!original || !(img instanceof HTMLImageElement)) return;
      if (slide.currZoomLevel > slide.zoomLevels.initial && !img.src.endsWith(original)) {
        img.src = original;
        const key = itemAt(slide.index)?.key;
        setSharpening(key);
        const done = () => untrack(sharpening) === key && setSharpening(undefined);
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      }
    });
    // oxlint-disable-next-line solid/reactivity
    viewer.on("contentActivate", ({ content }) => {
      setZoom(content.slide?.currZoomLevel ?? 0);
      setSharpening(
        content.isImageContent() && content.state !== "loaded"
          ? itemAt(content.index)?.key
          : undefined,
      );
      const v = content.element?.querySelector("video") ?? undefined;
      if (v) play(v);
      setVideo(v);
    });
    viewer.on("contentDeactivate", ({ content }) =>
      content.element?.querySelector("video")?.pause(),
    );
    viewer.on("contentDestroy", ({ content }) => releaseVideo(content.element));
    viewer.on("loadComplete", ({ content }) => {
      if (content.index === viewer.currIndex && content.isImageContent()) setSharpening(undefined);
    });
    // oxlint-disable-next-line solid/reactivity
    viewer.on("change", () => {
      setIndex(viewer.currIndex);
      changed(viewer.currIndex);
    });
    // oxlint-disable-next-line solid/reactivity
    viewer.on("close", () => {
      pauseAll(viewer);
      setSharpening(undefined);
      // Taken away by its caller rather than closed.
      if (pswp !== viewer) return;
      pswp = undefined;
      closed();
    });
    // As Studio's viewer: a phone's tap hides the bars and a swipe up shows Details; a desktop click
    // well beside the media closes. A double tap undoes its first tap's toggle and zooms.
    let uiBefore = true;
    const beside = besideMedia(viewer);
    viewerGestures(viewer, {
      onTap: (onMedia) => {
        if (desktop()) {
          if (!onMedia && beside()) viewer.close();
          return;
        }
        uiBefore = untrack(ui);
        setUi(!uiBefore);
      },
      onDoubleTap: (x, y) => {
        if (!desktop()) setUi(uiBefore);
        if (viewer.currSlide?.isZoomable()) viewer.currSlide.toggleZoom({ x, y });
      },
      onSwipe: (up) => {
        if (!up || !props.details) return;
        setUi(true);
        showDetails();
      },
      onVerticalDrag: () => false,
    });
    // Bars measured or changed while it opened.
    viewer.on("openingAnimationEnd", () => viewer.updateSize(true));
    viewer.init();
    viewer.element?.classList.add("pswp--ui-visible");
    // Level with dialogs and sheets, so each opened later lies over it: the viewer over the model it
    // came from, then its bars, then a phone's Details.
    viewer.element?.style.setProperty("pointer-events", "auto");
    viewer.element?.style.setProperty("z-index", untrack(layer));
    // Over a modal sheet, which makes all outside it inert: Kobalte leaves its top layer alone.
    if (untrack(() => props.layer)) viewer.element?.setAttribute("data-kb-top-layer", "");
    setStarted(true);
    viewer.element?.setAttribute("role", "dialog");
    // Leave aria-modal unset so the sibling chrome and Details portal stays in the accessibility tree.
    viewer.element?.setAttribute("aria-label", "Viewer");
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      // A field in the viewer's own Details keeps its keys; one left focused in the layer beneath,
      // such as a picker's search, doesn't: the top layer alone answers, so Escape closes only it.
      if (isTyping(e.target) && above(viewer.element, e.target as Node)) return;
      // A dialog, such as the composer, or a menu opened over the viewer answers its own keys.
      if (!untrack(sheet) && layerAbove(viewer.element)) return;
      const hit = zoom.find((z) => z.keys.split(" or ").includes(e.key));
      const v = untrack(video);
      if (v && e.shiftKey && e.key === "ArrowLeft") skip(v, -SKIP);
      else if (v && e.shiftKey && e.key === "ArrowRight") skip(v, SKIP);
      else if (v && e.key === " " && !(e.target as Element).closest?.("button, a")) {
        if (v.paused) play(v);
        else v.pause();
      } else if (e.key === SHORTCUTS.Viewer.like.keys && untrack(offer)?.collections[0]?.onSelect)
        untrack(offer)!.collections[0]!.onSelect!();
      else if (e.key === SHORTCUTS.Viewer.dislike.keys && untrack(offer)) hideItem(untrack(offer)!);
      else if (e.key === "ArrowLeft") pswp?.prev();
      else if (e.key === "ArrowRight") pswp?.next();
      else if (e.key === "Escape" && untrack(sheet)) setSheet(false);
      else if (e.key === "Escape" && !untrack(ui)) setUi(true);
      else if (e.key === "Escape") pswp?.close();
      else if (e.key === SHORTCUTS.Viewer.alone.keys) setUi(!untrack(ui));
      else if (e.key === SHORTCUTS.Viewer.details.keys && props.details) showDetails();
      else if (hit) hit.run();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", keys, true);
    return () => {
      window.removeEventListener("keydown", keys, true);
      const open = pswp;
      pswp = undefined;
      open?.destroy();
      setViewing(beneath);
    };
  }
  // Back closes the viewer before what it opened over.
  useBack(
    () => true,
    () => pswp?.close(),
  );
  // A memo, as an effect runs again whenever what it reads does, which would open it anew.
  const any = createMemo(() => props.items.length > 0);
  createEffect(any, (ready) => {
    if (ready) return untrack(show);
  });

  // Pages joining the list reach the open viewer's end; another list, such as a model's other
  // version, takes its place from the first.
  createEffect(
    () => props.items,
    (items) => {
      const source = pswp?.options.dataSource as SlideData[] | undefined;
      if (!pswp || !source || !items.length) return;
      if (items[0]!.key === shownKey) {
        if (items.length <= source.length) return;
        source.push(...items.slice(source.length).map(slide));
        pswp.refreshSlideContent(source.length - 1);
        // Its arrows go by the count they last heard of.
        return void pswp.dispatch("change");
      }
      shownKey = items[0]!.key;
      source.splice(0, source.length, ...items.map(slide));
      pswp.contentLoader.destroy();
      pswp.goTo(0);
      for (const i of [0, 1]) pswp.refreshSlideContent(i);
    },
  );
  createEffect(video, (v) => {
    setPlaying(() => v);
    return () => setPlaying(undefined);
  });
  createEffect(ui, (on) => {
    pswp?.element?.classList.toggle("pswp--ui-visible", on);
  });
  // The media keeps between the bars and clear of the panel, as does the Next arrow.
  createEffect(
    () => [panel(), desktop() && ui(), bars()] as const,
    ([on]) => {
      if (pswp?.opener.isOpen) pswp.updateSize(true);
      const next = pswp?.element?.querySelector<HTMLElement>(".pswp__button--arrow--next");
      if (next) next.style.right = on ? `${PANEL}px` : "";
    },
  );

  const strip = () => !!props.strip && props.items.length > 1;
  const Sign = (sign: { when: boolean }) => (
    <Show when={sign.when}>
      <div
        data-theme="dark"
        class="pointer-events-none fixed left-0"
        style={{
          top: `${bars().top}px`,
          bottom: `${bars().bottom}px`,
          right: `${panel() ? PANEL : 0}px`,
          "z-index": layer(),
        }}
      >
        <LoadingSign class="top-3 right-3" />
      </div>
    </Show>
  );

  return (
    <Show when={started()}>
      <Portal>
        {/* A sound's stage stays in Full Screen too. */}
        <Show when={item()?.stage}>
          {(stage) => (
            <div
              data-theme="dark"
              data-preset={document.documentElement.dataset.preset}
              data-viewer
              data-kb-top-layer={props.layer ? "" : undefined}
              class="pointer-events-none fixed left-0 text-on-media"
              style={{
                top: `${bars().top}px`,
                bottom: `${bars().bottom}px`,
                right: `${panel() ? PANEL : 0}px`,
                "z-index": layer(),
              }}
            >
              {stage()(video())}
            </div>
          )}
        </Show>
        {/* Dark, as the viewer is in either scheme. */}
        <div
          data-theme="dark"
          data-preset={document.documentElement.dataset.preset}
          // Its bars belong to the viewer's layer, for what closes on a press outside itself.
          data-viewer
          data-kb-top-layer={props.layer ? "" : undefined}
          class={[
            "pointer-events-none fixed inset-0 text-on-media transition-opacity duration-(--duration-fast)",
            { "opacity-0 [&_*]:pointer-events-none!": !ui() },
          ]}
          style={{ "z-index": layer() }}
        >
          {/* A video's controls sit on its picture, as in Studio's viewer. */}
          <Show when={item()?.kind !== "audio" && video()} keyed>
            {(v) => (
              <MediaBox
                {...(sizes()[item()?.key ?? ""] ?? videoSize(item()))}
                right={panel() ? PANEL : 0}
                foot={strip() ? STRIP_HEIGHT : undefined}
              >
                <VideoControls
                  video={v}
                  muted={sound.muted}
                  onMute={(muted) => saveSound({ muted })}
                  skipKeys={{ back: "Shift+ArrowLeft", forward: "Shift+ArrowRight" }}
                  class="pointer-events-auto"
                />
              </MediaBox>
            )}
          </Show>
          <header
            data-chrome
            ref={trackBar("top")}
            class="pointer-events-auto absolute inset-x-0 top-0 flex min-h-12 items-center gap-0.5 border-b border-border bg-background px-1 pt-[calc(env(safe-area-inset-top)+--spacing(1))] pb-1"
          >
            <NoticeSlot class="min-w-0 flex-1 px-3">
              {/* Two lines, each truncating, as the main viewer's heading. */}
              <p class="min-w-0 flex-1 text-sm">
                <span class="block truncate font-medium">{item()?.title}</span>
                <Show when={item()?.subtitle}>
                  <span class="block truncate text-xs opacity-60 tabular-nums">
                    {item()!.subtitle}
                  </span>
                </Show>
              </p>
            </NoticeSlot>
            <Show when={props.items.length > 1}>
              <span
                role="status"
                aria-label="Current Result"
                class="shrink-0 px-1 text-xs opacity-60 tabular-nums"
              >
                {index() + 1} / {props.items.length}
              </span>
            </Show>
            {/* A phone's tap on the media is its Full Screen. */}
            <Show when={desktop()}>
              <ActionButton
                label="Full Screen"
                keys={SHORTCUTS.Viewer.alone.keys}
                onClick={() => setUi(false)}
              >
                <Icon of={Maximize} />
              </ActionButton>
            </Show>
            <Show when={props.details}>
              <ActionButton
                label="Details"
                keys={SHORTCUTS.Viewer.details.keys}
                on={roomy() ? panel() : undefined}
                onClick={showDetails}
              >
                <Icon of={Info} />
              </ActionButton>
            </Show>
            <Show when={desktop()}>
              <ActionButton label="Close" onClick={() => pswp?.close()}>
                <Icon of={X} />
              </ActionButton>
            </Show>
          </header>
          <div
            data-chrome
            ref={trackBar("bottom")}
            class={[
              "pointer-events-auto absolute bottom-0 left-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]",
              // With no action to hold, the bar goes and the media takes its room.
              { hidden: !actions().length && !offer() },
            ]}
            style={{ right: panel() ? `${PANEL}px` : 0 }}
          >
            <Show when={strip()}>
              <div class="pointer-events-none absolute inset-x-0 bottom-full flex justify-center p-2">
                <ThumbsStrip items={props.items} at={index()} onPick={(i) => pswp?.goTo(i)} />
              </div>
            </Show>
            {/* Its own short row, as these aren't Studio's items until imported. */}
            <div class="@container/bar flex items-center px-1 py-1">
              <div class="flex-1 basis-0" />
              <div role="toolbar" class="flex min-w-0 items-center justify-center gap-0.5">
                <For each={actions()} keyed={(a) => a.label}>
                  {(a) => (
                    // A portrait tablet has no room for eight names.
                    <BarAction action={a()} compact={!roomy()} />
                  )}
                </For>
                <Show when={offer()}>{(o) => <OfferBar offer={o()} compact={!roomy()} />}</Show>
              </div>
              {/* Zoom at the right while there is room, as the main viewer's. */}
              <div class="flex flex-1 basis-0 justify-end">
                <Show when={desktop() && item()?.kind === "image"}>
                  <div class="hidden @5xl/bar:block">
                    <ZoomControls by={zoom} />
                  </div>
                </Show>
              </div>
            </div>
          </div>
          <Show when={panel()}>
            <aside
              aria-label="Details"
              class="pointer-events-auto absolute right-0 bottom-0 flex animate-view-enter flex-col border-l border-border bg-background text-foreground"
              // Below the header, which spans the whole screen, as the main viewer's.
              style={{ width: `${PANEL}px`, top: `${bars().top}px` }}
            >
              <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-6 select-text">
                {props.details!(index())}
              </div>
              <div class="flex shrink-0 gap-2 border-t border-border px-4 py-3 *:min-w-0 *:flex-1 empty:hidden">
                {props.detailActions?.(index())}
              </div>
            </aside>
          </Show>
        </div>
        {/* Media still loading says so quietly in its place's corner, with the bars hidden too. */}
        <Show when={video()} keyed fallback={<Sign when={!!sharpening()} />}>
          {(v) => {
            const clip = useLoading();
            clip.video(v);
            return <Sign when={clip.loading()} />;
          }}
        </Show>
      </Portal>
      {/* Beside the chrome's portal, as a portal within it gets no delegated clicks. */}
      <Show when={!roomy() && props.details}>
        {(details) => (
          <Sheet
            open={sheet()}
            onOpenChange={setSheet}
            title="Details"
            footer={props.detailActions?.(index())}
          >
            <div class="select-text">{details()(index())}</div>
          </Sheet>
        )}
      </Show>
    </Show>
  );
}
