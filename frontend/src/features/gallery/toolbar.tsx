import { useSearchParams } from "@solidjs/router";
import { GalleryHorizontalEnd, Search, SquareCheck, Upload } from "lucide";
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
import { TextField } from "../../ui/text-field";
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
/**
 * The View menu and Import, then Search, Zoom, Review Unrated, Sort, Filters and Select last; a
 * phone's Search expands over the row.
 */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  /** Takes what opens Search: the field on a wide screen, else the phone's search row. */
  search: (open: () => void) => void;
}) {
  const c = () => choices(props.kind);
  const pages = usePageCounts(() => props.kind);
  const noun = () => TABS[galleryPage(props.kind)].label;
  const [searching, setSearching] = createSignal(false);
  // Comparisons keep their Show filter in the address, as their list reads it.
  const [params, setParams] = useSearchParams<{ show?: string }>();
  const setShow = (show: string) => setParams({ show: show || undefined }, { replace: true });
  const [text, setText] = createSignal(() => c().q);
  let input: HTMLInputElement | undefined;
  untrack(() => props.search)(() => (desktop() ? input?.focus() : setSearching(true)));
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
  const field = (autofocus: boolean) => (
    <TextField
      ref={(el) => (input = el)}
      label={`Search ${noun()}`}
      hideLabel
      placeholder={`Search ${noun()}`}
      type="search"
      inputmode="search"
      enterkeyhint="search"
      icon={<Icon of={Search} />}
      clearable
      autofocus={autofocus}
      disabled={empty()}
      value={text()}
      onChange={type}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          type("");
          setSearching(false);
          (e.currentTarget as HTMLInputElement).blur();
        }
        // A phone's Search key keeps the query and gives the toolbar back.
        if (e.key === "Enter") setSearching(false);
      }}
      class="min-w-0 flex-1 md:max-w-72"
    />
  );

  return (
    <div
      class={[
        "flex h-12 items-center gap-1 md:h-14 md:gap-2",
        // The counts bring Review Unrated and the view's total, widening the row, so it shows once they're in.
        { invisible: pages.isPending },
      ]}
    >
      <Show
        when={!searching()}
        fallback={
          <>
            {field(true)}
            <Button
              variant="ghost"
              onClick={() => {
                type("");
                setSearching(false);
              }}
            >
              Cancel
            </Button>
          </>
        }
      >
        <div class="flex min-w-0 items-center gap-1 md:flex-1 md:gap-3">
          <ViewMenu kind={props.kind} count={props.count} />
          <ImportMenu
            kind={props.kind}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="Import">
                <Icon of={Upload} />
              </Button>
            )}
          />
          <div class="hidden min-w-0 flex-1 md:flex md:max-w-72">{field(false)}</div>
          <Show when={desktop()}>
            <FilterChips kind={props.kind} inline />
          </Show>
        </div>
        <div class="ml-auto flex items-center gap-0.5 max-[359px]:gap-0 md:gap-1">
          <Button
            class="md:hidden"
            disabled={empty()}
            variant={c().q ? "secondary" : "ghost"}
            label="Search"
            onClick={() => setSearching(true)}
          >
            <Icon of={Search} />
          </Button>
          {/* Review shows one card, and runs and comparisons size their own rows, so there are no tiles to size. */}
          <Show when={desktop() && c().view !== "review" && !grouped()}>
            <Zoom
              class="mr-2"
              columns={columnsOf(c())}
              onChange={(n) => setColumns(props.kind, n)}
            />
          </Show>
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
          <Button
            variant={selecting(props.kind) ? "secondary" : "ghost"}
            label="Select"
            aria-pressed={selecting(props.kind) ? "true" : "false"}
            disabled={grouped() || empty()}
            onClick={() => setSelecting(props.kind, !selecting(props.kind))}
          >
            <Icon of={SquareCheck} />
          </Button>
        </div>
      </Show>
    </div>
  );
}
