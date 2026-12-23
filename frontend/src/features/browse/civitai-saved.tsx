import { Bookmark, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import {
  useCivitaiPages,
  useCivitaiSavedMedia,
  useCivitaiSavedModels,
  useDeleteCivitaiList,
  useDeleteCivitaiPage,
  useSaveCivitaiList,
  useSaveCivitaiPage,
} from "../../queries/browse";
import { ready } from "../../queries/client";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Choice, rows } from "./civitai-bar";
import type { Saved } from "./civitai-lists";
import { openPath, reactions, setView, view } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { Pending } from "./pending";

/**
 * Saved searches behind one button on every tab: the listing on screen saved under a name of its
 * own, or renamed and deleted once it is, then each one to open, A–Z.
 */
export function SavedSearches(props: {
  listing: () => { name: string; path: string } | undefined;
}) {
  const pages = useCivitaiPages();
  const save = useSaveCivitaiPage(),
    remove = useDeleteCivitaiPage();
  const all = () => ready(pages) ?? [];
  const current = () => all().find((p) => p.path === props.listing()?.path);
  type Page = { id: string; name: string; path: string };
  const name = (page: Page, saved: boolean) =>
    askText({
      title: saved ? "Rename Search" : "Save Search",
      label: "Name",
      action: saved ? "Rename" : "Save",
      initial: page.name,
      refuse: taken(all(), saved ? page.name : undefined),
      run: (name) => void save.mutate({ ...page, name }).catch(() => {}),
    });
  // As the gallery's Saved Views: each one to open, then renaming and saving, then Delete on its own.
  const items = (): MenuItem[] => [
    ...byLabel(all()).map((p) => ({
      label: p.name,
      checked: p.id === current()?.id,
      onSelect: () => openPath(p.path),
    })),
    ...(current()
      ? [
          {
            divider: true,
            label: "Rename Search…",
            icon: <Icon of={Pencil} />,
            onSelect: () => name(current()!, true),
          },
          {
            divider: true,
            label: "Delete Search",
            icon: <Icon of={Trash2} />,
            danger: true,
            onSelect: () => {
              const { id, name } = current()!;
              confirmAction({
                title: "Delete Search",
                action: "Delete",
                body: `${name} is deleted; the listing stays as it is.`,
                danger: true,
                run: () => void remove.mutate(id).catch(() => {}),
              });
            },
          },
        ]
      : props.listing()
        ? [
            {
              divider: all().length > 0,
              label: "Save Search…",
              icon: <Icon of={Plus} />,
              onSelect: () => name({ id: crypto.randomUUID(), ...props.listing()! }, false),
            },
          ]
        : []),
  ];
  return (
    <Show
      when={all().length}
      fallback={
        // With nothing saved, the lone action is its own button.
        <Show when={props.listing()}>
          <Button
            variant="ghost"
            label="Save Search…"
            onClick={() => name({ id: crypto.randomUUID(), ...props.listing()! }, false)}
          >
            <Icon of={Bookmark} />
          </Button>
        </Show>
      }
    >
      <Menu
        label="Saved Searches"
        placement={desktop() ? undefined : "top-end"}
        items={items}
        trigger={(p) => (
          <Button {...p} variant="ghost" label="Saved Searches">
            <Icon of={Bookmark} class={{ "fill-current": !!current() }} />
          </Button>
        )}
      />
    </Show>
  );
}

/** The lists to look in, each with its count, then making, renaming and deleting them. */
function ListMenu(props: { saved: Saved }) {
  const save = useSaveCivitaiList(),
    remove = useDeleteCivitaiList();
  const [deleting, setDeleting] = createSignal(false);
  const all = () => [...(props.saved.all()?.models ?? []), ...(props.saved.all()?.media ?? [])];
  const current = () => props.saved.lists().find((l) => l.id === view.list);
  const count = (id?: number) =>
    id === undefined ? all().length : all().filter((b) => b.lists?.includes(id)).length;
  const name = (list?: { id: number; name: string }) =>
    askText({
      title: list ? "Rename List" : "New List",
      label: "Name",
      action: list ? "Rename" : "Create",
      initial: list?.name,
      refuse: taken(props.saved.lists(), list?.name),
      run: (name) =>
        void save
          .mutate({ id: list?.id, name })
          .then((l) => setView({ list: l.id }))
          .catch(() => {}),
    });
  const items = (): MenuItem[] => [
    {
      label: "All Saved",
      hint: String(count()),
      checked: !current(),
      onSelect: () => setView({ list: undefined }),
    },
    ...byLabel(props.saved.lists()).map((l, i) => ({
      section: i ? undefined : "Lists",
      label: l.name,
      hint: String(count(l.id)),
      checked: l.id === view.list,
      onSelect: () => setView({ list: l.id }),
    })),
    { divider: true, label: "New List…", icon: <Icon of={Plus} />, onSelect: () => name() },
    ...(current()
      ? [
          {
            label: "Rename List…",
            icon: <Icon of={Pencil} />,
            onSelect: () => name(current()),
          },
          {
            divider: true,
            label: "Delete List",
            icon: <Icon of={Trash2} />,
            danger: true,
            onSelect: () => setDeleting(true),
          },
        ]
      : []),
  ];
  return (
    <>
      <Menu
        label="List"
        placement="bottom-start"
        items={items()}
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            menu
            aria-label="List"
            class="min-w-11 shrink gap-1.5 px-2! md:shrink-0"
          >
            <span class="min-w-0 truncate md:max-w-56">{current()?.name ?? "All Saved"}</span>
            <span class="font-normal text-muted tabular-nums max-md:hidden">
              {count(current()?.id)}
            </span>
          </Button>
        )}
      />
      <Confirm
        open={deleting()}
        onOpenChange={setDeleting}
        title="Delete List"
        action="Delete"
        danger
        onConfirm={() => {
          const id = current()!.id;
          setView({ list: undefined });
          void remove.mutate(id).catch(() => {});
        }}
      >
        <p>{current()?.name} is deleted; what is in it stays saved.</p>
      </Confirm>
    </>
  );
}

/** A saved thing with what Civitai says of it now. */
export type SavedEntry = { savedAt: number; note: string } & (
  | { kind: "model"; model: CivitaiModel }
  | { kind: "media"; item: CivitaiItem }
);
const name = (e: SavedEntry) => (e.kind === "model" ? e.model.name : mediaName(e.item));
const likes = (e: SavedEntry) =>
  e.kind === "model" ? (e.model.stats?.thumbsUpCount ?? 0) : reactions(e.item.stats);
type SavedSorting = typeof view.savedSort;
const SORTS: SortChoice<SavedSorting>[][] = [
  [
    { value: "newest", label: "Newest Saved" },
    { value: "oldest", label: "Oldest Saved" },
  ],
  [{ value: "popular", label: "Most Liked" }],
  [
    { value: "name", label: "Name A–Z" },
    { value: "nameReverse", label: "Name Z–A" },
  ],
];
const KINDS = [
  { value: "", label: "Everything" },
  { value: "models", label: "Models" },
  { value: "images", label: "Images" },
  { value: "videos", label: "Videos" },
];

/**
 * Everything the account saved, read from Civitai by ID whatever listing it came from: narrowed to a
 * list, a kind or a search of names, creators, prompts, tags and notes.
 */
export function useSavedEntries(saved: Saved, on: () => boolean) {
  const inList = (b: { lists: number[] | null }) =>
    !view.list || !saved.lists().some((l) => l.id === view.list) || !!b.lists?.includes(view.list);
  // By ID, so saving another changes the request's order no more than it must.
  const ids = (list: { id: number }[] | undefined) =>
    (list ?? []).map((b) => b.id).sort((a, b) => a - b);
  const modelIds = createMemo(() => ids(saved.all()?.models)),
    mediaIds = createMemo(() => ids(saved.all()?.media));
  const [refreshing, setRefreshing] = createSignal(false);
  const models = useCivitaiSavedModels(modelIds, on),
    media = useCivitaiSavedMedia(mediaIds, on);
  // The last answer stays up while one saved or removed since is read.
  const lastModels = createMemo((last?: CivitaiModel[]) => ready(models) ?? last),
    lastMedia = createMemo((last?: CivitaiItem[]) => ready(media) ?? last);
  const entries = createMemo(() => {
    const byModel = new Map((lastModels() ?? []).map((m) => [m.id, m])),
      byMedia = new Map((lastMedia() ?? []).map((m) => [m.id, m]));
    const all: SavedEntry[] = [
      ...(saved.all()?.models ?? []).filter(inList).flatMap((b) => {
        const model = byModel.get(b.id);
        return model
          ? [{ kind: "model" as const, model, savedAt: b.savedAt, note: b.note ?? "" }]
          : [];
      }),
      ...(saved.all()?.media ?? []).filter(inList).flatMap((b) => {
        const item = byMedia.get(b.id);
        return item
          ? [{ kind: "media" as const, item, savedAt: b.savedAt, note: b.note ?? "" }]
          : [];
      }),
    ];
    const term = view.savedQ.trim().toLowerCase();
    return all
      .filter(
        (e) =>
          (!view.savedKind ||
            view.savedKind === (e.kind === "model" ? "models" : `${e.item.kind}s`)) &&
          (!term ||
            [
              name(e),
              e.note,
              ...(e.kind === "model"
                ? [e.model.creator?.username, e.model.modelVersions?.[0]?.baseModel]
                : [
                    e.item.generation?.prompt,
                    e.item.baseModel,
                    ...(e.item.tags ?? []).map((t) => t.name),
                  ]),
            ]
              .join(" ")
              .toLowerCase()
              .includes(term)),
      )
      .sort(
        (a, b) =>
          (view.savedSort === "popular"
            ? likes(b) - likes(a)
            : view.savedSort === "oldest"
              ? a.savedAt - b.savedAt
              : view.savedSort === "newest"
                ? b.savedAt - a.savedAt
                : view.savedSort === "nameReverse"
                  ? name(b).localeCompare(name(a))
                  : 0) || name(a).localeCompare(name(b)),
      );
  });
  return {
    entries,
    pending: () =>
      saved.query.isPending ||
      (modelIds().length > 0 && !lastModels()) ||
      (mediaIds().length > 0 && !lastMedia()),
    failed: () =>
      [
        saved.query,
        ...(modelIds().length ? [models] : []),
        ...(mediaIds().length ? [media] : []),
      ].find((q) => q.isError),
    refresh: () => {
      setRefreshing(true);
      void Promise.allSettled([
        modelIds().length && models.refetch(),
        mediaIds().length && media.refetch(),
      ]).then(() => setRefreshing(false));
    },
    refreshing,
    /** Saved things Civitai no longer lists, or lists above the account's rating. */
    missing: () =>
      (models.isSuccess ? modelIds().length - models.data.length : 0) +
      (media.isSuccess ? mediaIds().length - media.data.length : 0),
    empty: () => !modelIds().length && !mediaIds().length,
  };
}
export type SavedEntries = ReturnType<typeof useSavedEntries>;

const kind = () => ({
  label: "Kind",
  value: view.savedKind,
  options: KINDS,
  onChange: (v: string) => setView({ savedKind: v as typeof view.savedKind }),
});
/** Saved's line beside the tabs: the list shown and, on desktop, its kind. */
export const SavedStrip = (props: { saved: Saved }) => (
  <>
    <ListMenu saved={props.saved} />
    <Show when={desktop()}>
      <Choice {...kind()} />
    </Show>
  </>
);

/** The sort of what is saved, as a listing's is. */
export const SavedSort = () => (
  <SortMenu
    groups={SORTS}
    value={view.savedSort}
    onChange={(savedSort) => setView({ savedSort })}
    fallback="newest"
  />
);

/** A phone's choice of kind of what is saved; desktop's is in the strip. */
export const SavedKind = () => (
  <Show when={!desktop()}>
    <Menu
      label="Kind"
      placement="top-start"
      items={rows(kind())}
      trigger={(p) => (
        <Button {...p} variant={view.savedKind ? "secondary" : "ghost"} label="Kind">
          <Icon of={SlidersHorizontal} />
        </Button>
      )}
    />
  </Show>
);

/** The saved tiles, which `children` draws. */
export function SavedTab(props: {
  entries: SavedEntries;
  children: () => import("@solidjs/web").JSX.Element;
}) {
  return (
    <>
      <Show
        when={!props.entries.failed()}
        fallback={<Pending what="Saved" query={props.entries.failed()!} />}
      >
        <Show when={!props.entries.pending()} fallback={<LoadingState label="Loading Saved" />}>
          <Show
            when={props.entries.entries().length}
            fallback={
              <Empty title={props.entries.empty() ? "Nothing Saved" : undefined}>
                {props.entries.empty()
                  ? "Saved models, images and videos show here."
                  : "Nothing saved matches."}
              </Empty>
            }
          >
            {props.children()}
          </Show>
          <Show when={props.entries.missing() > 0}>
            <p class="py-4 text-center text-xs text-muted">
              {props.entries.missing()} saved{" "}
              {props.entries.missing() === 1 ? "item is" : "items are"} no longer available on
              Civitai.
            </p>
          </Show>
        </Show>
      </Show>
    </>
  );
}
