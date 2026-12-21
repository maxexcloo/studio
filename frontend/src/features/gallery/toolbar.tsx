import { useSearchParams } from "@solidjs/router";
import { GalleryHorizontalEnd, SquareCheck, Upload } from "lucide";
import { createSignal, lazy, Loading, Show, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { ready } from "../../queries/client";
import { usePageCounts } from "../../queries/media";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { LoadingState } from "../../ui/empty";
import { FilterMenu, FilterPopup, RATING_OPTIONS } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { SortMenu } from "../../ui/sort-menu";
import { Toolbar as ToolbarShell } from "../../ui/toolbar";
import { Zoom } from "../../ui/zoom";
import { TABS } from "../shell/pages";
import { FilterChips } from "./filter-chips";
import { activeCount } from "./filters";
import { ImportMenu } from "./import";
import { selecting, setSelecting } from "./selection-state";
import {
  choices,
  choose,
  clearFilters,
  columnsOf,
  filtersChanged,
  RUN_SORTS,
  setColumns,
  SORTS,
  setTransient,
  type Kind,
  galleryPage,
} from "./state";
import { ViewMenu } from "./view-menu";

/** Fetched ahead by the shell while idle, so Filters opens without a loading state. */
export const FilterBody = lazy(() =>
  import("./filter-body").then((m) => ({ default: m.FilterBody })),
);
// A comparison has no Unrated filter: it is Liked, Disliked or neither.
const SHOWS = [
  ...RATING_OPTIONS.filter((o) => o.value !== "neutral"),
  { value: "archived", label: "Archived" },
];
const RUN_GROUPS: (keyof typeof RUN_SORTS)[][] = [
  ["most", "fewest"],
  ["name", "nameReverse"],
  ["newest", "oldest"],
];
/** The gallery's toolbar: the View menu (and on desktop the active filters), then the shared controls. */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  /** Takes what opens Search: the field on a wide screen, else the phone's search row. */
  search: (open: () => void) => void;
}) {
  const c = () => choices(props.kind);
  const pages = usePageCounts(() => props.kind);
  // Comparisons keep their Show filter in the address, as their list reads it.
  const [params, setParams] = useSearchParams<{ show?: string }>();
  const setShow = (show: string) => setParams({ show: show || undefined }, { replace: true });
  const [text, setText] = createSignal(() => c().q);
  let timer = 0;
  // Typing stays local; the list follows a moment later.
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => choose(props.kind, { q: v }), 250);
  };
  const grouped = () => c().view === "runs" || c().view === "comparisons";
  // An empty gallery has nothing to search, sort or select; runs take no filters, and neither runs nor comparisons a selection.
  const empty = () => props.count === 0 && !c().q && !activeCount(c());
  const runSorts = () =>
    RUN_GROUPS.map((group) =>
      group.map((v) => ({
        value: v,
        label:
          c().view === "comparisons" ? RUN_SORTS[v].replace("Items", "Variants") : RUN_SORTS[v],
      })),
    );

  return (
    <ToolbarShell
      placed
      // The counts bring Review Unrated and the view's total, widening the row, so it shows once they're in.
      class={pages.isPending ? "invisible" : undefined}
      noun={TABS[galleryPage(props.kind)].label}
      q={text()}
      onQ={type}
      searchDisabled={empty()}
      opener={untrack(() => props.search)}
      start={
        <>
          <ViewMenu kind={props.kind} count={props.count} />
          <Show when={desktop()}>
            <FilterChips kind={props.kind} inline />
          </Show>
        </>
      }
      zoom={
        // Review shows one card, and runs and comparisons size their own rows, so there are no tiles to size.
        <Show when={desktop() && c().view !== "review" && !grouped()}>
          <Zoom class="mr-2" columns={columnsOf(c())} onChange={(n) => setColumns(props.kind, n)} />
        </Show>
      }
      sort={
        <Show
          when={grouped()}
          fallback={
            <SortMenu
              groups={SORTS.map((g) =>
                g.filter((o) => o.value !== "starred" || c().view !== "review"),
              ).filter((g) => g.length)}
              value={c().sort}
              onChange={(sort) => choose(props.kind, { sort })}
              disabled={empty()}
              fallback="newest"
            />
          }
        >
          <SortMenu
            groups={runSorts()}
            value={c().runSort}
            onChange={(runSort) => choose(props.kind, { runSort })}
            disabled={empty()}
            fallback="newest"
          />
        </Show>
      }
      filters={
        <Show
          when={c().view === "comparisons"}
          fallback={
            <FilterPopup
              active={activeCount(c())}
              onReset={() => clearFilters(props.kind, c().q)}
              changed={filtersChanged(props.kind)}
              class="w-128 outline-none"
              disabled={grouped() || empty()}
            >
              <Loading fallback={<LoadingState label="Loading Filters" />}>
                <FilterBody kind={props.kind} />
              </Loading>
            </FilterPopup>
          }
        >
          <FilterMenu
            active={+!!params.show}
            onReset={() => setShow("")}
            items={SHOWS.map((o) => ({
              label: o.label,
              checked: params.show === o.value,
              onSelect: () => setShow(o.value),
            }))}
          />
        </Show>
      }
      tools={
        <Show when={c().view !== "review" && !grouped() && ready(pages)?.review}>
          {(n) => (
            <Button
              variant="ghost"
              label="Review Unrated"
              class="relative"
              onClick={() => {
                setTransient(props.kind, {});
                choose(props.kind, { view: "review" });
              }}
            >
              <Icon of={GalleryHorizontalEnd} />
              <CountBadge count={n()} />
            </Button>
          )}
        </Show>
      }
      imports={
        <ImportMenu
          kind={props.kind}
          trigger={(p) => (
            <Button {...p} variant="ghost" label="Import">
              <Icon of={Upload} />
            </Button>
          )}
        />
      }
      primary={
        <Button
          variant={selecting(props.kind) ? "secondary" : "ghost"}
          label="Select"
          aria-pressed={selecting(props.kind) ? "true" : "false"}
          disabled={grouped() || empty()}
          onClick={() => setSelecting(props.kind, !selecting(props.kind))}
        >
          <Icon of={SquareCheck} />
        </Button>
      }
    />
  );
}
