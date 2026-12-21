import { Portal, type JSX } from "@solidjs/web";
import { Info, X } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";

import { useBack } from "../../lib/back";
import { viewerGestures } from "../../lib/gestures";
import { sound } from "../../lib/sound";
import { desktop, wide as roomy } from "../../lib/viewport";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { Sheet } from "../../ui/sheet";
import { PANEL } from "../viewer/chrome";
import { bars, togglePanel, trackBar, wide } from "../viewer/layout";
import {
  besideMedia,
  pauseAll,
  releaseVideo,
  viewerOptions,
  zoomShortcuts,
} from "../viewer/slides";
import { swipeToPage } from "../viewer/zoom";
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

export type ExternalAction = {
  label: string;
  icon: JSX.Element;
  /** Runs the action, unless it opens `items` as a menu. */
  run?: () => unknown;
  items?: () => MenuItem[];
  /** Runs as its menu is about to open. */
  onOpen?: () => void;
  busy?: boolean;
  /** Shows as a toggle, shaded while on. */
  on?: boolean;
  /** Actions in a row with the same group sit together; `create` names its own where there's room. */
  group?: string;
};

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** An open dialog, menu or list other than the viewer itself, ignoring those playing their exit. */
const layerAbove = (viewer: HTMLElement | undefined) =>
  [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
    ),
  ].some((el) => el !== viewer && !el.closest("[inert]"));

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

/** One action of the bar: named in the create group, else an icon; a menu where it has rows. */
function Action(props: { action: ExternalAction }) {
  const named = () => props.action.group === "create";
  const button = (p: object) => (
    <Show
      when={named()}
      fallback={
        <ActionButton
          {...p}
          label={props.action.label}
          on={props.action.on}
          class="aria-pressed:bg-on-media/15"
          disabled={props.action.busy}
        >
          {props.action.icon}
        </ActionButton>
      }
    >
      <NamedAction
        {...p}
        label={props.action.label}
        icon={props.action.icon}
        menu={!!props.action.items}
        disabled={props.action.busy}
      />
    </Show>
  );
  return (
    <Show when={props.action.items} fallback={button({ onClick: () => props.action.run?.() })}>
      {(items) => (
        <span
          class="contents"
          onPointerOver={() => props.action.onOpen?.()}
          onFocusIn={() => props.action.onOpen?.()}
          onClick={() => props.action.onOpen?.()}
        >
          <Menu
            label={props.action.label}
            placement={named() ? "top-start" : "top-end"}
            items={items()}
            trigger={button}
          />
        </span>
      )}
    </Show>
  );
}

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
  const [started, setStarted] = createSignal(false, { ownedWrite: true });
  // Beside the media only with room for it, so portrait tablets keep the whole width for the media.
  const panel = () => !!props.details && roomy() && wide();
  const showDetails = () => (roomy() ? togglePanel() : setSheet(true));
  let pswp: PhotoSwipe | undefined;
  const item = () => props.items[index()];
  const actions = () => props.actions(index());
  const groups = createMemo(() =>
    actions().reduce<ExternalAction[][]>((all, a) => {
      const last = all.at(-1);
      if (last && last[0]!.group === a.group) last.push(a);
      else all.push([a]);
      return all;
    }, []),
  );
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
    viewer.on("contentDestroy", ({ content }) => releaseVideo(content.element));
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
    viewer.element?.style.setProperty("z-index", "var(--z-index-overlay)");
    setStarted(true);
    viewer.element?.setAttribute("role", "dialog");
    // Leave aria-modal unset so the sibling chrome and Details portal stays in the accessibility tree.
    viewer.element?.setAttribute("aria-label", "Viewer");
    const zoom = zoomShortcuts(() => pswp);
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || typing(e.target)) return;
      // A dialog or menu opened over the viewer answers its own Escape.
      if (e.key === "Escape" && !untrack(sheet) && layerAbove(viewer.element)) return;
      const hit = zoom.find((z) => z.keys.split(" or ").includes(e.key));
      if (e.key === "ArrowLeft") pswp?.prev();
      else if (e.key === "ArrowRight") pswp?.next();
      else if (e.key === "Escape" && untrack(sheet)) setSheet(false);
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
    <Show when={started()}>
      <Portal>
        {/* Dark, as the viewer is in either scheme. */}
        <div
          data-theme="dark"
          data-preset={document.documentElement.dataset.preset}
          class={[
            "pointer-events-none fixed inset-0 z-(--z-index-overlay) text-on-media transition-opacity duration-(--duration-fast)",
            { "opacity-0 [&_*]:pointer-events-none!": !ui() },
          ]}
        >
          <header
            data-chrome
            ref={trackBar("top")}
            class="pointer-events-auto absolute inset-x-0 top-0 flex min-h-12 items-center gap-0.5 border-b border-border bg-background px-1 pt-[calc(env(safe-area-inset-top)+--spacing(1))] pb-1"
            style={{ right: panel() ? `${PANEL}px` : 0 }}
          >
            <NoticeSlot class="min-w-0 flex-1 px-3">
              <p class="min-w-0 flex-1 truncate px-3 text-sm">
                <span class="font-medium">{item()?.title}</span>
                <Show when={item()?.subtitle}>
                  <span class="opacity-60"> · {item()!.subtitle}</span>
                </Show>
              </p>
            </NoticeSlot>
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
                on={roomy() ? panel() : undefined}
                class="aria-pressed:bg-on-media/15"
                onClick={showDetails}
              >
                <Icon of={Info} />
              </ActionButton>
            </Show>
            {/* A phone swipes down or goes back instead. */}
            <Show when={desktop()}>
              <ActionButton label="Close" onClick={() => pswp?.close()}>
                <Icon of={X} />
              </ActionButton>
            </Show>
          </header>
          <div
            data-chrome
            ref={trackBar("bottom")}
            class="pointer-events-auto absolute bottom-0 left-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]"
            style={{ right: panel() ? `${PANEL}px` : 0 }}
          >
            {/* As the gallery viewer's bar: the create menus by name, then the rest as icons, by group. */}
            <div class={["flex w-full py-1", desktop() ? "px-14" : "px-1"]}>
              <div class="@container flex min-w-0 flex-1 justify-center">
                <div role="toolbar" class="flex flex-wrap items-center justify-center gap-2">
                  <For each={groups()} keyed={false}>
                    {(group) => (
                      <div class="flex flex-wrap items-center justify-center gap-0.5">
                        <For each={group()} keyed={false}>
                          {(a) => <Action action={a()} />}
                        </For>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </div>
          </div>
          <Show when={panel()}>
            <aside
              aria-label="Details"
              class="pointer-events-auto absolute inset-y-0 right-0 animate-view-enter overflow-y-auto border-l border-border bg-background px-4 pt-4 pb-6 text-foreground"
              style={{ width: `${PANEL}px` }}
            >
              {props.details!(index())}
            </aside>
          </Show>
        </div>
      </Portal>
      {/* Beside the chrome's portal, as a portal within it gets no delegated clicks. */}
      <Show when={!roomy() && props.details}>
        {(details) => (
          <Sheet open={sheet()} onOpenChange={setSheet} title="Details">
            {details()(index())}
          </Sheet>
        )}
      </Show>
    </Show>
  );
}
