import { SquareCheck, Upload } from "lucide";
import { createEffect, createSignal, lazy, Loading, onCleanup, Show, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { usePageCounts } from "../../queries/media";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { SortMenu } from "../../ui/sort-menu";
import { Toolbar as ToolbarShell } from "../../ui/toolbar";
import { Zoom } from "../../ui/zoom";
import { TABS } from "../shell/pages";
import { DeckUndo, reviewUndo } from "./deck-undo";
import { FilterChips } from "./filter-chips";
import { activeCount } from "./filters";
import { ImportMenu } from "./import";
import { useSaveViewAs } from "./save-view";
import { selecting, setSelecting } from "./selection-state";
import {
  choices,
  choose,
  clearFilters,
  columnsOf,
  filtersChanged,
  narrowedWithEntry,
  setColumns,
  SORTS,
  type Kind,
  galleryPage,
} from "./state";
import { DisplayMenu, ViewMenu } from "./view-menu";

/** Fetched ahead by the shell while idle, so Filters opens without a loading state. */
export const FilterBody = lazy(() =>
  import("./filter-body").then((m) => ({ default: m.FilterBody })),
);
const ReviewMoreMenu = lazy(() =>
  import("./review-more").then((m) => ({ default: m.ReviewMoreMenu })),
);
/** The gallery's toolbar: the View menu, the shared controls and, on desktop, the active filters. */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  /** Takes what opens Search: the field on a wide screen, else the phone's search row. */
  search: (open: () => void) => void;
}) {
  const c = () => choices(props.kind);
  const pages = usePageCounts(() => props.kind);
  const saveAs = useSaveViewAs(() => props.kind);
  const [text, setText] = createSignal(() => c().q);
  let timer = 0;
  createEffect(
    () => c().q,
    () => clearTimeout(timer),
  );
  onCleanup(() => clearTimeout(timer));
  // Typing stays local; the list follows a moment later.
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    const kind = props.kind;
    timer = window.setTimeout(() => choose(kind, { q: v }), 250);
  };
  // An empty gallery has nothing to search, sort or select.
  const empty = () => props.count === 0 && !c().q && !activeCount(c());

  return (
    <ToolbarShell
      placed
      // The counts bring the view's total, widening the View menu, so the row shows once they're in.
      class={pages.isPending ? "invisible" : undefined}
      noun={TABS[galleryPage(props.kind)].label}
      q={c().view === "review" ? "" : text()}
      onQ={c().view === "review" ? undefined : type}
      searchDisabled={c().view === "review" ? undefined : empty()}
      opener={untrack(() => props.search)}
      start={
        <>
          <ViewMenu kind={props.kind} count={props.count} />
          <Show when={c().view === "review"}>
            <DeckUndo run={reviewUndo()[galleryPage(props.kind)]} />
          </Show>
        </>
      }
      after={
        <Show when={desktop() && (c().view !== "review" || narrowedWithEntry(props.kind))}>
          <FilterChips kind={props.kind} inline />
        </Show>
      }
      zoom={
        // Review shows one card and a feed one column, so there are no tiles to size.
        <Show when={desktop() && c().view !== "review" && c().layout !== "feed"}>
          <Zoom class="mx-2" columns={columnsOf(c())} onChange={(n) => setColumns(props.kind, n)} />
        </Show>
      }
      sort={
        <SortMenu
          groups={SORTS.map((g) =>
            g.filter((o) =>
              o.value === "starred"
                ? c().view !== "review"
                : o.value !== "best" || (pages.isSuccess && pages.data.best),
            ),
          ).filter((g) => g.length)}
          value={c().sort}
          onChange={(sort) => choose(props.kind, { sort })}
          disabled={empty()}
          fallback="newest"
        />
      }
      tools={
        // Review shows one card, so View gives way to Review's Mark Viewed menu.
        <Show
          when={c().view !== "review"}
          fallback={
            <Loading fallback={null}>
              <ReviewMoreMenu kind={props.kind} disabled={props.count === 0} />
            </Loading>
          }
        >
          <DisplayMenu kind={props.kind} />
        </Show>
      }
      filters={
        <FilterPopup
          // Review starts at Unrated and Unviewed, which count for nothing: only what differs does.
          active={filtersChanged(props.kind)}
          onReset={() => clearFilters(props.kind, c().q)}
          onSave={saveAs.ready() ? saveAs.ask : undefined}
          class="w-128 outline-none"
          disabled={empty()}
        >
          <Loading fallback={<LoadingState label="Loading Filters" />}>
            <FilterBody kind={props.kind} />
          </Loading>
        </FilterPopup>
      }
      imports={
        <Show when={c().view !== "review"}>
          <ImportMenu
            kind={props.kind}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="Import">
                <Icon of={Upload} />
              </Button>
            )}
          />
        </Show>
      }
      select={
        // Review shows one card, so there is nothing to select.
        <Show when={c().view !== "review"}>
          <Button
            variant="ghost"
            label="Select"
            aria-pressed={selecting(props.kind) ? "true" : "false"}
            disabled={empty()}
            onClick={() => setSelecting(props.kind, !selecting(props.kind))}
          >
            <Icon of={SquareCheck} />
          </Button>
        </Show>
      }
    />
  );
}
