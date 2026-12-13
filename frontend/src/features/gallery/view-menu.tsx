import { ChevronDown } from "lucide";
import { Show } from "solid-js";

import { usePageCounts } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import {
  useCollections,
  useDeleteCollection,
  useDeleteView,
  useRenameCollection,
  useSaveView,
  useViews,
} from "../../queries/views";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { askText, confirmAction } from "./dialogs";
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

const VIEWS: [string, string, "all" | "review" | "trash" | "uploads" | undefined][] = [
  ["all", "All", "all"],
  ["review", "Review", "review"],
  ["runs", "Runs", undefined],
  ["comparisons", "Comparisons", undefined],
  ["uploads", "Uploads", "uploads"],
  ["trash", "Trash", "trash"],
];
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** The View menu: views, saved views, collections and Save View; its button shows the view and its count, named by the view alone. */
export function ViewMenu(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe(),
    views = useViews(),
    collections = useCollections(),
    renameCollection = useRenameCollection(),
    deleteCollection = useDeleteCollection(),
    saveView = useSaveView(),
    deleteView = useDeleteView(),
    pages = usePageCounts(() => props.kind);
  const byName = <T extends { name: string }>(list: T[] | null | undefined) =>
    [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const go = (view: string) => {
    setTransient(props.kind, {});
    choose(props.kind, { view });
  };
  const saved = () => ready(views)?.find((v) => v.id === c().saved);
  const noun = () => (props.kind === "video" ? "Videos" : "Images");
  const total = () => {
    const v = c().view;
    if (c().saved) return saved()?.count;
    if (v.startsWith("collection:"))
      return ready(collections)?.find((x) => `collection:${x.id}` === v)?.count;
    return VIEWS.find(([id]) => id === v)?.[2] && pages.data
      ? pages.data[VIEWS.find(([id]) => id === v)![2]!]
      : undefined;
  };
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
  const collection = () => ready(collections)?.find((x) => `collection:${x.id}` === c().view);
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
    ...VIEWS.filter(
      ([v]) => v !== "comparisons" || hasPlugin(me, "compare") || hasPlugin(me, "dream"),
    ).map(([v, l, page], i) => ({
      divider: i === 0,
      label: l === "All" ? `All ${noun()}` : l,
      hint: page && pages.data ? String(pages.data[page]) : undefined,
      checked: c().view === v && !c().saved,
      onSelect: () => {
        go(v);
        if (v === "all") clearFilters(props.kind);
      },
    })),
    ...byName(ready(views)).map((v, i) => ({
      section: i ? undefined : "Saved Views",
      label: v.name,
      hint: String(v.count),
      checked: c().saved === v.id,
      onSelect: () => openView(props.kind, v),
    })),
    ...byName(ready(collections)).map((x, i) => ({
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
          run: (name) =>
            void saveView.mutate({
              name,
              filters: viewFilters(props.kind, c()),
            }),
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
    ...(collection()
      ? [
          {
            divider: !saved(),
            label: "Rename Collection…",
            onSelect: () =>
              askText({
                title: "Rename Collection",
                label: "Name",
                action: "Rename",
                initial: collection()!.name,
                run: (name) => void renameCollection.mutate({ id: collection()!.id, name }),
              }),
          },
          {
            label: "Delete Collection",
            danger: true,
            onSelect: () => {
              const { id, name } = collection()!;
              confirmAction({
                title: "Delete Collection",
                action: "Delete",
                body: `${name} is deleted; its items stay in the gallery.`,
                danger: true,
                run: () => {
                  go("all");
                  void deleteCollection.mutate(id);
                },
              });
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
          <Show when={total() !== undefined}>
            <span aria-hidden="true" class="shrink-0 text-xs font-normal text-muted tabular-nums">
              {total()}
            </span>
          </Show>
          <Icon of={ChevronDown} class="shrink-0 text-muted" />
        </Button>
      )}
    />
  );
}
