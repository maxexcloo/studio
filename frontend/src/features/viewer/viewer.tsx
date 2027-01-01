import { useLocation, useNavigate, useParams } from "@solidjs/router";
import PhotoSwipe, { type SlideData } from "photoswipe";
import { createEffect, createMemo, createSignal, flush, onCleanup, Show, untrack } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { choices, type Kind, kindAt } from "../../app/gallery/gallery-state";
import { useItemChoices } from "../../app/items/item-choices";
import { openShortcuts } from "../../app/pages/sheets";
import { useOpenComposer } from "../../app/viewer/over";
import {
  acceptable,
  closeViewer,
  keeping,
  listing,
  opening,
  setAcceptable,
  setLastShown,
  viewerPath,
  viewerScope,
} from "../../app/viewer/viewer-link";
import { burst } from "../../lib/gestures/taps";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { desktop } from "../../lib/screen/viewport";
import { noop, ready, reportError } from "../../queries/client/client";
import {
  cachedMedia,
  fetchItem,
  lastCreated,
  lastDeleted,
  useMarks,
  useMediaList,
} from "../../queries/media/media";
import { useModels } from "../../queries/models/models";
import { SKIP, skip } from "../../ui/media/video-controls";
import { recreate } from "../composer/draft/draft";
import { listFilter } from "../gallery/filters/filters";
import { followNow, followTile, revealTile } from "../gallery/tile/reveal";
import { useItemActions } from "../items/menus/actions";
import { keptSeed } from "../items/menus/recreate-menu";
import { useUpscaleVersions } from "../items/menus/upscales";
import { useCompared, useComparing } from "./bars/strip";
import { ViewerChrome } from "./chrome";
import { sideShortcuts, useSideName } from "./compare/compare";
import { warmDetails } from "./details/queries";
import { useListed } from "./paging/listed";
import { useLiveItem } from "./paging/live-item";
import {
  drop,
  earlier,
  extend,
  insert,
  later,
  loaded,
  loadNear,
  prepend,
  type Source,
} from "./paging/paging";
import { usePosition, viewerFilter } from "./paging/position";
import { keepPlace } from "./stage/keep-place";
import { bars, stripShown, togglePanel, toggleStrip, wide } from "./stage/layout";
import { PANEL, placeArrow, useViewerLayout } from "./stage/shell";
import {
  bindViewerGestures,
  modal,
  onSlide,
  slide,
  slideContent,
  viewerOptions,
  zoomShortcuts,
} from "./stage/slides";
import { onShown, swipeToPage, zoomAtOnce } from "./stage/zoom";

/** Moves off a deleted item: to the next, else the previous, else closes. */
function stepAway(viewer: PhotoSwipe, count: number) {
  if (viewer.currIndex < count - 1) viewer.next();
  else if (viewer.currIndex > 0) viewer.prev();
  else viewer.close();
}

/** Runs `away` once the open item is deleted, here or elsewhere. */
function onDeleted(item: () => StoreMedia | undefined, away: () => void) {
  createEffect(lastDeleted, (id) => {
    if (id !== undefined && id === untrack(item)?.id) away();
  });
}

const leave = () => document.fullscreenElement && void document.exitFullscreen().catch(() => {});

/**
 * The viewer's Full Screen is its bars hidden (`ui` false) and, where the browser allows it, the
 * browser full screen too: either way in or out takes both, so they never disagree. iPhones have no
 * element full screen, so there it only hides the bars. A phone waits out a double tap's window
 * first, so a double tap that zooms never flashes full screen; the tap's activation outlasts it.
 */
function useFullScreen(ui: () => boolean, setUi: (on: boolean) => void, live: () => boolean) {
  const left = () => !document.fullscreenElement && !untrack(ui) && setUi(true);
  document.addEventListener("fullscreenchange", left);
  onCleanup(() => {
    document.removeEventListener("fullscreenchange", left);
    leave();
  });
  createEffect(
    () => live() && ui(),
    (shown) => {
      if (shown || !untrack(live)) return void leave();
      const root = document.documentElement;
      if (!root.requestFullscreen || document.fullscreenElement) return;
      const t = setTimeout(
        () => void root.requestFullscreen({ navigationUI: "hide" }).catch(() => {}),
        desktop() ? 0 : 300,
      );
      return () => clearTimeout(t);
    },
  );
}

/** An item's record before it arrives, but for what a tile knew of it. */
const BLANK: StoreMedia = {
  caption: "",
  createdAt: 0,
  duration: 0,
  height: 1,
  id: 0,
  kind: "image",
  loraNames: null,
  mime: "",
  model: "",
  modelName: "",
  notes: "",
  origin: "",
  prompt: "",
  review: "",
  settings: {},
  tags: null,
  title: "",
  verdict: "",
  width: 1,
};

/** The full-bleed PhotoSwipe viewer over the gallery, one route per item. */
export default function Viewer() {
  const location = useLocation(),
    navigate = useNavigate(),
    params = useParams(),
    models = useModels(),
    marks = useMarks();
  const kind = (): Kind => kindAt(location.pathname.replace(/\/[^/]*$/, "")) ?? "image";
  // Closing keeps the scope it had.
  const scoped = createMemo<ReturnType<typeof viewerScope>>(
    (was) => viewerScope(location.search) ?? was,
  );
  const scope = () => untrack(scoped);
  // Over another page it pages through the ids it was opened with, else all that page shows.
  const over = scope();
  const scopedList =
    over &&
    useListed(
      () => over.ids ?? (listing()?.from === over.from ? listing()!.ids() : undefined),
      untrack(() => Number(params.id)),
    );
  const gallery = scopedList
    ? undefined
    : useMediaList(() => viewerFilter(kind(), Number(params.id)) ?? listFilter(kind()));
  const source: Source = scopedList ?? gallery!;
  // A changed list keeps the last one until it loads.
  const paged = createMemo<StoreMedia[]>((was) =>
    source.isPending ? (was ?? []) : loaded(source),
  );
  const [list, setList] = createSignal<StoreMedia[]>([]);
  // The bars come in as the media starts zooming from its tile, not over the grid before it.
  const [ui, setUi] = createSignal(false);
  const [started, setStarted] = createSignal(false);
  useFullScreen(ui, setUi, started);
  // Details and the strip fill in once the opening zoom ends, so they never hold up the media.
  const [opened, setOpened] = createSignal(false);
  const [closing, setClosing] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  const [last, setLast] = createSignal(false);
  const [video, setVideo] = createSignal<HTMLVideoElement | undefined>(undefined);
  // Run Again's job and the item it was started on.
  const [following, setFollowing] = createSignal<{ job: StoreJob; on: number }>();
  const id = () => Number(params.id);
  const position = usePosition(kind, paged, id, () => source.hasNextPage, scopedList?.place);
  const item = useLiveItem(id, list);
  const sideName = useSideName(over?.from);
  const compared = useCompared();
  const comparing = useComparing();
  const together = () => !!item() && comparing(item()!);
  const offered = () => compared(item());
  const follow = (job: StoreJob, on = untrack(id)) => setFollowing({ job, on });
  const actions = useItemActions({
    onJob: (j) => follow(j, j.parentId),
    frameAt: () => video()?.currentTime ?? 0,
    keys: "viewer",
    accept: (m) => (acceptable()?.ids.includes(m.id) ? () => accept(m) : undefined),
    keep: (m) => keeping()?.(m.id),
  });
  onCleanup(() => setAcceptable());
  // Accepting moves on to the next item, as a deck does.
  const accept = (m: StoreMedia) => {
    const held = acceptable();
    if (!held?.ids.includes(m.id)) return;
    const done = held.accept(m.id);
    setAcceptable({ ...held, ids: held.ids.filter((id) => id !== m.id) });
    pswp?.next();
    return done;
  };
  let resting: ReturnType<typeof setTimeout> | undefined;
  let pswp: PhotoSwipe | undefined,
    items: StoreMedia[] = [];
  const zoom = zoomShortcuts(() => pswp);
  // A failed page changes what the effects below read, so they leave it to a step or Try Again.
  const loadMore = () =>
    pswp && !source.isFetchNextPageError && loadNear(source, pswp.currIndex, items.length);
  const openMenu = (name: string) =>
    document.querySelector<HTMLElement>(`[data-menu="${name}"]`)?.click();
  const star = (m: StoreMedia, x = innerWidth / 2, y = innerHeight / 2) => {
    if (actions.held(m)) return;
    if (acceptable()?.ids.includes(m.id)) {
      burst(x, y, true);
      void Promise.resolve(accept(m)).then(() => actions.star(m));
      return;
    }
    actions.star(m);
    burst(x, y, m.verdict !== "star");
  };
  const compose = useOpenComposer();
  const openInComposer = (m: StoreMedia) => (recreate(m), compose());
  const itemChoices = useItemChoices(),
    versions = useUpscaleVersions();
  // E: an image runs the Edit menu's Edit in Composer; a video has no one edit, so its Edit menu
  // opens.
  const edit = (m: StoreMedia) =>
    m.kind === "image" ? actions.menus.edit.inComposer(m) : openMenu("edit");
  // U: the original or the upscale in the item's place; an item with no upscale is upscaled with
  // the remembered model and size.
  const upscale = async (m: StoreMedia) => {
    if (m.kind === "audio" || (await versions.flip(m))) return;
    if (actions.menus.upscale.grows(m)) actions.upscale(m, itemChoices.sizeRequest());
  };
  const showDetails = () => (desktop() ? togglePanel() : setSheet(true));
  // An item outside the list (a version, a new result) joins it after the current one; an upscale
  // or its original takes the current one's place instead of paging.
  const place = (m: StoreMedia, swap = false) => {
    let i = items.findIndex((x) => x.id === m.id);
    if ((i < 0 || swap) && pswp) {
      i = swap ? pswp.currIndex : pswp.potentialIndex + 1;
      if (swap) {
        items[i] = m;
        (pswp.options.dataSource as SlideData[])[i] = slide(m);
        pswp.refreshSlideContent(i);
      } else insert(pswp, items, i, m);
      setList([...items]);
    }
    pswp?.goTo(i);
  };

  // Opens as soon as the item is known, its own record read alongside the list on a slow
  // connection, rather than once the whole list has loaded; the list extends it as it arrives. A
  // tile's tap opens it at once on what the tile knew, its thumbnail sharpening in place, and the
  // record swaps in when it comes.
  const [known, setKnown] = createSignal<StoreMedia>();
  const hinted = opening.get(untrack(id));
  opening.clear();
  const stand: StoreMedia | undefined = hinted && { ...BLANK, ...hinted };
  if (!cachedMedia(untrack(id)))
    fetchItem(untrack(id)).then(
      (m) => {
        setKnown(m);
        if (pswp && stand && items[pswp.currIndex] === stand) place(m, true);
      },
      () => {},
    );
  // Over its gallery, though, it waits for the list as before, so the arrows step at once.
  const listed = createMemo<boolean>(
    (was) =>
      !!was ||
      !source.isPending ||
      (!!scope() && (!!cachedMedia(untrack(id)) || !!known() || !!stand)),
  );
  createEffect(listed, (ready) => {
    if (!ready) return;
    const start =
      untrack(paged).find((m) => m.id === untrack(id)) ??
      cachedMedia(untrack(id)) ??
      untrack(known) ??
      stand;
    let close: (() => void) | undefined,
      stale = false;
    // With what has loaded by then: pages arriving before it opens have no viewer to extend.
    const open = (m: StoreMedia) => stale || (close = show(m, untrack(paged)));
    // PhotoSwipe starts in the next frame, so the viewer's own setup paints first.
    if (start) requestAnimationFrame(() => open(start));
    else
      fetchItem(untrack(id)).then(open, (error: unknown) => {
        if (stale) return;
        reportError(error);
        closeViewer(navigate, kind(), scope());
      });
    return () => ((stale = true), close?.());
  });

  function show(start: StoreMedia, pages: StoreMedia[]) {
    // The list is taken once, so starring or hiding never reshuffles an open viewer.
    items = pages.some((m) => m.id === start.id) ? pages : [start];
    setList(items);
    // Mounts the chrome, hidden, so its bars are measured before PhotoSwipe lays the media out between them.
    flush();
    const viewer = new PhotoSwipe(
      viewerOptions(
        items.map(slide),
        items.findIndex((m) => m.id === start.id),
        () => (wide() ? PANEL : 0),
        // The bars count as shown until the opening ends, as they come in with it. Hiding them gives
        // their space to the media on desktop; a phone keeps it, so a tap never resizes a zoomed slide.
        () => (untrack(ui) || !viewer.opener.isOpen || !desktop() ? untrack(bars) : undefined),
      ),
    );
    pswp = viewer;
    zoomAtOnce(viewer);
    swipeToPage(viewer);
    const isSide = (i: number) => !!items[i] && !!untrack(() => sideName(items[i].id));
    keepPlace(viewer, (from, to) => isSide(from) && isSide(to));
    slideContent(viewer, () => items, setVideo);
    onSlide(viewer, (i) => {
      navigate(viewerPath(items[i], scope()), { replace: true, scroll: false });
      followTile(items[i].id, !!scope());
      if (over) setLastShown({ from: over.from, id: items[i].id });
      setLast(i === items.length - 1);
      loadNear(source, i, items.length);
      // The items either side are read once the viewer rests on one, so a step finds them whole.
      clearTimeout(resting);
      resting = setTimeout(() => {
        if (wide() || untrack(sheet))
          for (const m of [items[i + 1], items[i - 1]]) if (m) warmDetails(m.id);
      }, 250);
    });
    let gone = false;
    viewer.on("destroy", () => clearTimeout(resting));
    viewer.on("close", () => {
      if (!pswp) return;
      const m = items[viewer.potentialIndex];
      const scoped = !!scope();
      pswp = undefined;
      setClosing(true);
      // The address changes once the closing zoom ends: the page beneath would otherwise render
      // first, holding the zoom back while PhotoSwipe waits to start it.
      viewer.on("destroy", () => {
        if (gone) return;
        closeViewer(navigate, m.kind, scope());
        // Closing refreshes a Viewed filter, which what was just viewed now changes, and reveals the item it closed on.
        if (!scoped && choices(kind()).viewed) void gallery?.refetch();
        // A frame on, once the entry Back popped to, or the gallery it shows, has settled.
        requestAnimationFrame(() => requestAnimationFrame(() => revealTile(m.id, scoped)));
      });
    });
    bindViewerGestures(viewer, ui, setUi, showDetails);
    viewer.on("openingAnimationStart", () => (setUi(true), setStarted(true)));
    // Bars, Details or Full Screen changed while it opened, when PhotoSwipe resizes nothing.
    viewer.on("openingAnimationEnd", () => viewer.updateSize(true));
    onShown(viewer, () => setOpened(true));
    viewer.init();
    modal(viewer);
    placeArrow(viewer, wide());
    // Sync any pages already cached (or settled before this frame) and keep paging when scoped
    // items start past the first page (such as opening a recent output in a long chat).
    const latest = untrack(paged);
    if (latest.length) {
      extend(viewer, items, later(items, latest));
      prepend(viewer, items, earlier(items, latest));
      setList([...items]);
    }
    loadMore();
    return () => {
      gone = true;
      const open = pswp;
      pswp = undefined;
      if (!open) return;
      followNow();
      if (open.opener.isOpen) return open.close();
      // Left while it was still opening, when PhotoSwipe's close and destroy do nothing: remove it now.
      open.isDestroying = true;
      open.destroy();
    };
  }

  createEffect(paged, (pages) => {
    if (!pswp) return;
    extend(pswp, items, later(items, pages));
    prepend(pswp, items, earlier(items, pages));
    setList([...items]);
    loadMore();
  });
  // That page's list can arrive, or grow, once the last of it is on screen.
  createEffect(
    () => !!scopedList && [source.hasNextPage, source.hasPreviousPage],
    (more) => void (more && loadMore()),
  );
  // Shown from elsewhere, the item is paged to, or fetched first; an upscale or its original swaps in.
  createEffect(id, (n) => {
    const at = pswp && items[pswp.potentialIndex];
    if (!at || at.id === n) return;
    let stale = false;
    void Promise.resolve(items.find((x) => x.id === n) ?? cachedMedia(n) ?? fetchItem(n)).then(
      (m) =>
        !stale && place(m, at.upscaleId === n || (at.action === "upscale" && at.parentId === n)),
      reportError,
    );
    return () => (stale = true);
  });
  useViewerLayout(() => pswp, wide, ui);
  // A deleted item's slide goes once the viewer has stepped off it.
  onDeleted(item, () => {
    if (!pswp) return;
    const at = pswp.currIndex;
    stepAway(pswp, items.length);
    if (!pswp || pswp.currIndex === at) return;
    drop(pswp, items, at);
    setList([...items]);
    setLast(pswp.currIndex === items.length - 1);
  });
  // Picking another upscale, or the original, redraws the item in place. The list's items may
  // already hold the change, so the slide is what's compared.
  createEffect(item, (m) => {
    const i = m && pswp ? items.findIndex((x) => x.id === m.id) : -1;
    const data = pswp?.options.dataSource as SlideData[] | undefined;
    const next = m && slide(m);
    if (i < 0 || data![i].src === next!.src) return;
    items[i] = m!;
    // The video on screen stops with its version; the other one waits, paused, where it left off.
    const v = i === pswp!.currIndex && m!.kind === "video" ? untrack(video) : undefined;
    data![i] = v ? { ...next!, at: v.currentTime } : next!;
    setList([...items]);
    pswp!.refreshSlideContent(i);
  });
  // Marked viewed after 800 ms on an item.
  createEffect(item, (m) => {
    if (!m || m.viewedAt) return;
    const t = setTimeout(() => void marks.mutate({ id: m.id, marks: { viewed: true } }), 800);
    return () => clearTimeout(t);
  });
  // Run Again follows in place: its result shows if that item still does.
  createEffect(lastCreated, (m) => {
    const f = untrack(following);
    if (!m || !f || m.parentId !== f.job.parentId) return;
    setFollowing();
    // An upscale shows in its item's place instead.
    if (f.on === untrack(id) && m.action !== "upscale") place(m);
  });

  // A comparison's sides play in the slide's place, so its own video waits beneath them.
  createEffect(
    () => (together() ? video() : undefined),
    (v) => {
      if (!v) return;
      const hold = () => v.pause();
      hold();
      v.addEventListener("play", hold);
      return () => {
        v.removeEventListener("play", hold);
        if (untrack(video) === v) void v.play().catch(() => {});
      };
    },
  );

  const k = SHORTCUTS.Viewer;
  const keys = [
    ...sideShortcuts(together, offered, (by) => (by < 0 ? pswp?.prev() : pswp?.next())),
    { ...k.like, run: () => item() && star(item()!) },
    { ...k.dislike, run: () => item() && actions.hide(item()!) },
    { ...k.accept, run: () => item() && accept(item()!) },
    { ...k.edit, run: () => item() && edit(item()!) },
    { ...k.upscale, run: () => item() && void upscale(item()!).catch(noop) },
    {
      ...k.again,
      // As the menu's row runs it: on the session's Recreate model where it fits, else its own while that can run.
      run: () => {
        const m = item();
        if (m?.prompt && (actions.runsAsIs(m) || itemChoices.hasRecreateModel(m)))
          actions.again(m, keptSeed(m));
      },
    },
    { ...k.composer, run: () => item() && openInComposer(item()!) },
    {
      ...k.play,
      run: () => {
        const v = together() ? undefined : video();
        if (v?.paused) void v.play().catch(() => {});
        else v?.pause();
      },
    },
    { ...k.back, run: () => video() && skip(video()!, -SKIP) },
    { ...k.forward, run: () => video() && skip(video()!, SKIP) },
    { ...k.alone, run: () => setUi(!ui()) },
    { ...k.strip, run: toggleStrip },
    { ...k.details, run: showDetails },
    { ...k.remove, run: () => item() && actions.remove(item()!) },
    { ...k.help, run: openShortcuts },
    ...zoom,
    {
      ...k.close,
      run: () =>
        !ui() ? setUi(true) : sheet() ? setSheet(false) : wide() ? togglePanel() : pswp?.close(),
    },
  ];
  // Accept takes Dislike's place on a Dream discard, as on its bar; playback, zoom, edit and upscale follow the item's kind.
  const zoomLabels = new Set(zoom.map((s) => s.label));
  const playLabels = new Set([k.play.label, k.back.label, k.forward.label]);
  useShortcuts("Viewer", () => {
    const kind = item()?.kind,
      discard = !!item() && !!acceptable()?.ids.includes(item()!.id);
    return keys.filter((s) => {
      if (s.label === (discard ? k.dislike : k.accept).label) return false;
      if (kind === "image" && playLabels.has(s.label)) return false;
      if (kind === "video" && zoomLabels.has(s.label)) return false;
      if (
        kind === "audio" &&
        (s.label === k.edit.label || s.label === k.upscale.label || zoomLabels.has(s.label))
      )
        return false;
      return true;
    });
  });

  return (
    <Show when={list().length > 0 && item()}>
      {(it) => (
        <ViewerChrome
          item={it()}
          list={list()}
          side={closing() ? undefined : sideName(it().id)}
          position={position()}
          models={ready(models)}
          actions={actions}
          video={video()}
          ui={ui() && !closing()}
          opened={opened()}
          wide={wide()}
          sheet={sheet()}
          onSheet={setSheet}
          strip={stripShown()}
          onStrip={toggleStrip}
          zoom={zoom}
          onFullScreen={() => setUi(false)}
          onPick={place}
          onRun={(j) => follow(j)}
          onStar={() => star(it())}
          onDetails={showDetails}
          onClose={() => pswp?.close()}
          retry={
            last() && source.isFetchNextPageError ? () => void source.fetchNextPage() : undefined
          }
        />
      )}
    </Show>
  );
}
