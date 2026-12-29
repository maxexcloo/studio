import { useNavigate } from "@solidjs/router";
import { BookmarkPlus, Layers, LayoutGrid, ListVideo, Pencil, Save, Trash2 } from "lucide";
import { Show } from "solid-js";

import { api } from "../../api/client";
import type { StoreCollection, StorePreferences } from "../../api/types.gen";
import { hasView, IMPORTED_VIEWS, isImportedView, VIEWS } from "../../app/gallery-link";
import {
  choices,
  choose,
  reviewListed,
  setTransient,
  showAll,
  transient,
  viewIsOrigin,
  type Kind,
  type Scope,
} from "../../app/gallery-state";
import { sortedBy } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { desktop } from "../../lib/viewport";
import { ready } from "../../queries/client";
import { usePageCounts } from "../../queries/media";
import { hasPlugin, useMe, usePreferences, useSavePreferences } from "../../queries/settings";
import {
  useCollections,
  useDeleteCollection,
  useDeleteView,
  useRenameCollection,
  useSaveView,
} from "../../queries/views";
import { Button } from "../../ui/button";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byLabel, group } from "../../ui/menu-items";
import { layoutRows, showRows, tileShown, type Layout } from "../../ui/tile-view";
import { SHOW_TRIGGER } from "../../ui/toolbar";
import { listToAdd, useAddToProject } from "./add-to-project";
import { filterOf, narrowed, openView, viewFilters } from "./filters";
import { preloadReview } from "./review-preload";
import { useGalleryViews, useSaveViewAs } from "./save-view";
import { HANDED, useChatAboutThese } from "./selection-menus";

/** What the gallery's tiles show. */
export const galleryShow = (p?: StorePreferences) =>
  tileShown({
    actions: p?.tileActions,
    badges: p?.tileBadges,
    captions: p?.tileCaptions,
    differences: p?.tileDifferences,
  });

/** How the list groups: All as it is, the rest folded into one tile each. */
const GROUPS = ["all", "chats", "comparisons", "runs"];
/** Views that narrow the gallery by rating, Dream, review or archive state. */
const NARROWED = ["liked", "disliked", "dream", "review", "archived"];

/** How the gallery shows its items, as Browse's View: an icon in the toolbar's right-hand group. */
export function DisplayMenu(props: { kind: Scope }) {
  const c = () => choices(props.kind);
  const prefs = usePreferences(),
    savePrefs = useSavePreferences();
  const setLayout = (layout: Layout) => choose(props.kind, { layout });
  return (
    <Menu
      label="View"
      items={() => [
        ...layoutRows(c().layout, setLayout),
        ...(props.kind !== "discards"
          ? [
              {
                divider: true,
                label: "Compact Days",
                description: "Days that fit share one row.",
                toggle: true,
                checked: ready(prefs)?.compactDays === true,
                onSelect: () => savePrefs.mutate({ compactDays: !ready(prefs)?.compactDays }),
              },
            ]
          : []),
        ...(props.kind === "image"
          ? [
              {
                label: "Upscales as Items",
                description: "Each upscale gets its own tile.",
                toggle: true,
                checked: c().upscales,
                onSelect: () => choose(props.kind, { upscales: !c().upscales }),
              },
            ]
          : []),
        // A sound always has its caption, having no picture to tell it by.
        ...showRows(
          galleryShow(ready(prefs)),
          (s) =>
            savePrefs.mutate({
              tileActions: s.actions,
              tileBadges: s.badges,
              tileCaptions: s.captions,
              tileDifferences: s.differences,
            }),
          props.kind === "audio"
            ? ["actions", "badges", "differences"]
            : props.kind === "discards"
              ? ["actions", "badges", "captions"]
              : ["actions", "badges", "captions", "differences"],
        ),
      ]}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="View">
          <Icon of={LayoutGrid} />
        </Button>
      )}
    />
  );
}

/**
 * What the gallery shows: views, saved views, collections and Save View. Its button names the view
 * and, once known, `count`: what the view's search and filters leave.
 */
export function ViewMenu(props: { kind: Kind; count?: number }) {
  const c = () => choices(props.kind);
  const me = useMe(),
    navigate = useNavigate(),
    // Each gallery lists the views saved in it.
    mine = useGalleryViews(() => props.kind),
    saveAs = useSaveViewAs(() => props.kind),
    collections = useCollections(),
    renameCollection = useRenameCollection(),
    deleteCollection = useDeleteCollection(),
    saveView = useSaveView(),
    deleteView = useDeleteView(),
    pages = usePageCounts(() => props.kind),
    toProject = useAddToProject(),
    chatAboutThese = useChatAboutThese();
  const go = (view: string) => {
    setTransient(props.kind, {});
    // Leaving a saved view keeps it as the one Update saves to.
    choose(props.kind, { view, saved: undefined, edited: c().saved ?? c().edited });
  };
  const saved = () => mine()?.find((v) => v.id === c().saved);
  // The view Update saves to: the open one, or the one the filters have since moved away from.
  const updating = () => saved() ?? mine()?.find((v) => v.id === c().edited);
  // What this page lists of a collection, which may hold other kinds too.
  const held = (x: StoreCollection) => x.kinds?.[props.kind] ?? 0;
  const total = () => {
    const v = c().view;
    if (v === "review" || props.count !== undefined) return props.count;
    if (c().saved) return saved()?.count;
    if (v.startsWith("collection:")) return collection() && held(collection()!);
    const page = VIEWS.find(([id]) => id === v)?.[0];
    return page ? ready(pages)?.[page] : undefined;
  };
  const collectionName = () =>
    ready(collections)?.find((x) => `collection:${x.id}` === c().view)?.name;
  const viewName = () =>
    c().view.startsWith("collection:")
      ? (collectionName() ?? "Collection")
      : (VIEWS.find(([v]) => v === c().view)?.[1] ?? "All");
  const label = () => {
    if (saved()) return saved()!.name;
    // All counts everything; narrowed, it counts only what matches.
    if (c().view === "all" && !c().saved && narrowed(props.kind)) return "Found";
    return viewName();
  };
  // A saved view in a collection has its own Rename and Delete in place of the collection's.
  const collection = () =>
    saved() ? undefined : ready(collections)?.find((x) => `collection:${x.id}` === c().view);
  const viewRow = ([v, l]: (typeof VIEWS)[number]): MenuItem => ({
    label: l,
    hint: ready(pages)?.[v]?.toString(),
    checked: c().view === v && !c().saved,
    onSelect: () => {
      go(v);
      if (v === "all") showAll(props.kind);
    },
  });
  // How the list groups, then ratings/Dream/Review/Archived, then imported views.
  const viewItems = (): MenuItem[] => {
    const has = VIEWS.filter(
      ([v]) =>
        hasView(v, props.kind, (id) => hasPlugin(me, id)) &&
        // Archived shows once anything is archived.
        (v !== "archived" || !!ready(pages)?.archived || c().view === v),
    );
    const part = (divider: boolean, views: typeof has) =>
      views.map((x, i) => ({ ...viewRow(x), divider: divider && !i }));
    const ordered = (ids: readonly string[]) =>
      ids.map((id) => has.find(([v]) => v === id)).filter((x): x is (typeof has)[number] => !!x);
    return [
      ...part(false, ordered(GROUPS)),
      ...part(true, ordered(NARROWED)),
      ...part(true, ordered(IMPORTED_VIEWS)),
      ...(props.kind === "video" && hasPlugin(me, "storyboard")
        ? [
            {
              divider: true,
              label: "Storyboards",
              icon: <Icon of={ListVideo} />,
              onSelect: () => navigate("/storyboard"),
            },
          ]
        : []),
      ...rest(),
    ];
  };
  // Everything the view lists, as its search and filters leave it, up to the hundred one request reads.
  const listed = () => {
    const { jump: _jump, ...narrowing } = transient(props.kind);
    return api
      .request("GET /api/media", {
        query: { ...filterOf(props.kind, c(), narrowing), limit: String(HANDED) },
      })
      .then((r) => r.items ?? []);
  };
  /** What a review of the list is of: its collection, saved view or view, and its search. */
  const title = () => {
    const view = saved()?.name ?? (c().view === "all" ? "" : viewName());
    const { thread, set, similar } = transient(props.kind);
    return (
      [view, c().q.trim() && `“${c().q.trim()}”`].filter(Boolean).join(" · ") ||
      (thread || set || similar ? "" : "Filtered")
    );
  };
  // What acts on all the view lists. Review has its own row above, and a folded view stands for
  // more than it lists.
  const these = (): MenuItem[] => {
    const inCollection = c().view.startsWith("collection:");
    const many = (props.count ?? 0) > HANDED,
      none = !props.count;
    const capped = (rows: MenuItem[]) =>
      rows.map((row) =>
        many || none
          ? {
              ...row,
              disabled: true,
              items: undefined,
              description: many ? `Takes up to ${HANDED} items.` : undefined,
            }
          : row,
      );
    return byLabel([
      ...(inCollection && props.kind !== "audio"
        ? capped([
            ...toProject(listToAdd(collectionName() ?? "", listed)),
            ...chatAboutThese(props.kind, listed),
          ])
        : []),
      ...(reviewable()
        ? [
            {
              label: "Review These",
              icon: <Icon of={Layers} />,
              disabled: none,
              onSelect: () => reviewListed(props.kind, title()),
            },
          ]
        : []),
    ]);
  };
  const reviewable = () =>
    hasView("review", props.kind, () => true) &&
    !["archived", "chats", "comparisons", "review"].includes(c().view) &&
    !transient(props.kind).ids &&
    (c().view.startsWith("collection:") ||
      viewIsOrigin(c()) ||
      isImportedView(c().view) ||
      !!c().saved ||
      narrowed(props.kind));
  const rest = (): MenuItem[] => [
    // One holding only other kinds is left to their pages; an empty one is on every page.
    ...sortedBy(
      ready(collections)?.filter((x) => held(x) || !x.count || c().view === `collection:${x.id}`),
      (c) => c.name,
    ).map((x, i) => ({
      section: i ? undefined : "Collections",
      label: x.name,
      hint: String(held(x)),
      checked: c().view === `collection:${x.id}` && !c().saved,
      onSelect: () => go(`collection:${x.id}`),
    })),
    ...sortedBy(mine(), (v) => v.name).map((v, i) => ({
      section: i ? undefined : "Saved Views",
      label: v.name,
      hint: String(v.count),
      checked: c().saved === v.id,
      onSelect: () => openView(props.kind, v),
    })),
    ...group(these()),
    // Rename, save and update A–Z, then the deletes on their own.
    ...(collection()
      ? [
          {
            divider: true,
            label: "Rename Collection…",
            icon: <Icon of={Pencil} />,
            onSelect: () =>
              askText({
                title: "Rename Collection",
                label: "Name",
                action: "Rename",
                initial: collection()!.name,
                refuse: taken(ready(collections), collection()!.name),
                run: (name) => void renameCollection.mutate({ id: collection()!.id, name }),
              }),
          },
        ]
      : []),
    ...(saved()
      ? [
          {
            divider: !collection(),
            label: "Rename View…",
            icon: <Icon of={Pencil} />,
            onSelect: () =>
              askText({
                title: "Rename View",
                label: "Name",
                action: "Rename",
                initial: saved()!.name,
                refuse: taken(mine(), saved()!.name),
                run: (name) =>
                  void saveView.mutate({
                    id: saved()!.id,
                    name,
                    filters: saved()!.filters as never,
                  }),
              }),
          },
        ]
      : []),
    ...(saveAs.offered()
      ? [
          {
            divider: !collection() && !saved(),
            label: "Save View…",
            icon: <Icon of={BookmarkPlus} />,
            disabled: !saveAs.ready(),
            description: saveAs.ready() ? undefined : "Filter or sort first.",
            onSelect: saveAs.ask,
          },
        ]
      : []),
    ...(updating() && saveAs.offered()
      ? [
          {
            label: saved() ? "Update View" : `Update ${updating()!.name}`,
            icon: <Icon of={Save} />,
            onSelect: () => {
              const { id, name } = updating()!;
              void saveView.mutate({ id, name, filters: viewFilters(props.kind, c()) });
              choose(props.kind, { saved: id, edited: undefined });
            },
          },
        ]
      : []),
    ...(collection()
      ? [
          {
            divider: true,
            label: "Delete Collection",
            icon: <Icon of={Trash2} />,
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
    ...(saved()
      ? [
          {
            divider: !collection(),
            label: "Delete View",
            icon: <Icon of={Trash2} />,
            danger: true,
            onSelect: () => {
              const { id, name, filters } = saved()!;
              choose(props.kind, { saved: undefined });
              void deleteView.mutate(id).then(
                () =>
                  undoable(
                    `Deleted ${name}`,
                    () => void saveView.mutate({ name, filters: filters as never }),
                  ),
                () => {},
              );
            },
          },
        ]
      : []),
  ];
  return (
    <Menu
      label="Show"
      placement="bottom-start"
      onOpen={() => {
        if (c().view !== "review") preloadReview(props.kind);
      }}
      items={viewItems()}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          menu
          // Beside a desktop's search, which gives way first, the name shows whole.
          class={SHOW_TRIGGER}
        >
          <span class="truncate md:max-w-64">{label()}</span>
          {/* A phone has no room for the count beside a long view's name, but for what a search found or Review has left. */}
          <Show when={desktop() || c().view === "review" || label() === "Found"}>
            {/* It keeps room for four figures, so the count arriving or changing moves nothing beside it. */}
            <span
              class={[
                "shrink-0 text-left font-normal text-muted tabular-nums max-[359px]:hidden",
                c().view === "review" ? "min-w-[8ch]" : "min-w-[4ch]",
              ]}
            >
              {total() === undefined
                ? undefined
                : c().view === "review"
                  ? `${total()} Left`
                  : total()}
            </span>
          </Show>
        </Button>
      )}
    />
  );
}
