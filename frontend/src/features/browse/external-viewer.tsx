import type { JSX } from "@solidjs/web";
import type { IconNode } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";

import { setPlaying, setViewing, viewing } from "../../app/browse/browsing";
import { StripRow, StripThumb } from "../../app/viewer/strip-row";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { play, releaseVideo } from "../../lib/playback/play";
import { sound } from "../../lib/playback/sound";
import { desktop, wide as roomy } from "../../lib/screen/viewport";
import { useOverlay } from "../../ui/layers/overlay";
import { useVideoLoading } from "../../ui/marks/loading-sign";
import { SKIP, skip } from "../../ui/media/video-controls";
import type { MenuItem } from "../../ui/menus/menu";
import { bars, togglePanel, wide } from "../viewer/stage/layout";
import { PANEL, placeArrow, useViewerLayout, ViewerShell } from "../viewer/stage/shell";
import {
  bindViewerGestures,
  pauseAll,
  syncSlideZoom,
  syncZoom,
  viewerOptions,
  zoomShortcuts,
} from "../viewer/stage/slides";
import { swipeToPage } from "../viewer/stage/zoom";
import { BarAction } from "./bar-action";
import { noteLength } from "./inline-video";
import { hideItem, type Offer } from "./offer";
import { OfferBar } from "./offer-bar";

/** One image, video or sound shown in the viewer without its Library item's actions, such as an outside source's. */
export type ExternalItem = {
  key: string;
  /** What it belongs to, such as its post, whose items alone the strip shows with it. */
  set?: string;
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
  subtitle?: string | (() => JSX.Element);
  /** What a sound shows between the bars, given the element that plays it. */
  stage?: (player: HTMLVideoElement | undefined) => JSX.Element;
};

export type ExternalAction = {
  label: string;
  /** What its bar and menus sort it by, where the label changes as it is used (`Import`, then `Show in Gallery`). */
  slot?: string;
  /** The icon itself, drawn anew wherever the action shows, as one drawn twice leaves the first blank. */
  icon: IconNode;
  run: () => unknown;
  /** Its choices, which a press opens in place of `run`, as the main viewer's create menus. */
  items?: () => MenuItem[];
  /** A press runs it though it has choices, which then open with a hold or a right click. */
  direct?: boolean;
  busy?: boolean;
  /** Shows as a toggle, shaded while on. */
  on?: boolean;
};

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
  /** Items that belong together, as a model's previews or a post's do, show their thumbnails under the media. */
  strip?: boolean;
  /** The bar's actions for the item at `index`, by name. */
  actions?: (index: number) => ExternalAction[];
  /** What a browsed item offers in their place: its first part by name, then Like, Dislike and ⋯. */
  offer?: (index: number) => Offer | undefined;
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
  const [started, setStarted] = createSignal(false);
  /** The shown slide's video, which the controls play. */
  const [video, setVideo] = createSignal<HTMLVideoElement | undefined>(undefined);
  const buffering = useVideoLoading(video);
  /** The shown picture's key while it still loads, or sharpens to its original once zoomed. */
  const [sharpening, setSharpening] = createSignal<string | undefined>(undefined);
  /** Each loaded clip's own size, by its item's key. */
  const [sizes, setSizes] = createSignal<Record<string, { width: number; height: number }>>({});
  // Beside the media only with room for it, so portrait tablets keep the whole width for the media.
  const panel = () => !!props.details && roomy() && wide();
  const showDetails = () => (roomy() ? togglePanel() : setSheet(true));
  let pswp: PhotoSwipe | undefined;
  const zoom = zoomShortcuts(() => pswp);
  /** The keys currently held by the open PhotoSwipe dataSource. */
  let shownKeys: string[] = [];
  const item = () => props.items[index()];
  const offer = () => props.offer?.(index());
  const actions = () => props.actions?.(index()) ?? [];
  const itemAt = (i: number) => untrack(() => props.items[i]);
  const changed = (i: number) => props.onChange?.(i);
  const closed = () => props.onClose();

  function show() {
    // One opened over another, as a reference's is, leaves that one showing.
    const beneath = viewing();
    setViewing(true);
    shownKeys = props.items.map((m) => m.key);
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
          const refresh = () => pswp === viewer && viewer.refreshSlideContent(e.content.index);
          if (viewer.opener.isOpen) refresh();
          else viewer.on("openingAnimationEnd", refresh);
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
        setSizes((s) => ({ ...s, [data.key]: { width: v.videoWidth, height: v.videoHeight } }));
        if (!content.slide) return;
        content.slide.width = v.videoWidth;
        content.slide.height = v.videoHeight;
        content.slide.resize();
      });
      e.content.element = document.createElement("div");
      e.content.element.dataset.media = "";
      e.content.element.append(v);
      e.content.onLoaded();
    });
    syncZoom(
      viewer,
      (i) => itemAt(i)?.original,
      (i) => setSharpening(i === undefined ? undefined : itemAt(i)?.key),
    );
    // oxlint-disable-next-line solid/reactivity
    viewer.on("contentActivate", ({ content }) => {
      syncSlideZoom(content.slide);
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
    bindViewerGestures(viewer, ui, setUi, props.details ? showDetails : undefined);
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
    placeArrow(viewer, untrack(panel));
    setStarted(true);
    viewer.element?.setAttribute("role", "dialog");
    // Leave aria-modal unset so the sibling chrome and Details portal stays in the accessibility tree.
    viewer.element?.setAttribute("aria-label", "Viewer");
    return () => {
      const open = pswp;
      pswp = undefined;
      open?.destroy();
      setViewing(beneath);
    };
  }

  // Back and notification-driven closes unwind the viewer before what it opened over.
  useOverlay(
    () => true,
    () => pswp?.close(),
    { layer: true },
  );
  // A memo, as an effect runs again whenever what it reads does, which would open it anew.
  const any = createMemo(() => props.items.length > 0);
  createEffect(any, (ready) => {
    if (ready) return untrack(show);
  });

  // Pages joining the list reach the open viewer's end; another list, such as a model's other
  // version or a post's set, takes its place while keeping the shown item centred when present.
  createEffect(
    () => props.items,
    (items) => {
      const source = pswp?.options.dataSource as SlideData[] | undefined;
      if (!pswp || !source || !items.length) return;
      const samePrefix =
        shownKeys.length > 0 &&
        items.length >= shownKeys.length &&
        shownKeys.every((k, i) => items[i]?.key === k);
      if (samePrefix) {
        if (items.length === shownKeys.length) return;
        source.push(...items.slice(shownKeys.length).map(slide));
        shownKeys = items.map((m) => m.key);
        pswp.refreshSlideContent(source.length - 1);
        // Its arrows go by the count they last heard of.
        return void pswp.dispatch("change");
      }
      const currentKey = shownKeys[untrack(index)];
      const keep = currentKey ? items.findIndex((m) => m.key === currentKey) : -1;
      const target = keep >= 0 ? keep : 0;
      shownKeys = items.map((m) => m.key);
      source.splice(0, source.length, ...items.map(slide));
      pswp.contentLoader.destroy();
      pswp.goTo(target);
      setIndex(target);
      for (const i of new Set([
        Math.max(0, target - 1),
        target,
        Math.min(items.length - 1, target + 1),
      ]))
        pswp.refreshSlideContent(i);
    },
  );
  createEffect(video, (v) => {
    setPlaying(() => v);
    return () => setPlaying(undefined);
  });
  useViewerLayout(() => pswp, panel, ui);

  const k = SHORTCUTS.Viewer;
  useShortcuts(
    "Viewer",
    () => {
      if (!started()) return [];
      return [
        ...(video()
          ? [
              { ...k.back, run: () => video() && skip(video()!, -SKIP) },
              { ...k.forward, run: () => video() && skip(video()!, SKIP) },
              {
                ...k.play,
                run: () => {
                  const v = video();
                  if (!v) return;
                  if (v.paused) play(v);
                  else v.pause();
                },
              },
            ]
          : []),
        ...(offer() ? [{ ...k.like, run: () => offer()?.like() }] : []),
        ...(offer() ? [{ ...k.dislike, run: () => offer() && hideItem(offer()!) }] : []),
        { ...k.previous, run: () => pswp?.prev() },
        { ...k.next, run: () => pswp?.next() },
        { ...k.alone, run: () => setUi(!untrack(ui)) },
        ...(props.details ? [{ ...k.details, run: showDetails }] : []),
        ...zoom,
        { ...k.close, run: () => (!untrack(ui) ? setUi(true) : pswp?.close()) },
      ];
    },
    { above: () => pswp?.element },
  );

  /** The strip's items, each with its place among them all. */
  const strip = createMemo(() => {
    if (!props.strip) return [];
    const set = item()?.set;
    return props.items.flatMap((m, at) => (m.set === set ? [{ m, at }] : []));
  });
  return (
    <Show when={started()}>
      <ViewerShell
        ui={ui()}
        panel={panel()}
        detailsSide={roomy()}
        layer={layer()}
        topLayer={!!props.layer}
        heading={
          <p class="min-w-0 flex-1 px-3 text-sm">
            <span class="block truncate font-medium">{item()?.title}</span>
            <Show when={item()?.subtitle}>
              {(sub) => (
                <span class="flex min-w-0 items-center gap-2 overflow-hidden text-xs opacity-65 tabular-nums">
                  {typeof sub() === "function" ? (
                    (sub() as () => JSX.Element)()
                  ) : (
                    <span class="truncate">{sub() as string}</span>
                  )}
                </span>
              )}
            </Show>
          </p>
        }
        position={props.items.length > 1 ? `${index() + 1} / ${props.items.length}` : undefined}
        onFullScreen={() => setUi(false)}
        onDetails={props.details ? showDetails : undefined}
        onClose={() => pswp?.close()}
        video={item()?.kind !== "audio" ? video() : undefined}
        videoSize={sizes()[item()?.key ?? ""] ?? videoSize(item())}
        stage={item()?.stage ? () => item()!.stage!(video()) : undefined}
        loading={video() ? buffering() : !!sharpening()}
        strip={
          strip().length > 1
            ? () => (
                <StripRow
                  at={strip().findIndex((s) => s.at === index())}
                  class="pointer-events-auto max-w-3xl"
                >
                  <For each={strip()} keyed={(s) => s.m.key}>
                    {(s, i) => (
                      <StripThumb
                        src={s().m.thumbnail}
                        label={`Preview ${i() + 1}`}
                        active={s().at === index()}
                        video={s().m.kind === "video"}
                        width={s().m.width}
                        height={s().m.height}
                        onPick={() => pswp?.goTo(s().at)}
                      />
                    )}
                  </For>
                </StripRow>
              )
            : undefined
        }
        hideBar={!actions().length && !offer()}
        bar={
          <div role="toolbar" class="flex min-w-0 flex-wrap items-center justify-center gap-0.5">
            <For each={actions()} keyed={(a) => a.label}>
              {(a) => (
                // A portrait tablet has no room for eight names.
                <BarAction action={a()} compact={!roomy()} />
              )}
            </For>
            <Show when={offer()}>{(o) => <OfferBar offer={o()} compact={!roomy()} />}</Show>
          </div>
        }
        zoom={zoom}
        showZoom={item()?.kind === "image"}
        zoomAt="5xl"
        details={props.details ? () => props.details!(index()) : undefined}
        detailActions={props.detailActions ? () => props.detailActions!(index()) : undefined}
        sheetOpen={sheet()}
        onSheetOpenChange={setSheet}
      />
    </Show>
  );
}

/**
 * Keeps a viewer's list growing as its listing loads more pages, never dropping items the listing
 * removes while the viewer is open (such as one hidden or unliked).
 */
export function useGrowingList<T extends { id: string | number }>(items: () => T[]) {
  const [list, setList] = createSignal(untrack(items));
  createEffect(items, (next) => {
    const have = new Set(untrack(list).map((item) => item.id));
    const more = next.filter((item) => !have.has(item.id));
    if (more.length) setList((current) => [...current, ...more]);
  });
  return list;
}
