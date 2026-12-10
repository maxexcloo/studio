import { useLocation, useNavigate, useParams } from "@solidjs/router";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { viewerGestures } from "../../lib/gestures";
import { persisted } from "../../lib/persisted";
import { useShortcuts } from "../../lib/shortcuts";
import { burst } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { cachedMedia, fetchItem, lastCreated, useMarks, useMediaList } from "../../queries/media";
import { useModels } from "../../queries/models";
import { recreate } from "../composer/draft";
import { useItemActions } from "../gallery/actions";
import { choices, filterOf, transient, type Kind } from "../gallery/state";
import { local } from "../settings/local";
import { DetailsSheet, PANEL, ViewerChrome } from "./chrome";
import { viewerPath } from "./link";
import { usePosition } from "./position";
import { ready } from "./rows";
import { modal, slide, slideContent, viewerOptions, zoomShortcuts } from "./slides";

const [layout, saveLayout] = persisted("viewer", { panel: true });

/** The full-bleed PhotoSwipe viewer over the gallery, one route per item. */
export default function Viewer() {
  const location = useLocation(),
    navigate = useNavigate(),
    params = useParams(),
    models = useModels(),
    jobs = useQueueJobs(),
    marks = useMarks();
  const kind = (): Kind => (location.pathname.startsWith("/videos") ? "video" : "image");
  const source = useMediaList(() => filterOf(kind(), choices(kind()), transient(kind())));
  const [list, setList] = createSignal<StoreMedia[]>([], { ownedWrite: true });
  const [ui, setUi] = createSignal(true);
  const [strip, setStrip] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  const [prompting, setPrompting] = createSignal(false);
  const [last, setLast] = createSignal(false);
  const [video, setVideo] = createSignal<HTMLVideoElement>();
  const [following, setFollowing] = createSignal<StoreJob>();
  const id = () => Number(params.id);
  const position = usePosition(kind, list, id);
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
    items: StoreMedia[] = [];
  const openMenu = (name: string) =>
    document.querySelector<HTMLElement>(`[data-menu="${name}"]`)?.click();
  const star = (m: StoreMedia, x = innerWidth / 2, y = innerHeight / 2) => {
    actions.star(m);
    burst(x, y, m.verdict !== "star");
  };
  const showDetails = () => (desktop() ? saveLayout({ panel: !layout.panel }) : setSheet(true));
  const goTo = (m: StoreMedia) => {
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
    let close: (() => void) | undefined,
      stale = false;
    fetchItem(untrack(id)).then(
      (m) => stale || (close = show(m, pages)),
      () => stale || navigate(kind() === "video" ? "/videos" : "/images", { replace: true }),
    );
    return () => ((stale = true), close?.());
  });

  function show(start: StoreMedia, pages: StoreMedia[]) {
    // The list is taken once, so starring or hiding never reshuffles an open viewer.
    items = pages.some((m) => m.id === start.id)
      ? pages.filter((m) => !m.deletedAt || m.id === start.id)
      : [start];
    setList(items);
    const viewer = new PhotoSwipe(
      viewerOptions(items.map(slide), items.indexOf(start), () => (layout.panel ? PANEL : 0)),
    );
    pswp = viewer;
    slideContent(viewer, () => items, setVideo);
    viewer.on("change", () => {
      navigate(viewerPath(items[viewer.currIndex]), { replace: true, scroll: false });
      setLast(viewer.currIndex === items.length - 1);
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

    // A tap toggles the UI at once; a double tap undoes that, then stars or zooms. On desktop a click well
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
        if (local.doubleTapStar) star(items[viewer.currIndex], x, y);
        else viewer.currSlide?.toggleZoom({ x, y });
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
    modal(viewer);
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
    { keys: "/", label: "Edit Prompt", run: () => item()?.prompt && setPrompting(true) },
    { keys: "c", label: "Media Alone", run: () => setUi(!ui()) },
    { keys: "ArrowUp", label: "Details", run: showDetails },
    { keys: "Delete", label: "Delete", run: () => item() && actions.remove(item()!) },
    ...zoomShortcuts(() => pswp),
    {
      keys: "Escape",
      label: "Close Details, Then the Viewer",
      run: () =>
        prompting()
          ? setPrompting(false)
          : sheet()
            ? setSheet(false)
            : strip()
              ? setStrip(false)
              : wide()
                ? saveLayout({ panel: false })
                : pswp?.close(),
    },
  ]);

  return (
    <Show when={item()}>
      {(it) => (
        <>
          <ViewerChrome
            item={it()}
            list={list()}
            position={position()}
            models={ready(models)}
            actions={actions}
            job={job()}
            video={video()}
            ui={ui()}
            wide={wide()}
            strip={strip()}
            onClose={() => pswp?.close()}
            onHidePanel={() => saveLayout({ panel: false })}
            onPick={goTo}
            onRun={setFollowing}
            onStar={() => star(it())}
            onDetails={showDetails}
            prompting={prompting()}
            retry={
              last() && source.isFetchNextPageError ? () => void source.fetchNextPage() : undefined
            }
            onPrompt={setPrompting}
          />
          <DetailsSheet item={it()} open={sheet()} onOpenChange={setSheet} />
        </>
      )}
    </Show>
  );
}
