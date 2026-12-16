import { Portal, type JSX } from "@solidjs/web";
import { Info, X, type IconNode } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { viewerGestures } from "../../lib/gestures";
import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { pauseAll, viewerOptions, zoomShortcuts } from "../viewer/slides";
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
  title: string;
  subtitle?: string;
};

export type ExternalAction = {
  label: string;
  icon: IconNode;
  run: () => unknown;
  busy?: boolean;
};

const slide = (m: ExternalItem): SlideData =>
  m.kind === "video"
    ? { type: "video", src: m.url, msrc: m.thumbnail, width: 1600, height: 900, alt: m.title }
    : { src: m.url, msrc: m.thumbnail, width: 0, height: 0, alt: m.title };

/**
 * The viewer's stage for media from an outside source: swipe, zoom, arrows and the same chrome,
 * with the caller's actions in the bottom bar and optional details in a sheet.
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
  const [details, setDetails] = createSignal(false);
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
        () => 0,
        () => undefined,
      ),
      paddingFn: () => ({ top: 56, bottom: 96, left: 8, right: 8 }),
    });
    pswp = viewer;
    // Sizes come from the loaded picture; a video plays as a plain element.
    // oxlint-disable-next-line solid/reactivity
    viewer.on("contentLoad", (e) => {
      const data = itemAt(e.content.index);
      if (!data || (data.kind === "image" && e.content.data.width)) return;
      e.preventDefault();
      if (data.kind === "image") {
        const img = Object.assign(new Image(), { src: data.url, alt: data.title });
        img.className = "pswp__img";
        e.content.element = img;
        img.onload = () => {
          e.content.data.width = img.naturalWidth;
          e.content.data.height = img.naturalHeight;
          e.content.width = img.naturalWidth;
          e.content.height = img.naturalHeight;
          e.content.onLoaded();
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
    viewerGestures(viewer, {
      onTap: () => setUi(!ui()),
      onDoubleTap: () => {},
      onSwipe: () => {},
      onVerticalDrag: () => false,
    });
    viewer.init();
    viewer.element?.classList.add("pswp--ui-visible");
    // Above a modal dialog (z 100000), which also stops pointer events outside itself.
    viewer.element?.style.setProperty("pointer-events", "auto");
    viewer.element?.style.setProperty("z-index", "100002");
    viewer.element?.setAttribute("role", "dialog");
    viewer.element?.setAttribute("aria-modal", "true");
    viewer.element?.setAttribute("aria-label", "Viewer");
    const zoom = zoomShortcuts(() => pswp);
    const keys = (e: KeyboardEvent) => {
      const hit = zoom.find((z) => z.keys.split(" or ").includes(e.key));
      if (e.key === "ArrowLeft") pswp?.prev();
      else if (e.key === "ArrowRight") pswp?.next();
      else if (e.key === "Escape" && details()) setDetails(false);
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

  return (
    <Portal>
      <div
        class={[
          "pointer-events-none fixed inset-0 z-[100003] text-on-media transition-opacity duration-(--duration-fast)",
          { "opacity-0 [&_*]:pointer-events-none!": !ui() },
        ]}
      >
        <div class="absolute inset-x-0 top-0 flex items-start gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:pt-3">
          <ActionButton
            label="Close"
            class="pointer-events-auto bg-chrome"
            onClick={() => pswp?.close()}
          >
            <Icon of={X} />
          </ActionButton>
          <Show when={item()}>
            {(it) => (
              <div class="pointer-events-auto min-w-0 rounded-lg bg-chrome/90 px-4 py-1.5">
                <p class="truncate text-sm font-medium">{it().title}</p>
                <Show when={it().subtitle}>
                  <p class="truncate text-xs text-on-media/60">{it().subtitle}</p>
                </Show>
              </div>
            )}
          </Show>
          <span role="status" aria-label="Current Result" class="sr-only">
            {index() + 1} / {props.items.length}
          </span>
        </div>
        <div class="absolute inset-x-0 bottom-0 flex justify-center px-2 pb-(--safe-bottom) md:pb-3">
          <ActionBar>
            <For each={props.actions(index())}>
              {(a) => (
                <ActionButton label={a.label} disabled={a.busy} onClick={() => a.run()}>
                  <Icon of={a.icon} />
                </ActionButton>
              )}
            </For>
            <Show when={props.details}>
              <ActionButton label="Details" onClick={() => setDetails(true)}>
                <Icon of={Info} />
              </ActionButton>
            </Show>
          </ActionBar>
        </div>
        <Show when={details() && props.details}>
          {(render) => (
            <aside
              aria-label="Details"
              class="pointer-events-auto absolute inset-x-0 bottom-0 flex max-h-[70%] flex-col rounded-t-2xl border-t border-border bg-surface text-foreground md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-96 md:rounded-none md:border-t-0 md:border-l"
            >
              <div class="flex h-12 shrink-0 items-center justify-between px-4 text-sm font-medium">
                Details
                <ActionButton
                  label="Hide Details"
                  class="text-foreground! hover:bg-default!"
                  onClick={() => setDetails(false)}
                >
                  <Icon of={X} />
                </ActionButton>
              </div>
              <div class="min-h-0 overflow-y-auto px-4 pb-6">{render()(index())}</div>
            </aside>
          )}
        </Show>
      </div>
    </Portal>
  );
}
