import { useNavigate, useParams } from "@solidjs/router";
import { Portal } from "@solidjs/web";
import { PanelRightClose, X } from "lucide";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import type { StoreJob } from "studio-web/types";

import { api } from "../../api/client";
import { fileUrl, paramsOf, placeholder, posterUrl, thumbUrl, type Media } from "../../api/media";
import { timeLabel, dayLabel, duration } from "../../lib/format";
import { viewerGestures } from "../../lib/gestures";
import { persisted } from "../../lib/persisted";
import { useShortcuts } from "../../lib/shortcuts";
import { burst } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { cachedMedia, lastCreated, useMarks, useMediaList } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { recreate } from "../composer/draft";
import { useItemActions } from "../gallery/actions";
import { choices, filterOf, transient, type Kind } from "../gallery/state";
import { ViewerBar } from "./bar";
import { Details } from "./details";
import { viewerPath } from "./link";
import { Strip } from "./strip";
import { sound, VideoControls } from "./video";

const PANEL = 384;
const ORIGINS: Record<string, string> = {
  composer: "",
  dream: "Dream",
  chat: "Chat",
  mcp: "MCP",
  upload: "Upload",
};
const [layout, saveLayout] = persisted("viewer", { panel: true });
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

const slide = (m: Media): SlideData =>
  m.kind === "video"
    ? {
        type: "video",
        src: fileUrl(m),
        msrc: posterUrl(m),
        width: m.width,
        height: m.height,
        alt: m.title,
      }
    : { src: fileUrl(m), msrc: thumbUrl(m), width: m.width, height: m.height, alt: m.title };

/** The full-bleed PhotoSwipe viewer over the gallery, one route per item. */
export default function Viewer() {
  const params = useParams();
  const navigate = useNavigate();
  const kind = (): Kind => (location.pathname.startsWith("/next/videos") ? "video" : "image");
  const source = useMediaList(() => filterOf(kind(), choices(kind()), transient(kind())));
  const models = useModels(),
    jobs = useQueueJobs(),
    marks = useMarks();
  const [list, setList] = createSignal<Media[]>([], { ownedWrite: true });
  const [ui, setUi] = createSignal(true);
  const [strip, setStrip] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  const [video, setVideo] = createSignal<HTMLVideoElement>();
  const [following, setFollowing] = createSignal<StoreJob>();
  const id = () => Number(params.id);
  const item = createMemo(() => list().find((m) => m.id === id()) ?? cachedMedia(id()));
  const wide = () => desktop() && layout.panel;
  const job = () => {
    const f = following();
    return f && (ready(jobs)?.find((j) => j.id === f.id) ?? f);
  };
  const actions = useItemActions({
    onJob: (j) => setFollowing(j),
    frameAt: () => video()?.currentTime ?? 0,
  });
  let pswp: PhotoSwipe | undefined,
    items: Media[] = [];

  const openMenu = (name: string) =>
    document.querySelector<HTMLElement>(`[data-menu="${name}"]`)?.click();
  const star = (m: Media, x = innerWidth / 2, y = innerHeight / 2) => {
    actions.star(m);
    burst(x, y, m.verdict !== "like");
  };
  const showDetails = () => (desktop() ? saveLayout({ panel: !layout.panel }) : setSheet(true));
  const goTo = (m: Media) => {
    let i = items.findIndex((x) => x.id === m.id);
    // An item outside the list (a version, a new result) joins it after the current one.
    if (i < 0 && pswp) {
      i = pswp.currIndex + 1;
      items.splice(i, 0, m);
      (pswp.options.dataSource as SlideData[]).splice(i, 0, slide(m));
      setList([...items]);
      for (let k = i; k < i + 3; k++) pswp.refreshSlideContent(k);
    }
    pswp?.goTo(i);
  };

  // Opens once the list has loaded, so a cold deep link opens like a tap from the grid; an item
  // beyond the loaded pages is fetched on its own.
  const listed = createMemo(() => !source.isPending);
  createEffect(listed, (ready) => {
    if (!ready) return;
    const pages = untrack(() =>
      source.isSuccess ? (source.data?.pages.flatMap((p) => p.items ?? []) ?? []) : [],
    );
    const start = pages.find((m) => m.id === untrack(id)) ?? cachedMedia(untrack(id));
    if (start) return show(start, pages);
    let close: (() => void) | undefined;
    api.request("GET /api/media/{id}", { params: { id: String(untrack(id)) } }).then(
      (m) => {
        close = show(m as Media, pages);
      },
      () => navigate(kind() === "video" ? "/videos" : "/images", { replace: true }),
    );
    return () => close?.();
  });

  function show(start: Media, pages: Media[]) {
    // The list is taken once, so starring or hiding never reshuffles an open viewer.
    items = pages.some((m) => m.id === start.id)
      ? pages.filter((m) => !m.deletedAt || m.id === start.id)
      : [start];
    setList(items);
    const viewer = new PhotoSwipe({
      dataSource: items.map(slide),
      index: items.indexOf(start),
      bgOpacity: 1,
      loop: false,
      preload: [2, 2],
      showHideAnimationType: "zoom",
      showAnimationDuration: 250,
      hideAnimationDuration: 250,
      // Our own tap handling replaces PhotoSwipe's tap delay, double-tap zoom and click-to-close.
      tapAction: false,
      doubleTapAction: false,
      imageClickAction: false,
      bgClickAction: false,
      clickToCloseNonZoomable: false,
      arrowPrev: desktop(),
      arrowNext: desktop(),
      trapFocus: true,
      returnFocus: true,
      wheelToZoom: true,
      zoom: false,
      close: false,
      counter: false,
      arrowKeys: false,
      escKey: false,
      paddingFn: () =>
        desktop()
          ? { top: 72, bottom: 212, left: 24, right: layout.panel ? PANEL + 24 : 24 }
          : { top: 0, bottom: 0, left: 0, right: 0 },
    });
    pswp = viewer;
    viewer.on("contentLoad", (e) => {
      if (e.content.type !== "video") return;
      e.preventDefault();
      const v = Object.assign(document.createElement("video"), {
        src: e.content.data.src!,
        poster: e.content.data.msrc!,
        muted: sound.muted,
        loop: true,
        playsInline: true,
        autoplay: !!e.content.slide?.isActive,
      });
      v.className = "pointer-events-none size-full";
      e.content.element = document.createElement("div");
      e.content.element.dataset.media = "";
      e.content.element.append(v);
      e.content.onLoaded();
    });
    viewer.on("contentActivate", ({ content }) => {
      const v = content.element?.querySelector("video") ?? undefined;
      if (v) {
        v.muted = sound.muted;
        void v.play().catch(() => {
          v.muted = true;
          return v.play().catch(() => {});
        });
      }
      setVideo(v);
    });
    viewer.on("contentDeactivate", ({ content }) =>
      content.element?.querySelector("video")?.pause(),
    );
    viewer.addFilter("placeholderSrc", (src, content) => src || placeholder(items[content.index]));
    viewer.addFilter("thumbEl", (el, _data, i) => {
      const img = document.querySelector<HTMLElement>(`[data-id="${items[i].id}"] img`),
        r = img?.getBoundingClientRect();
      return r && r.bottom > 0 && r.top < innerHeight ? img! : el!;
    });
    viewer.on("change", () => {
      navigate(viewerPath(items[viewer.currIndex]), { replace: true, scroll: false });
      // Stepping near the end pages more of the gallery in.
      if (viewer.currIndex > items.length - 4 && source.hasNextPage && !source.isFetchingNextPage)
        void source.fetchNextPage();
    });
    viewer.on("close", () => {
      if (!pswp) return;
      const m = items[viewer.currIndex];
      pswp = undefined;
      navigate(m.kind === "video" ? "/videos" : "/images");
      // Closing focuses the tile it came from.
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-id="${m.id}"]`)?.focus({ preventScroll: true }),
      );
    });

    // A tap toggles the UI at once; a double tap undoes that and stars. On desktop a click well
    // beside the media closes; near misses within 32 px are ignored.
    let uiBefore = true,
      at = { x: 0, y: 0 };
    viewer.on("pointerUp", ({ originalEvent: e }) => {
      at = { x: e.clientX, y: e.clientY };
    });
    viewerGestures(viewer, {
      onTap: (onMedia) => {
        if (!onMedia && desktop()) {
          const r = viewer.currSlide?.holderElement
            ?.querySelector(".pswp__img, [data-media]")
            ?.getBoundingClientRect();
          const near =
            r &&
            at.x > r.left - 32 &&
            at.x < r.right + 32 &&
            at.y > r.top - 32 &&
            at.y < r.bottom + 32;
          if (!near) viewer.close();
          return;
        }
        uiBefore = ui();
        setUi(!uiBefore);
      },
      onDoubleTap: (x, y) => {
        setUi(uiBefore);
        star(items[viewer.currIndex], x, y);
      },
      onSwipe: (up) => {
        if (!up) return void setStrip(false);
        setUi(true);
        if (strip() || desktop()) showDetails();
        else setStrip(true);
      },
      onVerticalDrag: () => strip(),
    });
    viewer.init();
    viewer.element?.classList.add("pswp--ui-visible");
    placeArrow(wide());
    return () => {
      const open = pswp;
      pswp = undefined;
      open?.close();
    };
  }

  // New pages join the open list at its end.
  createEffect(
    () => (source.isSuccess ? (source.data?.pages.flatMap((p) => p.items ?? []) ?? []) : []),
    (pages) => {
      if (!pswp) return;
      const more = pages.filter(
        (m) =>
          !m.deletedAt &&
          !items.some((x) => x.id === m.id) &&
          m.createdAt < items.at(-1)!.createdAt,
      );
      if (!more.length) return;
      items.push(...more);
      (pswp.options.dataSource as SlideData[]).push(...more.map(slide));
      setList([...items]);
    },
  );
  // Links to another item move the open viewer.
  createEffect(id, (n) => {
    const m = items.find((x) => x.id === n) ?? cachedMedia(n);
    if (pswp && m && items[pswp.currIndex]?.id !== n) goTo(m);
  });
  createEffect(ui, (on) => {
    pswp?.element?.classList.toggle("pswp--ui-visible", on);
  });
  // The Next arrow stays clear of the details panel.
  const placeArrow = (on: boolean) => {
    const next = pswp?.element?.querySelector<HTMLElement>(".pswp__button--arrow--next");
    if (next) next.style.right = on ? `${PANEL}px` : "";
  };
  createEffect(wide, (on) => {
    pswp?.updateSize(true);
    placeArrow(on);
  });
  // Marked viewed after 800 ms on an item.
  createEffect(item, (m) => {
    if (!m || m.viewedAt) return;
    const t = setTimeout(() => void marks.mutate({ id: m.id, marks: { viewed: true } }), 800);
    return () => clearTimeout(t);
  });
  // Run Again follows in place: progress over the media, then its result.
  createEffect(lastCreated, (m) => {
    const f = untrack(following);
    if (!m || !f || m.parentId !== f.parentId) return;
    setFollowing();
    goTo(m);
  });

  useShortcuts("Viewer", [
    { keys: "ArrowLeft", label: "Previous", run: () => pswp?.prev() },
    { keys: "ArrowRight", label: "Next", run: () => pswp?.next() },
    { keys: "f", label: "Star", run: () => item() && star(item()!) },
    { keys: "d", label: "Hide", run: () => item() && actions.hide(item()!) },
    { keys: "e", label: "Edit", run: () => openMenu("edit") },
    {
      keys: "u",
      label: "Upscale or Show Upscale",
      run: () =>
        item()?.upscaleId
          ? navigate(viewerPath({ id: item()!.upscaleId!, kind: item()!.kind }))
          : openMenu("upscale"),
    },
    { keys: "r", label: "Run Again", run: () => item()?.prompt && actions.again(item()!) },
    {
      keys: "p",
      label: "Open in Composer",
      run: () => {
        if (item()) {
          recreate(item()!);
          navigate("/create");
        }
      },
    },
    { keys: "c", label: "Media Alone", run: () => setUi(!ui()) },
    { keys: "ArrowUp", label: "Details", run: showDetails },
    { keys: "Delete", label: "Delete", run: () => item() && actions.remove(item()!) },
    {
      keys: "+ or =",
      label: "Zoom In",
      run: () => pswp?.currSlide && pswp.zoomTo(pswp.currSlide.currZoomLevel * 1.5),
    },
    {
      keys: "-",
      label: "Zoom Out",
      run: () => pswp?.currSlide && pswp.zoomTo(pswp.currSlide.currZoomLevel / 1.5),
    },
    {
      keys: "0",
      label: "Fit",
      run: () => pswp?.currSlide && pswp.zoomTo(pswp.currSlide.zoomLevels.fit),
    },
    {
      keys: "Escape",
      label: "Close Details, Then the Viewer",
      run: () =>
        sheet()
          ? setSheet(false)
          : strip()
            ? setStrip(false)
            : wide()
              ? saveLayout({ panel: false })
              : pswp?.close(),
    },
  ]);

  const meta = (m: Media) =>
    [
      ORIGINS[m.origin],
      m.model && modelName(ready(models), m.model),
      paramsOf(m).steps && `${paramsOf(m).steps} steps`,
      `${m.width}×${m.height}`,
      m.duration ? duration(m.duration) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Show when={item()}>
      {(it) => (
        <Portal>
          <div
            class={[
              "pointer-events-none fixed inset-0 z-[45] text-white transition-opacity duration-150",
              { "opacity-0 [&_*]:pointer-events-none!": !ui() },
            ]}
          >
            <div
              class="absolute inset-x-0 top-0 flex items-start gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:pt-3"
              style={{ right: wide() ? `${PANEL}px` : 0 }}
            >
              <ActionButton label="Close" class="bg-[#121212]" onClick={() => pswp?.close()}>
                <Icon of={X} />
              </ActionButton>
              <div class="pointer-events-auto min-w-0 rounded-3xl bg-[#121212]/90 px-4 py-1.5">
                <p class="truncate text-sm font-medium">
                  {it().title}
                  <span class="font-normal text-white/60">
                    {" "}
                    · {timeLabel(it().createdAt)}, {dayLabel(it().createdAt)}
                  </span>
                </p>
                <p class="truncate text-xs text-white/60 tabular-nums">{meta(it())}</p>
              </div>
            </div>
            <Show when={job()}>
              {(j) => (
                <div
                  class="pointer-events-auto absolute top-1/2 left-1/2 w-64 -translate-1/2 space-y-2 rounded-xl bg-[#121212]/90 p-4 text-sm"
                  style={{ "margin-left": wide() ? `-${PANEL / 2}px` : 0 }}
                >
                  <p class="font-medium">
                    {j().status === "failed"
                      ? "Run Failed"
                      : j().status === "queued"
                        ? `Run Again · Waiting, ${j().queuePosition || 1} in Line`
                        : `Running Again · ${Math.round(j().progress * 100)}%`}
                  </p>
                  <Progress value={Math.round(j().progress * 100)} label="Run Again" />
                </div>
              )}
            </Show>
            <div
              class="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:gap-3 md:pb-5"
              style={{ right: wide() ? `${PANEL}px` : 0 }}
            >
              <Show when={video()} keyed>
                {(v) => <VideoControls video={v} />}
              </Show>
              <Show when={strip() || desktop()}>
                <Strip list={list()} item={it()} onPick={goTo} />
              </Show>
              <ViewerBar
                item={it()}
                actions={actions}
                onStar={() => star(it())}
                onDetails={showDetails}
              />
            </div>
            <Show when={wide()}>
              <aside
                aria-label="Details"
                class="pointer-events-auto absolute inset-y-0 right-0 flex flex-col border-l border-border bg-surface text-foreground"
                style={{ width: `${PANEL}px` }}
              >
                <div class="flex h-14 shrink-0 items-center justify-between px-4 text-sm font-medium">
                  Details
                  <ActionButton
                    label="Hide Details"
                    class="text-foreground! hover:bg-default!"
                    onClick={() => saveLayout({ panel: false })}
                  >
                    <Icon of={PanelRightClose} />
                  </ActionButton>
                </div>
                <div class="min-h-0 overflow-y-auto px-4 pb-6">
                  <Details item={it()} />
                </div>
              </aside>
            </Show>
          </div>
          <Show when={!desktop()}>
            <Sheet open={sheet()} onOpenChange={setSheet} title="Details" snaps={[0, 0.45]}>
              <Details item={it()} />
            </Sheet>
          </Show>
        </Portal>
      )}
    </Show>
  );
}
