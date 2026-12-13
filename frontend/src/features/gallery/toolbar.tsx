import { Minus, Plus, Search, SlidersHorizontal, SquareCheck, Upload } from "lucide";
import { createSignal, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Slider } from "../../ui/slider";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { FilterPanel } from "./filters";
import { ImportMenu } from "./import";
import { selecting, setSelecting } from "./selection-state";
import { activeCount, choices, choose, RUN_SORTS, TILES, type Kind, type Sort } from "./state";
import { ViewMenu } from "./view-menu";

const SORTS: SortChoice<Sort>[][] = [
  [
    { value: "newest", label: "Newest" },
    { value: "oldest", label: "Oldest" },
  ],
  [{ value: "starred", label: "Liked First" }],
  [{ value: "shuffle", label: "Shuffle" }],
];
const RUN_GROUPS: (keyof typeof RUN_SORTS)[][] = [
  ["newest", "oldest"],
  ["most", "fewest"],
  ["name", "nameReverse"],
];
/** Search, the View menu, Zoom, Sort, Filters, Select and Import; search expands over the row on phones. */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  search: (el: HTMLInputElement) => void;
}) {
  const c = () => choices(props.kind);
  const noun = () => (props.kind === "video" ? "Videos" : "Images");
  const [searching, setSearching] = createSignal(false);
  const [text, setText] = createSignal(() => c().q);
  let timer = 0;
  // Typing stays local; the list follows a moment later.
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => choose(props.kind, { q: v }), 250);
  };
  const zoom = () => TILES.indexOf(c().tile);
  const grouped = () => c().view === "runs" || c().view === "comparisons";
  // An empty gallery has nothing to search, sort or select; runs and comparisons take no filters or selection.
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
    <label class="relative flex min-w-0 flex-1 items-center md:max-w-72">
      <Icon of={Search} class="pointer-events-none absolute left-3 text-muted" />
      <input
        ref={props.search}
        type="search"
        enterkeyhint="search"
        autofocus={autofocus}
        disabled={empty()}
        placeholder={`Search ${noun()}`}
        aria-label={`Search ${noun()}`}
        value={text()}
        onInput={(e) => type(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            type("");
            setSearching(false);
            e.currentTarget.blur();
          }
          // A phone's Search key keeps the query and gives the toolbar back.
          if (e.key === "Enter") setSearching(false);
        }}
        class="input w-full pl-9 text-base md:text-sm"
      />
    </label>
  );

  return (
    <div class="flex h-12 items-center gap-1 md:h-14 md:gap-2">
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
        <div class="hidden md:flex md:w-64">{field(false)}</div>
        <Button
          class="md:hidden"
          disabled={empty()}
          variant={c().q ? "secondary" : "ghost"}
          label="Search"
          onClick={() => setSearching(true)}
        >
          <Icon of={Search} />
        </Button>
        <ViewMenu kind={props.kind} count={props.count} />
        <div class="ml-auto flex items-center gap-0.5 md:gap-1">
          <Show when={desktop()}>
            <Button
              variant="ghost"
              size="sm"
              label="Zoom Out"
              disabled={zoom() === 0}
              onClick={() => choose(props.kind, { tile: TILES[zoom() - 1] })}
            >
              <Icon of={Minus} />
            </Button>
            <Slider
              label="Zoom"
              hideLabel
              class="w-20"
              min={0}
              max={TILES.length - 1}
              value={zoom()}
              onChange={(i) => choose(props.kind, { tile: TILES[i] })}
              format={(i) => TILES[i]}
            />
            <Button
              variant="ghost"
              size="sm"
              label="Zoom In"
              disabled={zoom() === TILES.length - 1}
              onClick={() => choose(props.kind, { tile: TILES[zoom() + 1] })}
            >
              <Icon of={Plus} />
            </Button>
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
              />
            }
          >
            <SortMenu
              groups={runSorts()}
              value={c().runSort}
              onChange={(runSort) => choose(props.kind, { runSort })}
              disabled={empty()}
            />
          </Show>
          <FilterPanel
            kind={props.kind}
            count={props.count}
            trigger={(p) => (
              <Button
                {...p}
                variant={activeCount(c()) ? "secondary" : "ghost"}
                label="Filters"
                class="relative"
                disabled={grouped() || empty()}
              >
                <Icon of={SlidersHorizontal} />
                <Show when={activeCount(c())}>
                  <span class="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-foreground px-1 text-xs leading-4 font-medium text-background tabular-nums">
                    {activeCount(c())}
                  </span>
                </Show>
              </Button>
            )}
          />
          <Button
            variant={selecting(props.kind) ? "secondary" : "ghost"}
            label="Select"
            aria-pressed={selecting(props.kind)}
            disabled={grouped() || empty()}
            onClick={() => setSelecting(props.kind, !selecting(props.kind))}
          >
            <Icon of={SquareCheck} />
          </Button>
          <ImportMenu
            kind={props.kind}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="Import & Export">
                <Icon of={Upload} />
              </Button>
            )}
          />
        </div>
      </Show>
    </div>
  );
}
