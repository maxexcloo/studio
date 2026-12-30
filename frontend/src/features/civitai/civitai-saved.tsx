import { createMemo, createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { collate } from "../../lib/lists/sort";
import { ready } from "../../queries/client/client";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Pending } from "../browse/frame";
import { BrowseSort } from "../browse/sort";
import type { Saved } from "./civitai-lists";
import { reactions, setView, TABS, view } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { useCivitaiSavedMedia, useCivitaiSavedModels } from "./queries";

/** A saved thing with what Civitai says of it now. */
export type SavedEntry = { savedAt: number; note: string } & (
  | { kind: "model"; model: CivitaiModel }
  | { kind: "media"; item: CivitaiItem }
);
const name = (e: SavedEntry) => (e.kind === "model" ? e.model.name : mediaName(e.item));
const likes = (e: SavedEntry) =>
  e.kind === "model" ? (e.model.stats?.thumbsUpCount ?? 0) : reactions(e.item.stats);
type SavedSorting = typeof view.savedSort;
const SORTS: { value: SavedSorting; label: string }[][] = [
  [
    { value: "newest", label: "Newest Liked" },
    { value: "oldest", label: "Oldest Liked" },
  ],
  [
    { value: "popular", label: "Most Liked" },
    { value: "popularReverse", label: "Least Liked" },
  ],
  [
    { value: "name", label: "Name A–Z" },
    { value: "nameReverse", label: "Name Z–A" },
  ],
];
/**
 * What the account saved of the tab's kind, read from Civitai by ID whatever listing it came from:
 * narrowed to a collection or a search of names, creators, prompts, tags and notes.
 */
export function useSavedEntries(saved: Saved, on: () => boolean) {
  const collection = () => saved.lists().find((l) => l.id === view.list);
  const inList = (b: { lists: number[] | null }) =>
    !collection() || !!b.lists?.includes(collection()!.id);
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
    const term = view.q.trim().toLowerCase();
    return all
      .filter(
        (e) =>
          view.tab === (e.kind === "model" ? "models" : `${e.item.kind}s`) &&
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
            : view.savedSort === "popularReverse"
              ? likes(a) - likes(b)
              : view.savedSort === "oldest"
                ? a.savedAt - b.savedAt
                : view.savedSort === "newest"
                  ? b.savedAt - a.savedAt
                  : view.savedSort === "nameReverse"
                    ? collate(name(b), name(a))
                    : 0) || collate(name(a), name(b)),
      );
  });
  const onModels = () => view.tab === "models";
  return {
    entries,
    pending: () =>
      saved.query.isPending ||
      (onModels() ? modelIds().length > 0 && !lastModels() : mediaIds().length > 0 && !lastMedia()),
    failed: () =>
      [
        saved.query,
        ...(onModels() ? (modelIds().length ? [models] : []) : mediaIds().length ? [media] : []),
      ].find((q) => q.isError),
    refresh: () => {
      setRefreshing(true);
      void Promise.allSettled([
        onModels() && modelIds().length && models.refetch(),
        !onModels() && mediaIds().length && media.refetch(),
      ]).then(() => setRefreshing(false));
    },
    refreshing,
    /** Saved things of the active kind Civitai no longer lists, or lists above the account's rating. */
    missing: () =>
      onModels()
        ? models.isSuccess
          ? modelIds().length - models.data.length
          : 0
        : media.isSuccess
          ? mediaIds().length - media.data.length
          : 0,
    /** Why nothing shows: nothing is saved here at all, no match for the search, or none of the tab's kind. */
    empty: () => {
      if (![...(saved.all()?.models ?? []), ...(saved.all()?.media ?? [])].some(inList))
        return collection() ? "Empty Collection" : "No Liked Items";
      if (view.q.trim()) return "No Matches";
      return `No ${TABS.find((t) => t.value === view.tab)!.label}`;
    },
  };
}
export type SavedEntries = ReturnType<typeof useSavedEntries>;

/** The sort of what is saved, as a listing's is. */
export const SavedSort = () => (
  <BrowseSort
    groups={SORTS}
    value={view.savedSort}
    onChange={(savedSort) => setView({ savedSort })}
  />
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
        fallback={<Pending what="Liked" query={props.entries.failed()!} />}
      >
        <Show when={!props.entries.pending()} fallback={<LoadingState label="Loading Liked" />}>
          <Show
            when={props.entries.entries().length}
            fallback={<Empty>{props.entries.empty()}</Empty>}
          >
            {props.children()}
          </Show>
          <Show when={props.entries.missing() > 0}>
            <p class="py-4 text-center text-xs text-muted">
              {props.entries.missing()} liked{" "}
              {props.entries.missing() === 1 ? "item is" : "items are"} no longer available on
              Civitai.
            </p>
          </Show>
        </Show>
      </Show>
    </>
  );
}
