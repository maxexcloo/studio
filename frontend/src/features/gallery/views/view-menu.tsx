import { BookmarkPlus, Layers, LayoutGrid, Pencil, Save, Trash2 } from "lucide";
import { Show } from "solid-js";

import { api } from "../../../api/client";
import type { StoreCollection } from "../../../api/types.gen";
import { hasView, VIEWS } from "../../../app/gallery/gallery-link";
import {
  choices,
  choose,
  output,
  reviewListed,
  setTransient,
  showAll,
  transient,
  type Kind,
  type Scope,
} from "../../../app/gallery/gallery-state";
import { sortedBy } from "../../../lib/lists/sort";
import { desktop } from "../../../lib/screen/viewport";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
} from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import {
  useCollections,
  useDeleteCollection,
  useRenameCollection,
} from "../../../queries/media/collections";
import { SHOW_TRIGGER } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { askText, confirmAction, taken } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem } from "../../../ui/menus/menu";
import { byLabel, group } from "../../../ui/menus/menu-items";
import { undoable } from "../../../ui/notices/undo";
import { HANDED, useChatAboutThese } from "../../items/menus/selection-menus";
import { listToAdd, useAddToProject } from "../../items/send/add-to-project";
import { viewIsOrigin } from "../filters/defaults";
import { IMPORTED_VIEWS, isImportedView } from "../filters/facets";
import { filterOf, narrowed, openView, viewFilters } from "../filters/filters";
import { preloadReview } from "../review/review-preload";
import { displayRows } from "./display-rows";
import { OUTPUTS, useAudible, useGalleryCounts } from "./outputs";
import { useDeleteView, useSaveView } from "./queries";
import { useGalleryViews, useSaveViewAs } from "./save-view";

/** How the list groups: All as it is, the rest folded into one tile each. */
const GROUPS = ["all", "chats", "comparisons", "runs"];
/** Views that narrow the gallery by rating, Dream, review or archive state. */
const NARROWED = ["liked", "disliked", "dream", "review", "archived"];

/** How the gallery shows its items, as Browse's View: an icon in the toolbar's right-hand group. */
export function DisplayMenu(props: { kind: Scope }) {
  const c = () => choices(props.kind);
  const prefs = usePreferences(),
    savePrefs = useSavePreferences();
  return (
    <Menu
      label="View"
      items={() => {
        const kind = props.kind;
        return displayRows(
          kind,
          { ...c(), output: output(kind) },
          ready(prefs),
          (patch) => choose(kind, patch),
          (patch) => void savePrefs.mutate(patch),
        );
      }}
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
    // Each gallery lists the views saved in it.
    mine = useGalleryViews(() => props.kind),
    saveAs = useSaveViewAs(() => props.kind),
    collections = useCollections(),
    renameCollection = useRenameCollection(),
    deleteCollection = useDeleteCollection(),
    saveView = useSaveView(),
    deleteView = useDeleteView(),
    pages = useGalleryCounts(() => props.kind),
    audible = useAudible(),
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
  const held = (x: StoreCollection) =>
    props.kind === "image"
      ? (x.kinds?.image ?? 0)
      : (["video", "audio"] as const).reduce(
          (n, k) => n + ((output("video") || k) === k ? (x.kinds?.[k] ?? 0) : 0),
          0,
        );
  const total = () => {
    const v = c().view;
    if (v === "review" || props.count !== undefined) return props.count;
    if (c().saved) return saved()?.count;
    if (v.startsWith("collection:")) return collection() && held(collection()!);
    const page = VIEWS.find(([id]) => id === v)?.[0];
    return page ? pages.views()?.[page] : undefined;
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
    const only = props.kind === "video" && output("video");
    if (!only || c().view === "review") return viewName();
    const name = OUTPUTS.find((o) => o.value === only)!.label;
    return c().view === "all" ? name : `${viewName()} · ${name}`;
  };
  // A saved view in a collection has its own Rename and Delete in place of the collection's.
  const collection = () =>
    saved() ? undefined : ready(collections)?.find((x) => `collection:${x.id}` === c().view);
  const viewRow = ([v, l]: (typeof VIEWS)[number]): MenuItem => ({
    label: l,
    hint: pages.views()?.[v]?.toString(),
    checked: c().view === v && !c().saved,
    onSelect: () => {
      go(v);
      if (v === "all") showAll(props.kind);
    },
  });
  // Videos leads with what it lists while there is audio to tell apart. Another choice keeps the search
  // and filters; the one already made lists it all again, as All does everywhere.
  const outputRows = (): MenuItem[] =>
    OUTPUTS.map(({ value, label }) => ({
      label,
      hint: pages.held(value)?.all.toString(),
      checked: output("video") === value && (!!value || (c().view === "all" && !c().saved)),
      onSelect: () => {
        const same = output("video") === value;
        go("all");
        if (same) showAll("video");
        else choose("video", { output: value });
      },
    }));
  const withAudio = () => props.kind === "video" && (audible() || !!output("video"));
  // How the list groups, then ratings/Dream/Review/Archived, then imported views.
  const viewItems = (): MenuItem[] => {
    const has = VIEWS.filter(
      ([v]) =>
        hasView(v, props.kind, output(props.kind), (id) => hasPlugin(me, id)) &&
        // Archived shows once anything is archived.
        (v !== "archived" || !!pages.views()?.archived || c().view === v),
    );
    const part = (divider: boolean, views: typeof has) =>
      views.map((x, i) => ({ ...viewRow(x), divider: divider && !i }));
    const ordered = (ids: readonly string[]) =>
      ids.map((id) => has.find(([v]) => v === id)).filter((x): x is (typeof has)[number] => !!x);
    return [
      ...(withAudio()
        ? [...outputRows(), ...part(true, ordered(GROUPS.filter((v) => v !== "all")))]
        : part(false, ordered(GROUPS))),
      ...part(true, ordered(NARROWED)),
      ...part(true, ordered(IMPORTED_VIEWS)),
      ...rest(),
    ];
  };
  /** Whether the open collection holds a video, as sound goes to no project or chat. */
  const clips = () => !!collection()?.kinds?.video;
  // Everything to look at in what the view lists, as its search and filters leave it, up to the
  // hundred one request reads.
  const listed = () => {
    const { jump: _jump, ...narrowing } = transient(props.kind);
    return api
      .request("GET /api/media", {
        query: { ...filterOf(props.kind, c(), narrowing), kind: props.kind, limit: String(HANDED) },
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
      ...(inCollection && (props.kind === "image" || (output("video") !== "audio" && clips()))
        ? capped([
            ...toProject(listToAdd(collectionName() ?? "", listed)),
            ...chatAboutThese(listed),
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
    hasView("review", props.kind, output(props.kind), () => true) &&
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
            onSelect: () => {
              // Read as it is asked, as another device may delete it before it is answered.
              const { id, name: was } = collection()!;
              askText({
                title: "Rename Collection",
                label: "Name",
                action: "Rename",
                initial: was,
                refuse: taken(ready(collections), was),
                run: (name) => void renameCollection.mutate({ id, name }),
              });
            },
          },
        ]
      : []),
    ...(saved()
      ? [
          {
            divider: !collection(),
            label: "Rename View…",
            icon: <Icon of={Pencil} />,
            onSelect: () => {
              const { filters, id, name: was } = saved()!;
              askText({
                title: "Rename View",
                label: "Name",
                action: "Rename",
                initial: was,
                refuse: taken(mine(), was),
                run: (name) => void saveView.mutate({ id, name, filters: filters as never }),
              });
            },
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
          <Show
            when={
              total() !== undefined && (desktop() || c().view === "review" || label() === "Found")
            }
          >
            <span class="shrink-0 font-normal text-muted tabular-nums max-[359px]:hidden">
              {c().view === "review" ? `${total()} Left` : total()}
            </span>
          </Show>
        </Button>
      )}
    />
  );
}
