import { ArrowUp } from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  lazy,
  Loading,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";

import { lastCreated, useTimeline } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { scrollers } from "../shell/pages";
import { FilterChips } from "./filter-chips";
import { droppedFiles, useImport } from "./import";
import { useNarrowHistory, useScrollMemory } from "./memory";
import { Results } from "./results";
import { activeCount, choices, filterOf, selecting, transient, type Kind } from "./state";
import { Toolbar } from "./toolbar";

const FilterSheet = lazy(() => import("./filters").then((m) => ({ default: m.FilterSheet })));
const Runs = lazy(() => import("./runs").then((m) => ({ default: m.Runs })));
const Comparisons = lazy(() => import("../compare/list").then((m) => ({ default: m.Comparisons })));

/** Images or Videos: toolbar, active filters, and the grid, runs or comparisons the view asks for. */
export function Gallery(props: { kind: Kind }) {
  const pageName = () => (props.kind === "video" ? "videos" : "images");
  const c = () => choices(props.kind);
  // A date jump narrows the list but not the timeline the scrubber reads.
  const filter = createMemo(() =>
    filterOf(props.kind, c(), { ...transient(props.kind), jump: undefined }),
  );
  const timeline = useTimeline(filter);
  useNarrowHistory(() => props.kind);
  useScrollMemory(
    () => scroller,
    () => JSON.stringify([c().view, c().runSort, filterOf(props.kind, c(), transient(props.kind))]),
  );
  const total = () =>
    timeline.isSuccess ? (timeline.data ?? []).reduce((n, d) => n + d.items, 0) : undefined;
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  // The sheet's code loads on the first open and stays mounted after, so it can animate closed.
  const [filtersOpened, setFiltersOpened] = createSignal(false);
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
              onFilters={() => {
                setFiltersOpened(true);
                setFiltersOpen(true);
              }}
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
      <Show when={filtersOpened()}>
        <FilterSheet
          kind={props.kind}
          open={filtersOpen()}
          onOpenChange={setFiltersOpen}
          count={total()}
        />
      </Show>
    </div>
  );
}
