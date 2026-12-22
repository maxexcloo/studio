import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  Loading,
  Match,
  Show,
  Switch,
} from "solid-js";

import { useDismiss } from "../../lib/back";
import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/document-scroll";
import { onScrollFrame } from "../../lib/scroll-frame";
import { scrollTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useTimeline } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { DropHint } from "../../ui/drop-hint";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { NewPill } from "../../ui/new-pill";
import { Page } from "../../ui/page";
import { page, scrollers } from "../shell/pages";
import { FilterChips } from "./filter-chips";
import { filterOf } from "./filters";
import { droppedFiles, useImport } from "./import";
import { GalleryKeys } from "./keys";
import { hasView, VIEWS } from "./link";
import { useNarrowHistory, useScrollMemory } from "./memory";
import { Results } from "./results";
import { clearSelection, selecting, setSelecting } from "./selection-state";
import { Skeleton } from "./skeleton";
import { byDay, choices, choose, columnsOf, transient, galleryPage, type Kind } from "./state";
import { Toolbar } from "./toolbar";
import { useUnseen } from "./unseen";

const Comparisons = lazy(() => import("../compare/list").then((m) => ({ default: m.Comparisons })));

/** Images or Videos: toolbar, active filters, and the grid, runs or comparisons the view asks for. */
export function Gallery(props: { kind: Kind }) {
  const pageName = () => galleryPage(props.kind);
  let openSearch = () => {};
  // A signal, so what reads the scroller follows it from the start, before the pane mounts.
  const [pane, setPane] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true });
  // What scrolls the gallery: the window while the page owns it, else its own pane.
  const view = () => (ownsWindow(pageName()) ? documentScroller() : pane());
  const c = () => choices(props.kind);
  const me = useMe();
  // A remembered built-in view whose plugin has since gone off gives way to All.
  createEffect(
    () =>
      me.isSuccess &&
      VIEWS.some(([id]) => id === c().view) &&
      !hasView(c().view, props.kind, (id) => hasPlugin(me, id)),
    (gone) => {
      if (gone) choose(props.kind, { view: "all" });
    },
  );
  // A date jump narrows the list but not the timeline the scrubber reads.
  const filter = createMemo(() =>
    filterOf(props.kind, c(), { ...transient(props.kind), jump: undefined }),
  );
  const timeline = useTimeline(filter);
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
    () => JSON.stringify([c().view, c().runSort, filterOf(props.kind, c(), transient(props.kind))]),
    () => !!transient(props.kind).jump,
  );
  // Comparisons count their own records, not the gallery's items.
  const total = () =>
    c().view !== "comparisons" && timeline.isSuccess
      ? (timeline.data ?? []).reduce((n, d) => n + d.items, 0)
      : undefined;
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

  // On a phone the page scrolls with the window while it shows, as lib/document-scroll.ts sets out.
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
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files.length) imports.files(await droppedFiles(e.dataTransfer));
  };

  return (
    <div class="relative h-full">
      <div
        ref={setPane}
        class={[
          "pane h-full",
          // Review's deck fills the page down to its own docked bar; the grid scrolls clear of the composer.
          { "pb-(--dock-clear) scroll-pb-(--dock-clear)": c().view !== "review" },
        ]}
        onDragOver={(e) => {
          if (e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.target === e.currentTarget) setDragging(false);
        }}
        onDrop={(e) => void onDrop(e)}
      >
        <Page class="flex min-h-full flex-col">
          <div
            // The toolbar stays in reach while the gallery scrolls, under the top bar on a phone.
            class="sticky top-(--shell-top) z-(--layer-raised) -mx-(--page-inset) frosted px-(--page-inset)"
          >
            <Toolbar kind={props.kind} count={total()} search={(open) => (openSearch = open)} />
            <Show when={!desktop()}>
              <FilterChips kind={props.kind} />
            </Show>
          </div>
          <Switch
            fallback={
              <Guard what="the gallery">
                <Loading
                  fallback={
                    <Show
                      when={c().view !== "review"}
                      fallback={<LoadingState label="Loading Review" />}
                    >
                      <Skeleton
                        columns={columnsOf(c())}
                        days={byDay(c())}
                        // Until the timeline says how many days there are, a gallery is taken to
                        // be long enough for the scrubber.
                        scrubber={byDay(c()) && (days()?.length ?? 4) > 3}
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
                      />
                    )}
                  </Show>
                </Loading>
              </Guard>
            }
          >
            <Match when={c().view === "comparisons"}>
              <Loading fallback={<LoadingState label="Loading Comparisons" />}>
                <Comparisons kind={props.kind} />
              </Loading>
            </Match>
          </Switch>
        </Page>
      </div>
      {/* Pops up with what is new since the last visit while it is out of view; a tap goes to it. */}
      <Show when={!atTop() && unseen() > 0}>
        <NewPill
          count={unseen()}
          onClick={() => {
            scrollTop(view());
            dismiss();
          }}
        />
      </Show>
      <Show when={page() === pageName()}>
        {/* Remade as the view changes, as only the grid takes the keys beyond Search. */}
        <Show
          when={["comparisons", "review"].includes(c().view)}
          fallback={<GalleryKeys kind={props.kind} search={() => openSearch()} grid />}
        >
          <GalleryKeys kind={props.kind} search={() => openSearch()} />
        </Show>
      </Show>
      <Show when={dragging()}>
        <DropHint class="inset-2 rounded-xl">Drop to Import</DropHint>
      </Show>
    </div>
  );
}
