import { createEffect, createMemo, createSignal, Loading, Show } from "solid-js";

import { hasView, VIEWS } from "../../app/gallery/gallery-link";
import {
  choices,
  choose,
  narrowedWithEntry,
  transient,
  galleryPage,
  output,
  type Kind,
} from "../../app/gallery/gallery-state";
import { clearSelection, selecting, setSelecting } from "../../app/gallery/selected";
import { awayNotice } from "../../app/pages/away-notice";
import { Guard } from "../../app/pages/guard";
import { page, scrollers } from "../../app/pages/pages";
import { scrollTop } from "../../lib/gestures/taps";
import { useDismiss } from "../../lib/history/back";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { onScrollFrame } from "../../lib/scroll/scroll-frame";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { queryClient, reportError } from "../../queries/client/client";
import { useTimeline } from "../../queries/media/media";
import { DropHint, LoadingState } from "../../ui/marks/empty";
import { NewPill } from "../../ui/notices/new-pill";
import { Page } from "../../ui/pages/page";
import { PullIndicator, usePullToRefresh } from "../../ui/pages/pull-to-refresh";
import { unfilteredReview } from "./filters/defaults";
import { FilterChips } from "./filters/filter-chips";
import { filterOf } from "./filters/filters";
import { Skeleton } from "./grid/skeleton";
import { droppedFiles, useImport } from "./import";
import { byDay, columnsOf } from "./layout/columns";
import { useNarrowHistory, useScrollMemory } from "./memory";
import { refreshGallery } from "./refresh";
import { Results } from "./results";
import { GalleryKeys } from "./selection/keys";
import { Toolbar } from "./toolbar";
import { useUnseen } from "./unseen";
import { useGalleryCounts } from "./views/outputs";

/** Images, or Videos with its audio: toolbar, active filters, and the grid or Review's deck the view asks for. */
export function Gallery(props: {
  kind: Kind;
  /** Its first thumbnail has loaded, or it has none; returns what takes back the work that starts. */
  onShown: () => () => void;
}) {
  const pageName = () => galleryPage(props.kind);
  let openSearch = () => {};
  // A signal, so what reads the scroller follows it from the start, before the pane mounts.
  const [pane, setPane] = createSignal<HTMLDivElement | undefined>(undefined);
  // What scrolls the gallery: the window while the page owns it, else its own pane.
  const view = () => (ownsWindow(pageName()) ? documentScroller() : pane());
  const c = () => choices(props.kind);
  const me = useMe();
  // A remembered built-in view whose plugin has since gone off gives way to All (or Imported for Uploads).
  createEffect(
    () =>
      me.isSuccess &&
      VIEWS.some(([id]) => id === c().view) &&
      !hasView(c().view, props.kind, output(props.kind), (id) => hasPlugin(me, id)),
    (gone) => {
      if (gone) choose(props.kind, { view: c().view === "uploads" ? "imported" : "all" });
    },
  );
  // A date jump only moves the scroll window, not the timeline the scrubber reads.
  const filter = createMemo(() =>
    filterOf(props.kind, c(), { ...transient(props.kind), jump: undefined }),
  );
  // Default Review uses no scrubber or day timeline and reads its remaining count from page counts.
  const plainReview = () => unfilteredReview(props.kind);
  const pages = useGalleryCounts(() => props.kind);
  const timeline = useTimeline(filter, () => !plainReview());
  // A change of search, filters or view empties the selection, so nothing off screen is rated or
  // deleted. A sort lists the same items, and a date range's start moves by the hour.
  createEffect(
    () =>
      JSON.stringify([
        c().view,
        c().date,
        transient(props.kind).ids,
        { ...filter(), sort: "", seed: "", from: "" },
      ]),
    (now, was) => {
      if (was !== undefined && now !== was) clearSelection(props.kind);
    },
  );
  useNarrowHistory(() => props.kind);
  useScrollMemory(
    view,
    () => JSON.stringify([c().view, filter()]),
    () => !!transient(props.kind).jump,
  );
  // Chat's results list their own items, which the timeline doesn't narrow to.
  const total = () => {
    const ids = transient(props.kind).ids;
    if (ids) return ids.split(",").filter(Number).length;
    if (plainReview()) return pages.views()?.review;
    return timeline.isSuccess ? (timeline.data ?? []).reduce((n, d) => n + d.items, 0) : undefined;
  };
  // One memo for Results to read: an inline conditional there, remade on every read, hangs Solid when
  // Review replaces the grid before the timeline loads.
  // Undefined until the first timeline arrives, then the last one while another loads: whether the
  // scrubber shows sets the grid's width, so it is known before tiles show and holds meanwhile.
  const days = createMemo<{ period: string; items: number }[] | undefined>((last) =>
    timeline.isSuccess ? (timeline.data ?? []) : timeline.isError ? [] : last,
  );
  // A desktop pane takes the browser's scrolling keys only once something in it has focus; with
  // nothing focused it takes them at once.
  createEffect(
    () => page() === pageName() && desktop() && pane(),
    (el) => {
      if (!el) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || document.activeElement !== document.body) return;
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const screen = el.clientHeight * 0.9;
        const top = {
          PageDown: el.scrollTop + screen,
          PageUp: el.scrollTop - screen,
          " ": el.scrollTop + (e.shiftKey ? -screen : screen),
          Home: 0,
          End: el.scrollHeight,
        }[e.key];
        if (top === undefined) return;
        e.preventDefault();
        el.scrollTo({ top });
      };
      document.addEventListener("keydown", onKey);
      return () => document.removeEventListener("keydown", onKey);
    },
  );
  const [dragging, setDragging] = createSignal(false);
  const { setAtTop, atTop, unseen, dismiss } = useUnseen(() => props.kind);
  const imports = useImport(() => props.kind);
  useDismiss(
    () => selecting(props.kind),
    () => setSelecting(props.kind, false),
  );

  // On a phone the page scrolls with the window while it shows, as lib/scroll/document-scroll.ts sets out.
  createEffect(
    () => !desktop() && page() === pageName(),
    (own) => {
      scrollers.set(pageName(), own ? documentScroller() : pane()!);
      return own ? scrollWithWindow("page", pageName()) : undefined;
    },
  );
  createEffect(view, (el) => el && onScrollFrame(el, (top) => setAtTop(top < 200)));
  // At the top the new results are in view, so they count as seen.
  createEffect(
    () => atTop() && unseen() > 0,
    (seen) => void (seen && dismiss()),
  );
  const pull = usePullToRefresh(
    view,
    () => refreshGallery(queryClient, props.kind),
    () => c().view === "review",
  );
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (c().view !== "review" && e.dataTransfer?.files.length)
      void droppedFiles(e.dataTransfer).then(imports.files, reportError);
  };

  return (
    <div class="relative h-full">
      {/* Registered before Results so Review's DeckKeys mounts later and stays in front. */}
      <Show when={page() === pageName() && c().view !== "review"}>
        <GalleryKeys kind={props.kind} search={() => openSearch()} />
      </Show>
      <div
        ref={setPane}
        class={[
          "pane h-full",
          // Review's deck fills the page down to its own docked bar; the grid scrolls clear of the composer.
          { "pb-(--dock-clear) scroll-pb-(--dock-clear)": c().view !== "review" },
        ]}
        onDragOver={(e) => {
          if (c().view !== "review" && e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.target === e.currentTarget) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <Page class="flex min-h-full flex-col">
          <div
            // The toolbar stays in reach while the gallery scrolls. It is solid with a hairline under
            // it: a blur would be worked out again for every tile that passes beneath, each frame.
            class="page-bar sticky top-(--shell-top) z-(--layer-raised) -mx-(--page-inset) bg-background px-(--page-inset) shadow-[0_1px_0_0_var(--separator)]"
          >
            <Toolbar kind={props.kind} count={total()} search={(open) => (openSearch = open)} />
            <Show when={!desktop() && (c().view !== "review" || narrowedWithEntry(props.kind))}>
              <FilterChips kind={props.kind} />
            </Show>
          </div>
          <PullIndicator
            distance={pull.distance()}
            ready={pull.ready()}
            refreshing={pull.refreshing()}
          />
          <Guard what="the gallery">
            <Loading
              fallback={
                <Show
                  when={c().view !== "review"}
                  fallback={<LoadingState label="Loading Review" />}
                >
                  <Skeleton
                    columns={columnsOf(props.kind)}
                    days={byDay(c())}
                    // Until the timeline says how many days there are, a gallery is taken to
                    // be long enough for the scrubber.
                    scrubber={byDay(c()) && (days()?.length ?? 2) > 1}
                  />
                </Show>
              }
            >
              <Show when={pane()}>
                {(el) => (
                  <Results
                    kind={props.kind}
                    scroller={() => view()!}
                    pane={el()}
                    days={days()}
                    onShown={props.onShown}
                  />
                )}
              </Show>
            </Loading>
          </Guard>
        </Page>
      </div>
      {/* Pops up with what is new since the last visit while it is out of view; a tap goes to it. */}
      <Show when={!atTop() && unseen() > 0 && !awayNotice()}>
        <NewPill
          count={unseen()}
          onClick={() => {
            scrollTop(view());
            dismiss();
          }}
        />
      </Show>
      <Show when={dragging()}>
        <DropHint class="inset-2 rounded-xl">Drop to Import</DropHint>
      </Show>
    </div>
  );
}
