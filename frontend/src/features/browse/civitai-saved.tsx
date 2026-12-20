import { Search, SlidersHorizontal } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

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
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { byLabel } from "../gallery/menu-parts";
import { Choice, rows, ViewOptions } from "./civitai-bar";
import type { Saved } from "./civitai-lists";
import { openPath, setView, view } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { SortButton } from "./frame";
import { Pending } from "./pending";

/** One line of text in a dialog, such as a list's name. */
function NameDialog(props: {
  title: string;
  initial?: string;
  busy: boolean;
  onSave: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = createSignal(() => props.initial ?? "");
  const submit = () =>
    void props.onSave(name().trim()).then(
      () => props.onClose(),
      () => {},
    );
  return (
    <Modal
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={props.title}
      size="sm"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={props.busy || !name().trim()} onClick={submit}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name().trim()) submit();
        }}
      >
        <TextField label="Name" hideLabel value={name()} onChange={setName} autofocus />
      </form>
    </Modal>
  );
}

const [saving, setSaving] = createSignal(false);
/** Opens Save Search for the listing on screen. */
export const openSaveSearch = () => setSaving(true);

/** Saves the listing on screen under a name, to open again from Saved. */
export function SaveSearch(props: { path: () => string | undefined }) {
  const save = useSaveCivitaiPage();
  const keep = async (name: string) => {
    const id = name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
    await save.mutate({ id: id || String(Date.now()), name, path: props.path()! });
  };
  return (
    <Show when={saving()}>
      <NameDialog
        title="Save Search"
        initial={view.q}
        busy={save.isPending}
        onSave={keep}
        onClose={() => setSaving(false)}
      />
    </Show>
  );
}

/** The account's saved searches, each opening the listing it names. */
function SavedSearches() {
  const pages = useCivitaiPages();
  const remove = useDeleteCivitaiPage();
  return (
    <Show when={ready(pages)?.length}>
      <div
        class="flex flex-wrap items-center gap-2 px-(--media-text-inset) pb-3"
        role="group"
        aria-label="Saved Searches"
      >
        <Icon of={Search} class="size-4 text-muted" />
        <For each={ready(pages)} keyed={(p) => p.id}>
          {(p) => (
            <Chip
              onClick={() => openPath(p().path)}
              onRemove={() => remove.mutate(p().id)}
              removeLabel={`Remove ${p().name}`}
            >
              {p().name}
            </Chip>
          )}
        </For>
      </div>
    </Show>
  );
}

/** The lists to look in, each with its count, then making, renaming and deleting them. */
function ListMenu(props: { saved: Saved }) {
  const save = useSaveCivitaiList(),
    remove = useDeleteCivitaiList();
  const [naming, setNaming] = createSignal<{ id?: number; name: string }>();
  const [deleting, setDeleting] = createSignal(false);
  const all = () => [...(props.saved.all()?.models ?? []), ...(props.saved.all()?.media ?? [])];
  const current = () => props.saved.lists().find((l) => l.id === view.list);
  const count = (id?: number) =>
    id === undefined ? all().length : all().filter((b) => b.lists?.includes(id)).length;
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
    { divider: true, label: "New List…", onSelect: () => setNaming({ name: "" }) },
    ...(current()
      ? [
          { label: "Rename List…", onSelect: () => setNaming({ ...current()! }) },
          {
            divider: true,
            label: "Delete List",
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
      <Show when={naming()}>
        {(n) => (
          <NameDialog
            title={n().id === undefined ? "New List" : "Rename List"}
            initial={n().name}
            busy={save.isPending}
            onSave={(name) =>
              save.mutate({ id: n().id, name }).then((l) => setView({ list: l.id }))
            }
            onClose={() => setNaming()}
          />
        )}
      </Show>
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
  e.kind === "model"
    ? (e.model.stats?.thumbsUpCount ?? 0)
    : (e.item.stats?.likeCount ?? 0) + (e.item.stats?.heartCount ?? 0);
const SORTS = [
  { value: "popular", label: "Most Liked" },
  { value: "name", label: "Name A–Z" },
  { value: "newest", label: "Newest Saved" },
  { value: "oldest", label: "Oldest Saved" },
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
      .sort((a, b) =>
        view.savedSort === "name"
          ? name(a).localeCompare(name(b))
          : view.savedSort === "popular"
            ? likes(b) - likes(a)
            : view.savedSort === "oldest"
              ? a.savedAt - b.savedAt
              : b.savedAt - a.savedAt,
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
      if (modelIds().length) void models.refetch();
      if (mediaIds().length) void media.refetch();
    },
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
const sort = () => ({
  label: "Sort",
  value: view.savedSort,
  options: SORTS,
  onChange: (v: string) => setView({ savedSort: v as typeof view.savedSort }),
});

/** Saved's line beside the tabs: the list shown and, on desktop, its kind and sort. */
export const SavedStrip = (props: { saved: Saved }) => (
  <>
    <ListMenu saved={props.saved} />
    <Show when={desktop()}>
      <Choice {...kind()} />
      <Choice {...sort()} />
    </Show>
  </>
);

/** Saved's controls: a phone's kind and sort, then View. */
export const SavedTools = () => (
  <>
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
      <SortButton items={rows(sort())} />
    </Show>
    <ViewOptions />
  </>
);

/** Saved searches over the saved tiles, which `children` draws. */
export function SavedTab(props: {
  entries: SavedEntries;
  children: () => import("@solidjs/web").JSX.Element;
}) {
  return (
    <>
      <SavedSearches />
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
                  ? "Models, images and videos you bookmark show here."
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
