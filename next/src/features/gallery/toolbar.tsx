import {
  ArrowDownUp,
  ChevronDown,
  Search,
  SlidersHorizontal,
  SquareCheck,
  Upload,
  X,
} from "lucide";
import { createSignal, Show } from "solid-js";

import { useCollections, useDeleteView, useSaveView, useViews } from "../../queries/views";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { askText } from "./dialogs";
import { ImportMenu } from "./import";
import {
  activeCount,
  RANGES,
  choices,
  choose,
  clearFilters,
  openView,
  selecting,
  setSelecting,
  setTransient,
  viewFilters,
  type Kind,
  type Sort,
} from "./state";

const VIEWS: [string, string][] = [
  ["all", "All"],
  ["review", "Review"],
  ["runs", "Runs"],
  ["comparisons", "Comparisons"],
  ["uploads", "Uploads"],
  ["trash", "Trash"],
];
const SORTS: [Sort, string][] = [
  ["newest", "Newest"],
  ["oldest", "Oldest"],
  ["liked", "Starred First"],
  ["disliked", "Hidden First"],
  ["random", "Random"],
  ["variety", "Variety"],
];
const TILES = [
  ["s", "Small"],
  ["m", "Medium"],
  ["l", "Large"],
] as const;
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** Search, the View menu, Sort, Filters, Select and Import; search expands over the row on phones. */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  onFilters: () => void;
  search: (el: HTMLInputElement) => void;
}) {
  const c = () => choices(props.kind);
  const views = useViews(),
    collections = useCollections(),
    saveView = useSaveView(),
    deleteView = useDeleteView();
  const [searching, setSearching] = createSignal(false);
  const [text, setText] = createSignal(() => c().q);
  let timer = 0;
  // Typing stays local; the list follows a moment later.
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => choose(props.kind, { q: v }), 250);
  };
  const go = (view: string) => {
    setTransient(props.kind, {});
    choose(props.kind, { view });
  };
  const saved = () => ready(views)?.find((v) => v.id === c().saved);
  const noun = () => (props.kind === "video" ? "Videos" : "Images");
  const label = () => {
    if (c().view.startsWith("collection:"))
      return (
        ready(collections)?.find((x) => `collection:${x.id}` === c().view)?.name ?? "Collection"
      );
    return (
      saved()?.name ??
      (c().view === "all" ? `All ${noun()}` : (VIEWS.find(([v]) => v === c().view)?.[1] ?? "All"))
    );
  };
  const autoName = () =>
    [
      ...c().model,
      c().starred ? "Starred" : "",
      c().date ? RANGES[c().date as keyof typeof RANGES].label : "",
      c().q,
    ]
      .filter(Boolean)
      .join(" · ") || noun();
  const viewItems = (): MenuItem[] => [
    ...VIEWS.map(([v, l]) => ({
      label: l === "All" ? `All ${noun()}` : l,
      checked: c().view === v && !c().saved,
      onSelect: () => {
        go(v);
        if (v === "all") clearFilters(props.kind);
      },
    })),
    ...(ready(views) ?? []).map((v, i) => ({
      section: i ? undefined : "Saved Views",
      label: v.name,
      hint: String(v.count),
      checked: c().saved === v.id,
      onSelect: () => openView(props.kind, v),
    })),
    ...(ready(collections) ?? []).map((x, i) => ({
      section: i ? undefined : "Collections",
      label: x.name,
      hint: String(x.count),
      checked: c().view === `collection:${x.id}`,
      onSelect: () => go(`collection:${x.id}`),
    })),
    {
      divider: true,
      label: "Save View…",
      disabled: !activeCount(c()) && !c().q,
      onSelect: () =>
        askText({
          title: "Save View",
          label: "Name",
          action: "Save",
          initial: autoName(),
          run: (name) => void saveView.mutate({ name, filters: viewFilters(props.kind, c()) }),
        }),
    },
    ...(saved()
      ? [
          {
            label: "Update View",
            onSelect: () =>
              void saveView.mutate({
                id: saved()!.id,
                name: saved()!.name,
                filters: viewFilters(props.kind, c()),
              }),
          },
          {
            label: "Rename View…",
            onSelect: () =>
              askText({
                title: "Rename View",
                label: "Name",
                action: "Rename",
                initial: saved()!.name,
                run: (name) =>
                  void saveView.mutate({
                    id: saved()!.id,
                    name,
                    filters: saved()!.filters as never,
                  }),
              }),
          },
          {
            label: "Delete View",
            danger: true,
            onSelect: () => {
              void deleteView.mutate(saved()!.id);
              choose(props.kind, { saved: undefined });
            },
          },
        ]
      : []),
    ...TILES.map(([v, l], i) => ({
      section: i ? undefined : "Tile Size",
      label: l,
      checked: c().tile === v,
      onSelect: () => choose(props.kind, { tile: v }),
    })),
  ];
  const sortItems = (): MenuItem[] =>
    SORTS.map(([v, l]) => ({
      label: l,
      checked: c().sort === v,
      onSelect: () => choose(props.kind, { sort: v }),
    }));
  const field = (autofocus: boolean) => (
    <label class="relative flex min-w-0 flex-1 items-center md:max-w-72">
      <Icon of={Search} class="pointer-events-none absolute left-3 size-4 text-muted" />
      <input
        ref={props.search}
        type="search"
        enterkeyhint="search"
        autofocus={autofocus}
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
        }}
        class="input w-full pl-9 text-base md:text-sm"
      />
    </label>
  );

  return (
    <div class="flex h-14 items-center gap-1 px-2 md:gap-2 md:px-0">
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
        <Menu
          label="View"
          placement="bottom-start"
          items={viewItems()}
          trigger={(p) => (
            <Button
              {...p}
              variant="ghost"
              class="-ml-1 min-w-0 gap-1 px-2! text-base font-medium md:text-sm"
            >
              <span class="truncate">{label()}</span>
              <Icon of={ChevronDown} class="size-4 shrink-0 text-muted" />
            </Button>
          )}
        />
        <Show when={props.count !== undefined}>
          <span class="hidden text-sm text-muted tabular-nums sm:inline">{props.count}</span>
        </Show>
        <div class="ml-auto flex items-center gap-0.5 md:gap-1">
          <div class="hidden md:flex">{field(false)}</div>
          <Button
            class="md:hidden"
            variant={c().q ? "secondary" : "ghost"}
            label="Search"
            onClick={() => setSearching(true)}
          >
            <Icon of={Search} />
          </Button>
          <Menu
            label="Sort"
            items={sortItems()}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="Sort">
                <Icon of={ArrowDownUp} />
              </Button>
            )}
          />
          <Button
            variant={activeCount(c()) ? "secondary" : "ghost"}
            label="Filters"
            class="relative"
            onClick={() => props.onFilters()}
          >
            <Icon of={SlidersHorizontal} />
            <Show when={activeCount(c())}>
              <span class="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-foreground px-1 text-xs leading-4 font-medium text-background tabular-nums">
                {activeCount(c())}
              </span>
            </Show>
          </Button>
          <Button
            variant={selecting(props.kind) ? "secondary" : "ghost"}
            label={selecting(props.kind) ? "Done Selecting" : "Select"}
            onClick={() => setSelecting(props.kind, !selecting(props.kind))}
          >
            <Icon of={selecting(props.kind) ? X : SquareCheck} />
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
