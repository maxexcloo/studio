import { BookmarkPlus, Download, Search } from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import {
  useCivitaiBookmark,
  useCivitaiBookmarks,
  useCivitaiEnums,
  useCivitaiImport,
  useCivitaiMedia,
  useCivitaiModels,
  useCivitaiPages,
  useCivitaiSavedModels,
} from "../../queries/browse";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { SortMenu } from "../../ui/sort-menu";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { CivitaiModel } from "./civitai-detail";
import { CivitaiFilters } from "./civitai-filters";
import {
  ALL,
  KINDS,
  MEDIA_SORTS,
  MODEL_SORTS,
  named,
  noFilters,
  PERIODS,
  readPage,
  TABS,
  type Filters,
  type Tab,
} from "./civitai-options";
import { NoSaved, SavedPages, SaveSearch } from "./civitai-saved";
import { MediaTile, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";
import { Frame, SelectButton, Selection } from "./frame";
import { civitaiKind, setCivitaiKind } from "./open";
import { More, Pending } from "./pending";

export default function Civitai() {
  const [tab, setTab] = createSignal<Tab>("models");
  const [text, setText] = createSignal(""),
    [q, setQ] = createSignal("");
  const [modelSort, setModelSort] = createSignal(MODEL_SORTS[0]!),
    [mediaSort, setMediaSort] = createSignal(MEDIA_SORTS[0]!),
    [f, setF] = createSignal(noFilters(named(KINDS, civitaiKind() ?? "")));
  const [model, setModel] = createSignal<number>(),
    [media, setMedia] = createSignal<number>();
  const [selected, setSelected] = createSignal<Set<number>>();
  const [busy, setBusy] = createSignal(false);
  onSettled(() => setCivitaiKind(undefined));
  const bases = useCivitaiEnums(),
    pages = useCivitaiPages(),
    bookmarks = useCivitaiBookmarks(),
    bookmark = useCivitaiBookmark(),
    importer = useCivitaiImport();
  const isMedia = () => tab() === "images" || tab() === "videos";
  const setFilters = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch }));
  const filters = () => ({
    period: PERIODS[f().period]!,
    ...(q() ? { q: q() } : {}),
    ...(f().base !== ALL ? { baseModel: f().base } : {}),
    ...(f().rating ? { rating: f().rating } : {}),
    ...(f().creator ? { username: f().creator } : {}),
  });
  const models = useCivitaiModels(
    () => ({
      ...filters(),
      sort: modelSort(),
      ...(KINDS[f().type] ? { kind: [KINDS[f().type]!] } : {}),
      ...(f().tag ? { tag: f().tag } : {}),
    }),
    () => tab() === "models",
  );
  const kind = () => (tab() === "videos" ? "video" : "image");
  const images = useCivitaiMedia(
    () => ({
      ...filters(),
      sort: mediaSort(),
      kind: kind(),
      ...(f().version ? { versionId: String(f().version!.id) } : {}),
    }),
    isMedia,
  );
  const marked = createMemo(() => new Set((bookmarks.data ?? []).map((b) => b.id)));
  const savedIds = createMemo(() =>
    (bookmarks.data ?? []).filter((b) => b.kind === "model").map((b) => b.id),
  );
  const saved = useCivitaiSavedModels(savedIds, () => tab() === "saved");
  const unique = <T extends { id: number }>(items: T[]) => [
    ...new Map(items.map((item) => [item.id, item])).values(),
  ];
  const modelList = createMemo(() =>
    models.isSuccess ? unique(models.data?.pages.flatMap((p) => p.items ?? []) ?? []) : [],
  );
  const mediaList = createMemo(() =>
    images.isSuccess ? unique(images.data?.pages.flatMap((p) => p.items ?? []) ?? []) : [],
  );
  const savedList = createMemo(() =>
    savedIds().length && saved.isSuccess
      ? unique((saved.data ?? []).filter((m) => marked().has(m.id)))
      : [],
  );
  const source = () => (isMedia() ? images : models);
  const shown = () => (tab() === "saved" ? savedList() : modelList());
  // Cap consecutive empty auto-fetches so rare prompt searches don't burn through Civitai's rate limit.
  const emptyTail = createMemo(() => {
    const list = images.isSuccess ? (images.data?.pages ?? []) : [];
    let n = 0;
    for (let i = list.length - 1; i >= 0 && !list[i]?.items?.length; i--) n++;
    return n;
  });
  const paused = () => isMedia() && emptyTail() >= 2;
  const waiting = () =>
    tab() === "saved"
      ? bookmarks.isPending || (savedIds().length > 0 && saved.isPending)
      : source().isPending;
  const errored = () =>
    tab() === "saved"
      ? bookmarks.isError || (savedIds().length > 0 && saved.isError)
      : source().isError;
  const pendingQuery = () =>
    tab() === "saved" ? (bookmarks.isError ? bookmarks : saved) : source();
  const switchTab = (next: Tab) => {
    setTab(next);
    setSelected(undefined);
  };
  // The listing on screen as a saved page's path, which the plugin takes per kind; Saved has none.
  const path = createMemo(() => {
    if (tab() === "saved") return undefined;
    const p = new URLSearchParams();
    if (tab() === "models") {
      if (q()) p.set("query", q());
      if (KINDS[f().type]) p.set("types", KINDS[f().type]!);
      if (f().tag) p.set("tag", f().tag);
    } else {
      if (q()) p.set("prompt", q());
      if (f().version) p.set("modelVersionId", String(f().version!.id));
    }
    if (f().base !== ALL) p.set("baseModels", f().base);
    if (f().creator) p.set("username", f().creator);
    if (f().rating) p.set("browsingLevel", f().rating);
    p.set("sort", isMedia() ? mediaSort() : modelSort());
    p.set("period", PERIODS[f().period]!);
    return `/${tab()}?${p}`;
  });
  const openPage = (saved: string) => {
    const page = readPage(saved);
    setTab(page.tab as Tab);
    setQ(page.q);
    setText(page.q);
    setF(page.filters);
    if (page.tab === "models") setModelSort(page.sort ?? MODEL_SORTS[0]!);
    else setMediaSort(page.sort ?? MEDIA_SORTS[0]!);
  };
  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set<number>(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const act = async () => {
    const ids = [...selected()!];
    setBusy(true);
    try {
      for (const id of ids)
        if (isMedia()) await importer.mutate(id);
        else await bookmark.mutate({ id, on: true });
      toast.success(isMedia() ? `Imported ${ids.length} to Images` : `Saved ${ids.length}`);
      setSelected(undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't finish");
    } finally {
      setBusy(false);
    }
  };
  const pick = (id: number, open: () => void) => () => (selected() ? toggle(id) : open());
  return (
    <Frame
      search={
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQ(text());
          }}
          class="min-w-0 flex-1 md:w-64 md:min-w-40 md:flex-initial"
        >
          <TextField
            label="Search Civitai"
            hideLabel
            placeholder="Search Civitai"
            value={text()}
            onChange={setText}
            icon={<Icon of={Search} />}
            inputmode="search"
          />
        </form>
      }
      filters={
        <>
          <Segmented
            label="Show"
            value={tab()}
            onChange={switchTab}
            options={TABS}
            class="shrink-0"
          />
          <Show when={tab() !== "saved"}>
            <SortMenu
              groups={[
                (isMedia() ? MEDIA_SORTS : MODEL_SORTS).map((s) => ({ value: s, label: s })),
              ]}
              value={isMedia() ? mediaSort() : modelSort()}
              onChange={isMedia() ? setMediaSort : setModelSort}
            />
            <CivitaiFilters
              models={tab() === "models"}
              bases={bases.data ?? []}
              value={f()}
              onChange={setFilters}
            />
          </Show>
        </>
      }
      actions={
        <>
          <SelectButton
            on={!!selected()}
            onClick={() => setSelected(selected() ? undefined : new Set<number>())}
          />
          <SaveSearch path={path} />
        </>
      }
      foot={
        <Show when={selected()}>
          {(s) => (
            <Selection
              count={s().size}
              onAll={() =>
                setSelected(new Set((isMedia() ? mediaList() : shown()).map((m) => m.id)))
              }
              onNone={() => setSelected(new Set<number>())}
              onExit={() => setSelected(undefined)}
              action={isMedia() ? "Import" : "Save"}
              icon={isMedia() ? Download : BookmarkPlus}
              busy={busy()}
              onAct={act}
            />
          )}
        </Show>
      }
    >
      <Show when={tab() === "saved"}>
        <SavedPages pages={pages.data ?? []} onOpen={openPage} />
      </Show>
      <Show
        when={!waiting() && !errored()}
        fallback={<Pending what="Civitai" query={pendingQuery()} />}
      >
        <Show
          when={isMedia()}
          fallback={
            <Show
              when={shown().length}
              fallback={
                tab() === "saved" ? <NoSaved /> : <Empty>No models match these filters.</Empty>
              }
            >
              <div
                class={[
                  "grid gap-2",
                  desktop() ? "grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]" : "grid-cols-2",
                ]}
              >
                <For each={shown()} keyed={(m) => m.id}>
                  {(m) => (
                    <ModelTile
                      model={m()}
                      selecting={!!selected()}
                      selected={selected()?.has(m().id)}
                      onClick={pick(m().id, () => setModel(m().id))}
                    />
                  )}
                </For>
              </div>
            </Show>
          }
        >
          <Show
            // A search filters each page as it loads, so a later page may still match.
            when={mediaList().length || (images.hasNextPage && !paused())}
            fallback={
              <Empty>
                {paused()
                  ? `No ${kind()}s found in these pages.`
                  : `No ${kind()}s match these filters.`}
              </Empty>
            }
          >
            <div class={["gap-2", desktop() ? "columns-[12rem]" : "columns-2"]}>
              <For each={mediaList()} keyed={(m) => m.id}>
                {(m, i) => (
                  <MediaTile
                    item={m()}
                    selecting={!!selected()}
                    selected={selected()?.has(m().id)}
                    onClick={pick(m().id, () => setMedia(i()))}
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={tab() !== "saved"}>
          <More query={source()} paused={paused()} />
        </Show>
      </Show>
      <CivitaiModel
        id={model()}
        name={shown().find((m) => m.id === model())?.name}
        saved={model() !== undefined && marked().has(model()!)}
        onClose={() => setModel(undefined)}
        onImages={(version) => {
          setFilters({ version });
          setModel(undefined);
          switchTab("images");
        }}
      />
      <Show when={media() !== undefined}>
        <CivitaiViewer
          items={mediaList()}
          start={media()!}
          onMore={() =>
            images.hasNextPage && !images.isFetchingNextPage && void images.fetchNextPage()
          }
          onClose={() => setMedia(undefined)}
        />
      </Show>
    </Frame>
  );
}
