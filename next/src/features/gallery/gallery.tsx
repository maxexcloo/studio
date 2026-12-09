import { ArrowUp } from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  Loading,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { useShortcuts } from "../../lib/shortcuts";
import { useQueueJobs, usePreviews } from "../../queries/jobs";
import { lastCreated, useBulk, useMediaList, useTimeline } from "../../queries/media";
import { usePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { page, scrollers } from "../shell/pages";
import { noop } from "./actions";
import { Comparisons, Runs } from "./cards";
import { confirmDelete } from "./dialogs";
import { FilterChips, FilterSheet } from "./filters";
import { Grid } from "./grid";
import { droppedFiles, useImport } from "./import";
import type { Cell } from "./layout";
import { Scrubber } from "./scrubber";
import { SelectionBar } from "./selection";
import {
  activeCount,
  choices,
  clearFilters,
  filterOf,
  LENGTHS,
  selecting,
  selection,
  setSelecting,
  setSelection,
  setTransient,
  transient,
  type Kind,
} from "./state";
import { Toolbar } from "./toolbar";

const ACTIVE = ["queued", "running", "cancelling", "failed"];

/** Images or Videos: toolbar, active filters, and the grid, runs or comparisons the view asks for. */
export function Gallery(props: { kind: Kind }) {
  const pageName = () => (props.kind === "video" ? "videos" : "images");
  const c = () => choices(props.kind);
  const filter = createMemo(() => filterOf(props.kind, c(), transient(props.kind)));
  const timeline = useTimeline(filter);
  const total = () =>
    timeline.isSuccess ? (timeline.data ?? []).reduce((n, d) => n + d.items, 0) : undefined;
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [fresh, setFresh] = createSignal(0, { ownedWrite: true });
  const imports = useImport(() => props.kind);
  let scroller!: HTMLDivElement, search: HTMLInputElement | undefined;

  onSettled(() => {
    scrollers.set(pageName(), scroller);
    const onScroll = () => {
      if (scroller.scrollTop < 200) setFresh(0);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  });
  // New results while scrolled down raise a pill rather than moving the view.
  createEffect(lastCreated, (m) => {
    if (m?.kind === props.kind && scroller.scrollTop > 200) setFresh((n) => n + 1);
  });

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files.length) imports.files(await droppedFiles(e.dataTransfer));
  };

  return (
    <div class="relative h-full">
      <div
        ref={scroller}
        class="h-full overflow-y-auto overscroll-y-contain pb-32"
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
        <div class="mx-auto max-w-[1800px] md:px-4">
          <div
            class={[
              "top-0 z-10 bg-background",
              { sticky: !!(c().q || activeCount(c()) || selecting(props.kind)) },
            ]}
          >
            <Toolbar
              kind={props.kind}
              count={total()}
              onFilters={() => setFiltersOpen(true)}
              search={(el) => (search = el)}
            />
            <FilterChips kind={props.kind} />
          </div>
          <Switch
            fallback={
              <Errored
                fallback={(_e, reset) => (
                  <Empty
                    action={
                      <Button variant="secondary" onClick={reset}>
                        Retry
                      </Button>
                    }
                  >
                    Couldn't load the gallery.
                  </Empty>
                )}
              >
                <Loading fallback={<Busy label="Loading Gallery" />}>
                  <Results
                    kind={props.kind}
                    scroller={scroller}
                    search={() => search}
                    days={timeline.isSuccess ? (timeline.data ?? []) : []}
                  />
                </Loading>
              </Errored>
            }
          >
            <Match when={c().view === "runs"}>
              <Loading fallback={<Busy label="Loading Runs" />}>
                <Runs kind={props.kind} />
              </Loading>
            </Match>
            <Match when={c().view === "comparisons"}>
              <Loading fallback={<Busy label="Loading Comparisons" />}>
                <Comparisons kind={props.kind} />
              </Loading>
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={fresh()}>
        <button
          type="button"
          onClick={() => {
            scroller.scrollTo({ top: 0, behavior: "smooth" });
            setFresh(0);
          }}
          class="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-medium text-accent-foreground shadow-(--overlay-shadow)"
          style={{ animation: "rise 250ms var(--ease-spring)" }}
        >
          <Icon of={ArrowUp} class="size-4" />
          {fresh()} New {fresh() === 1 ? "Result" : "Results"}
        </button>
      </Show>
      <Show when={dragging()}>
        <div class="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-xl border-2 border-dashed border-foreground/40 bg-background/70 text-sm font-medium">
          Drop to Import
        </div>
      </Show>
      <FilterSheet
        kind={props.kind}
        open={filtersOpen()}
        onOpenChange={setFiltersOpen}
        count={total()}
      />
    </div>
  );
}

/** The grid of results, with work tiles leading Today, the date scrubber and the selection bar. */
function Results(props: {
  kind: Kind;
  scroller: HTMLElement;
  search: () => HTMLInputElement | undefined;
  days: { period: string; items: number }[];
}) {
  const c = () => choices(props.kind);
  const list = useMediaList(() => filterOf(props.kind, c(), transient(props.kind)));
  const jobs = useQueueJobs(),
    previews = usePreviews(),
    prefs = usePreferences();
  const trash = () => c().view === "trash";
  const items = createMemo(() =>
    (list.data?.pages.flatMap((p) => p.items ?? []) ?? []).filter(
      (m) =>
        (trash() ? !!m.deletedAt : !m.deletedAt) &&
        (props.kind !== "video" ||
          c().length === "any" ||
          LENGTHS[c().length as keyof typeof LENGTHS].test(m.duration)),
    ),
  );
  const work = createMemo(() =>
    (c().view === "all" && !transient(props.kind).set
      ? jobs.isSuccess
        ? (jobs.data ?? [])
        : []
      : []
    ).filter((j) => j.kind === props.kind && ACTIVE.includes(j.status)),
  );
  const cells = createMemo((): Cell[] => [
    ...work().flatMap((job) => {
      const [w, h] = (job.requestSummary?.aspectRatio || "1:1").split(":").map(Number);
      // A running job shows a tile per result; a waiting one, a single tile.
      return Array.from(
        {
          length:
            job.kind === "video" || job.status !== "running" ? 1 : (job.requestSummary?.count ?? 1),
        },
        (_, index) => ({ type: "work" as const, job, index, ratio: w / h || 1 }),
      );
    }),
    ...items().map((item) => ({ type: "media" as const, item })),
  ]);
  let grid: { scrollToDay: (day: string) => boolean } | undefined;
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  // A jump to a day not yet loaded pages on until it is.
  const jump = async (day: string) => {
    while (!grid?.scrollToDay(day) && list.hasNextPage) await list.fetchNextPage();
  };
  return (
    <>
      <Show
        when={cells().length}
        fallback={
          <Switch
            fallback={
              <Empty
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      clearFilters(props.kind);
                      setTransient(props.kind, {});
                    }}
                  >
                    Clear Filters
                  </Button>
                }
              >
                No matches for these filters.
              </Empty>
            }
          >
            <Match when={trash()}>
              <Empty>Trash is empty.</Empty>
            </Match>
            <Match when={c().view === "uploads"}>
              <Empty>No uploads yet. Drop files here or use Import.</Empty>
            </Match>
            <Match when={c().view === "review"}>
              <Empty>All caught up: nothing left to review.</Empty>
            </Match>
            <Match when={!activeCount(c()) && !c().q && !transient(props.kind).similar}>
              <Empty>
                No {props.kind === "video" ? "videos" : "images"} yet. Write a prompt below to make
                one.
              </Empty>
            </Match>
          </Switch>
        }
      >
        <Show when={trash()}>
          <p class="px-2 pb-3 text-sm text-muted md:px-0">
            Items in Trash can be restored until you delete them permanently.
          </p>
        </Show>
        <div
          class={{
            "opacity-60 transition-opacity":
              list.isFetching && !list.isFetchingNextPage && list.isPlaceholderData,
          }}
        >
          <Grid
            kind={props.kind}
            cells={cells()}
            days={c().sort === "newest" || c().sort === "oldest"}
            tile={c().tile}
            captions={prefs.isSuccess ? prefs.data?.tileCaptions !== false : true}
            previews={previews.isSuccess ? (previews.data ?? {}) : {}}
            scroller={props.scroller}
            onEnd={more}
            ref={(g) => (grid = g)}
          />
        </div>
        <Show when={list.isFetchingNextPage}>
          <Busy label="Loading More" />
        </Show>
      </Show>
      <Show when={props.days.length > 3 && (c().sort === "newest" || c().sort === "oldest")}>
        <Scrubber
          days={c().sort === "oldest" ? [...props.days].reverse() : props.days}
          scroller={props.scroller}
          jump={(d) => void jump(d)}
        />
      </Show>
      <Show when={selecting(props.kind)}>
        <SelectionBar kind={props.kind} items={items()} jobs={work()} trash={trash()} />
      </Show>
      <Show when={page() === (props.kind === "video" ? "videos" : "images")}>
        <Keys kind={props.kind} ids={() => untrack(items).map((m) => m.id)} search={props.search} />
      </Show>
    </>
  );
}

/** Gallery keys, answered only by the gallery on screen. */
function Keys(props: {
  kind: Kind;
  ids: () => number[];
  search: () => HTMLInputElement | undefined;
}) {
  const bulk = useBulk();
  useShortcuts("Gallery", [
    { keys: "/ or Mod+f", label: "Search", run: () => props.search()?.focus() },
    {
      keys: "Mod+a",
      label: "Select All",
      run: () => {
        setSelecting(props.kind, true);
        setSelection(props.kind, props.ids());
      },
    },
    { keys: "Escape", label: "Exit Selection", run: () => setSelecting(props.kind, false) },
    {
      keys: "Delete or Backspace",
      label: "Delete Selected",
      run: () => {
        const ids = [...selection(props.kind)].filter((id) => id > 0);
        if (selecting(props.kind) && ids.length)
          confirmDelete(
            ids.length,
            () =>
              void bulk
                .mutate({ action: "delete", ids })
                .then(() => setSelecting(props.kind, false), noop),
          );
      },
    },
  ]);
  return null;
}
