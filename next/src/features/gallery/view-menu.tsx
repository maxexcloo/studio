import { ChevronDown } from "lucide";
import { Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { useCollections, useDeleteView, useSaveView, useViews } from "../../queries/views";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { askText } from "./dialogs";
import {
  RATINGS,
  activeCount,
  RANGES,
  choices,
  choose,
  clearFilters,
  openView,
  setTransient,
  viewFilters,
  type Kind,
} from "./state";

const VIEWS: [string, string][] = [
  ["all", "All"],
  ["review", "Review"],
  ["runs", "Runs"],
  ["comparisons", "Comparisons"],
  ["uploads", "Uploads"],
  ["trash", "Trash"],
];
const TILES = [
  ["s", "Small"],
  ["m", "Medium"],
  ["l", "Large"],
] as const;
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** The View menu: views, saved views, collections, Save View and Tile Size; its button shows the view and its count, named by the view alone. */
export function ViewMenu(props: { kind: Kind; count?: number }) {
  const c = () => choices(props.kind);
  const me = useMe(),
    views = useViews(),
    collections = useCollections(),
    saveView = useSaveView(),
    deleteView = useDeleteView();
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
      c().rating ? RATINGS[c().rating as keyof typeof RATINGS] : "",
      c().date ? RANGES[c().date as keyof typeof RANGES].label : "",
      c().q,
    ]
      .filter(Boolean)
      .join(" · ") || noun();
  const viewItems = (): MenuItem[] => [
    ...TILES.map(([v, l], i) => ({
      section: i ? undefined : "Tile Size",
      label: l,
      checked: c().tile === v,
      onSelect: () => choose(props.kind, { tile: v }),
    })),
    ...VIEWS.filter(([v]) => v !== "comparisons" || hasPlugin(me, "compare")).map(([v, l], i) => ({
      divider: i === 0,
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
  ];
  return (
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
          <Show when={props.count}>
            <span aria-hidden="true" class="font-normal text-muted tabular-nums">
              {props.count}
            </span>
          </Show>
          <Icon of={ChevronDown} class="size-4 shrink-0 text-muted" />
        </Button>
      )}
    />
  );
}
