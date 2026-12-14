import { useLocation, useNavigate, useParams } from "@solidjs/router";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { viewerGestures } from "../../lib/gestures";
import { persisted } from "../../lib/persisted";
import { RATING_KEYS, useShortcuts } from "../../lib/shortcuts";
import { burst } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { cachedMedia, fetchItem, lastCreated, useMarks, useMediaList } from "../../queries/media";
import { useModels } from "../../queries/models";
import { recreate } from "../composer/draft";
import { useItemActions } from "../gallery/actions";
import { followTile, revealTile } from "../gallery/reveal";
import { choices, filterOf, transient, type Kind } from "../gallery/state";
import { DetailsSheet, PANEL, ViewerChrome } from "./chrome";
import { sideShortcuts } from "./compare";
import { closeViewer, scopeFilter, viewerPath, viewerScope } from "./link";
import { onDeleted, stepAway, useLiveItem } from "./live";
import { extend, later, loaded, loadNear } from "./paging";
import { usePosition } from "./position";
import { ready } from "./rows";
import {
  modal,
  besideMedia,
  onSlide,
  slide,
  slideContent,
  viewerOptions,
  zoomShortcuts,
} from "./slides";
import { comparing } from "./strip";
import { togglePlay } from "./video";

const [layout, saveLayout] = persisted("viewer", { panel: false, strip: false });

/** The full-bleed PhotoSwipe viewer over the gallery, one route per item. */
export default function Viewer() {
  const location = useLocation(),
    navigate = useNavigate(),
    params = useParams(),
    models = useModels(),
    jobs = useQueueJobs(),
    marks = useMarks();
  const kind = (): Kind => (location.pathname.startsWith("/videos") ? "video" : "image");
  const scope = viewerScope(location.search);
  const source = useMediaList(
    () => scopeFilter(scope) ?? filterOf(kind(), choices(kind()), transient(kind())),
  );
  const paged = createMemo(() => loaded(source));
  const [list, setList] = createSignal<StoreMedia[]>([], { ownedWrite: true });
  // The bars come in as the media starts zooming from its tile, not over the grid before it.
  const [ui, setUi] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  const [prompting, setPrompting] = createSignal(false);
  const [last, setLast] = createSignal(false);
  const [video, setVideo] = createSignal<HTMLVideoElement>();
  // Run Again's job and the item it was started on: its progress shows only over that item.
  const [following, setFollowing] = createSignal<{ job: StoreJob; on: number }>();
  const id = () => Number(params.id);
  const position = usePosition(kind, paged, id, () => source.hasNextPage, !!scope);
  const item = useLiveItem(id, list);
  const wide = () => desktop() && layout.panel;
  const together = () => !!item() && comparing(item()!);
  const offered = () => !!item()?.comparisonId;
  const job = () => {
    const f = following();
    return f?.on === id() ? (ready(jobs)?.find((j) => j.id === f.job.id) ?? f.job) : undefined;
  };
  const follow = (job: StoreJob, on = untrack(id)) => setFollowing({ job, on });
  const toggleStrip = () => saveLayout({ strip: !layout.strip });
  const actions = useItemActions({
    onJob: (j) => follow(j, j.parentId),
    frameAt: () => video()?.currentTime ?? 0,
  });
  let pswp: PhotoSwipe | undefined,
    items: StoreMedia[] = [];
  const zoom = zoomShortcuts(() => pswp);
  const loadMore = () => pswp && loadNear(source, pswp.currIndex, items.length);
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
      i = pswp.potentialIndex + 1;
      items.splice(i, 0, m);
      (pswp.options.dataSource as SlideData[]).splice(i, 0, slide(m));
      setList([...items]);
      for (let k = i; k < i + 3; k++) pswp.refreshSlideContent(k);
    }
    pswp?.goTo(i);
  };

  // Opens once the list loads, as a tap from the grid would; an item past it is fetched alone.
  const listed = createMemo(() => !source.isPending);
  createEffect(listed, (ready) => {
    if (!ready) return;
    const pages = untrack(paged);
    const start = pages.find((m) => m.id === untrack(id)) ?? cachedMedia(untrack(id));
    if (start) return show(start, pages);
    let close: (() => void) | undefined,
      stale = false;
    fetchItem(untrack(id)).then(
      (m) => stale || (close = show(m, pages)),
      () => stale || closeViewer(navigate, kind(), scope),
    );
    return () => ((stale = true), close?.());
  });

  function show(start: StoreMedia, pages: StoreMedia[]) {
    // The list is taken once, so starring or hiding never reshuffles an open viewer.
    items = pages.some((m) => m.id === start.id) ? pages : [start];
    setList(items);
    const viewer = new PhotoSwipe(
      viewerOptions(
        items.map(slide),
        items.indexOf(start),
        () => (layout.panel ? PANEL : 0),
        () => layout.strip,
      ),
    );
    pswp = viewer;
    slideContent(viewer, () => items, setVideo);
    onSlide(viewer, (i) => {
      navigate(viewerPath(items[i], scope), { replace: true, scroll: false });
      if (!scope) followTile(items[i].id);
      setLast(i === items.length - 1);
      loadNear(source, i, items.length);
    });
    viewer.on("close", () => {
      if (!pswp) return;
      const m = items[viewer.potentialIndex];
      pswp = undefined;
      closeViewer(navigate, m.kind, scope);
      // Closing refreshes a Viewed filter, which what was just viewed now changes, and focuses the tile it came from.
      if (!scope && choices(kind()).viewed) void source.refetch();
      if (!scope) requestAnimationFrame(() => revealTile(m.id));
    });
    // A tap toggles the UI at once; a double tap undoes that, then zooms in at the point or back out, as do the pinch and
    // the wheel. On desktop a click well beside the media closes; near misses within 32 px are ignored.
    let uiBefore = true;
    const beside = besideMedia(viewer);
    viewerGestures(viewer, {
      onTap: (onMedia) => {
        if (!onMedia && desktop()) {
          if (beside()) viewer.close();
          return;
        }
        uiBefore = ui();
        setUi(!uiBefore);
      },
      onDoubleTap: (x, y) => {
        setUi(uiBefore);
        if (viewer.currSlide?.isZoomable()) viewer.currSlide.toggleZoom({ x, y });
      },
      onSwipe: (up) => {
        if (!up) return;
        setUi(true);
        showDetails();
      },
      onVerticalDrag: () => false,
    });
    viewer.on("openingAnimationStart", () => setUi(true));
    viewer.init();
    modal(viewer);
    placeArrow(wide());
    return () => {
      const open = pswp;
      pswp = undefined;
      open?.close();
    };
  }

  createEffect(paged, (pages) => {
    if (!pswp) return;
    extend(pswp, items, later(items, pages));
    setList([...items]);
    loadMore();
  });
  createEffect(id, (n) => {
    const m = items.find((x) => x.id === n) ?? cachedMedia(n);
    if (pswp && m && items[pswp.potentialIndex]?.id !== n) goTo(m);
  });
  createEffect(ui, (on) => {
    pswp?.element?.classList.toggle("pswp--ui-visible", on);
  });
  // The Next arrow stays clear of the details panel.
  const placeArrow = (on: boolean) => {
    const next = pswp?.element?.querySelector<HTMLElement>(".pswp__button--arrow--next");
    if (next) next.style.right = on ? `${PANEL}px` : "";
  };
  createEffect(
    () => [wide(), layout.strip] as const,
    ([on]) => {
      pswp?.updateSize(true);
      placeArrow(on);
    },
  );
  onDeleted(item, () => pswp && stepAway(pswp, items.length));
  // Marked viewed after 800 ms on an item.
  createEffect(item, (m) => {
    if (!m || m.viewedAt) return;
    const t = setTimeout(() => void marks.mutate({ id: m.id, marks: { viewed: true } }), 800);
    return () => clearTimeout(t);
  });
  // Run Again follows in place: progress over its item, then its result if that item still shows.
  createEffect(lastCreated, (m) => {
    const f = untrack(following);
    if (!m || !f || m.parentId !== f.job.parentId) return;
    setFollowing();
    if (f.on === untrack(id)) goTo(m);
  });

  useShortcuts("Viewer", [
    ...sideShortcuts(together, offered, (by) => (by < 0 ? pswp?.prev() : pswp?.next())),
    { keys: RATING_KEYS.like, label: "Like", run: () => item() && star(item()!) },
    { keys: RATING_KEYS.dislike, label: "Dislike", run: () => item() && actions.hide(item()!) },
    { keys: "e", label: "Edit", run: () => openMenu("edit") },
    {
      keys: RATING_KEYS.upscale,
      label: "Upscale or Show Upscale",
      run: () =>
        item()?.upscaleId
          ? navigate(viewerPath({ ...item()!, id: item()!.upscaleId! }, scope), { replace: true })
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
    { keys: "k or  ", label: "Play or Pause", run: () => togglePlay(video()) },
    { keys: "c", label: "Media Alone", run: () => setUi(!ui()) },
    { keys: "t", label: "Thumbnails", run: toggleStrip },
    { keys: RATING_KEYS.details, label: "Details", run: showDetails },
    { keys: "Delete", label: "Delete", run: () => item() && actions.remove(item()!) },
    ...zoom,
    {
      keys: "Escape",
      label: "Close Details, Then the Viewer",
      run: () =>
        prompting()
          ? setPrompting(false)
          : sheet()
            ? setSheet(false)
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
            strip={layout.strip}
            onStrip={toggleStrip}
            zoom={zoom}
            onClose={() => pswp?.close()}
            onPick={goTo}
            onRun={(j) => follow(j)}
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
