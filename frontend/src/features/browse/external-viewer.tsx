import { Portal, type JSX } from "@solidjs/web";
import { Info, X, type IconNode } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { useBack } from "../../lib/back";
import { viewerGestures } from "../../lib/gestures";
import { desktop } from "../../lib/viewport";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { PANEL } from "../viewer/chrome";
import { bars, setBars, togglePanel, wide } from "../viewer/layout";
import { besideMedia, pauseAll, viewerOptions, zoomShortcuts } from "../viewer/slides";
import { sound } from "../viewer/video";
import { setViewing } from "./open";

/** One image or video of an outside source, shown in the viewer without being in the Library. */
export type ExternalItem = {
  key: string;
  kind: "image" | "video";
  url: string;
  /** A video's HLS playlist, played where the browser can. */
  stream?: string;
  thumbnail: string;
  /** The picture's size where the source gives it; otherwise it comes once loaded. */
  width?: number;
  height?: number;
  title: string;
  subtitle?: string;
};

type ExternalAction = {
  label: string;
  icon: IconNode;
  run: () => unknown;
  busy?: boolean;
  /** Shows as a toggle, filled while on. */
  on?: boolean;
};

const slide = (m: ExternalItem): SlideData =>
  m.kind === "video"
    ? { type: "video", src: m.url, msrc: m.thumbnail, width: 1600, height: 900, alt: m.title }
    : {
        src: m.url,
        msrc: m.thumbnail,
        width: m.width ?? 0,
        height: m.height ?? 0,
        alt: m.title,
      };

const measure = (el: HTMLElement, edge: "top" | "bottom") =>
  new ResizeObserver(() => setBars((b) => ({ ...b, [edge]: el.offsetHeight }))).observe(el);

/**
 * The viewer for media from an outside source, as Studio's own: the media between two solid bars,
 * the title and place in the header, the caller's actions in the bottom bar, and details beside it on
 * desktop or in a sheet on phones.
 */
export function ExternalViewer(props: {
  items: ExternalItem[];
  start: number;
  actions: (index: number) => ExternalAction[];
  details?: (index: number) => JSX.Element;
  /** Called with the index shown as it changes, so the caller can load more at the end. */
  onChange?: (index: number) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = createSignal(untrack(() => props.start));
  const [ui, setUi] = createSignal(true);
  const [sheet, setSheet] = createSignal(false);
  const panel = () => !!props.details && wide();
  const showDetails = () => (desktop() ? togglePanel() : setSheet(true));
  let pswp: PhotoSwipe | undefined;
  const item = () => props.items[index()];
  const itemAt = (i: number) => props.items[i];
  const changed = (i: number) => props.onChange?.(i);
  const closed = () => props.onClose();

  function show() {
    setViewing(true);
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
        controls: true,
        preload: "metadata",
      });
      v.className = "size-full object-contain";
      e.content.element = document.createElement("div");
      e.content.element.dataset.media = "";
      e.content.element.append(v);
      e.content.onLoaded();
    });
    viewer.on(
      "contentActivate",
      ({ content }) =>
        void content.element
          ?.querySelector("video")
          ?.play()
          .catch(() => {}),
    );
    viewer.on("contentDeactivate", ({ content }) =>
      content.element?.querySelector("video")?.pause(),
    );
    // oxlint-disable-next-line solid/reactivity
    viewer.on("change", () => {
      setIndex(viewer.currIndex);
      changed(viewer.currIndex);
    });
    // oxlint-disable-next-line solid/reactivity
    viewer.on("close", () => {
      pauseAll(viewer);
      pswp = undefined;
      closed();
    });
    // As Studio's viewer: a phone's tap hides the bars and a swipe up shows Details; a desktop click
    // well beside the media closes.
    const beside = besideMedia(viewer);
    viewerGestures(viewer, {
      onTap: (onMedia) => {
        if (!desktop()) setUi(!ui());
        else if (!onMedia && beside()) viewer.close();
      },
      onDoubleTap: (x, y) => {
        if (viewer.currSlide?.isZoomable()) viewer.currSlide.toggleZoom({ x, y });
      },
      onSwipe: (up) => {
        if (up && props.details) showDetails();
      },
      onVerticalDrag: () => false,
    });
    viewer.init();
    viewer.element?.classList.add("pswp--ui-visible");
    // Above a modal dialog (z 100000), which also stops pointer events outside itself.
    viewer.element?.style.setProperty("pointer-events", "auto");
    viewer.element?.style.setProperty("z-index", "100002");
    viewer.element?.setAttribute("role", "dialog");
    // Leave aria-modal unset so the sibling chrome and Details portal stays in the accessibility tree.
    viewer.element?.setAttribute("aria-label", "Viewer");
    const zoom = zoomShortcuts(() => pswp);
    const keys = (e: KeyboardEvent) => {
      const hit = zoom.find((z) => z.keys.split(" or ").includes(e.key));
      if (e.key === "ArrowLeft") pswp?.prev();
      else if (e.key === "ArrowRight") pswp?.next();
      else if (e.key === "Escape") pswp?.close();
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
      setViewing(false);
    };
  }
  // Back closes the viewer before what it opened over.
  useBack(
    () => true,
    () => pswp?.close(),
  );
  createEffect(
    () => props.items.length > 0,
    (ready) => {
      if (ready) return untrack(show);
    },
  );

  // Pages joining the list reach the open viewer's end.
  createEffect(
    () => props.items.length,
    (n) => {
      const source = pswp?.options.dataSource as SlideData[] | undefined;
      if (!source || n <= source.length) return;
      source.push(...props.items.slice(source.length).map(slide));
      pswp?.refreshSlideContent(source.length - 1);
    },
  );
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

  return (
    <Portal>
      {/* Dark, as the viewer is in either scheme. */}
      <div
        data-theme="dark"
        class={[
          "pointer-events-none fixed inset-0 z-[100003] text-on-media transition-opacity duration-(--duration-fast)",
          { "opacity-0 [&_*]:pointer-events-none!": !ui() },
        ]}
      >
        <header
          data-chrome
          ref={(el) => measure(el, "top")}
          class="pointer-events-auto absolute inset-x-0 top-0 flex min-h-12 items-center gap-0.5 border-b border-border bg-background px-1 pt-[env(safe-area-inset-top)]"
        >
          <p class="min-w-0 flex-1 truncate px-3 text-sm">
            <span class="font-medium">{item()?.title}</span>
            <Show when={item()?.subtitle}>
              <span class="opacity-60"> · {item()!.subtitle}</span>
            </Show>
          </p>
          <span
            role="status"
            aria-label="Current Result"
            class="shrink-0 px-1 text-xs opacity-60 tabular-nums"
          >
            {index() + 1} / {props.items.length}
          </span>
          <Show when={props.details}>
            <ActionButton
              label="Details"
              on={desktop() ? panel() : undefined}
              class="aria-pressed:bg-on-media/15"
              onClick={showDetails}
            >
              <Icon of={Info} />
            </ActionButton>
          </Show>
        </header>
        <div
          data-chrome
          ref={(el) => measure(el, "bottom")}
          class="@container pointer-events-auto absolute bottom-0 left-0 border-t border-border bg-background pb-(--safe-bottom)"
          style={{ right: panel() ? `${PANEL}px` : 0 }}
        >
          <div role="toolbar" class="flex flex-wrap items-center justify-center gap-0.5 px-1">
            <For each={props.actions(index())} keyed={false}>
              {(a) => (
                <NamedAction
                  label={a().label}
                  icon={<Icon of={a().icon} class={{ "fill-current": !!a().on }} />}
                  on={a().on}
                  class="aria-pressed:bg-on-media/15"
                  disabled={a().busy}
                  onClick={() => a().run()}
                />
              )}
            </For>
          </div>
        </div>
        {/* Desktop's panel under the header, or a phone's sheet, within the viewer's layer. */}
        <Show when={desktop() ? panel() : props.details && sheet()}>
          <aside
            aria-label="Details"
            class={[
              "pointer-events-auto absolute right-0 bottom-0 overflow-y-auto bg-background px-4 pb-6 text-foreground",
              desktop() ? "border-l border-border pt-4" : "left-0 max-h-7/10 rounded-t-3xl",
            ]}
            style={desktop() ? { width: `${PANEL}px`, top: `${bars().top}px` } : undefined}
          >
            <Show when={!desktop()}>
              <div class="flex h-12 items-center justify-between text-sm font-medium">
                Details
                <ActionButton label="Hide Details" onClick={() => setSheet(false)}>
                  <Icon of={X} />
                </ActionButton>
              </div>
            </Show>
            {props.details!(index())}
          </aside>
        </Show>
      </div>
    </Portal>
  );
}
