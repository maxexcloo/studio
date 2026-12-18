import { BookmarkPlus, Download, Search } from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import {
  useCivitaiBookmark,
  useCivitaiBookmarks,
  useCivitaiEnums,
  useCivitaiImport,
  useCivitaiMedia,
  useCivitaiModels,
  useCivitaiPages,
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
  type Filters,
} from "./civitai-options";
import { NoSaved, SavedPages, SaveSearch } from "./civitai-saved";
import { MediaTile, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";
import { Frame, SelectButton, Selection } from "./frame";
import { civitaiKind, setCivitaiKind } from "./open";
import { More, Pending } from "./pending";

type Tab = "models" | "images" | "videos" | "saved";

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
    () => !isMedia(),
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
  const modelList = () => models.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const mediaList = () => images.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const source = () => (isMedia() ? images : models);
  const marked = () => new Set((bookmarks.data ?? []).map((b) => b.id));
  const shown = () =>
    tab() === "saved" ? modelList().filter((m) => marked().has(m.id)) : modelList();
  const switchTab = (next: Tab) => {
    setTab(next);
    setSelected(undefined);
  };
  // The listing on screen as a saved page's path, which the plugin takes per kind.
  const path = createMemo(() => {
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
    return `/${tab() === "saved" ? "models" : tab()}?${p}`;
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
            options={[
              { value: "models", label: "Models" },
              { value: "images", label: "Images" },
              { value: "videos", label: "Videos" },
              { value: "saved", label: "Saved" },
            ]}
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
          <Show when={tab() !== "saved"}>
            <SaveSearch path={path} />
          </Show>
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
        when={!source().isPending && !source().isError}
        fallback={<Pending what="Civitai" query={source()} />}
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
              <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                <For each={shown()}>
                  {(m) => (
                    <ModelTile
                      model={m}
                      selecting={!!selected()}
                      selected={selected()?.has(m.id)}
                      onClick={pick(m.id, () => setModel(m.id))}
                    />
                  )}
                </For>
              </div>
            </Show>
          }
        >
          <Show
            when={mediaList().length}
            fallback={<Empty>No {kind()}s match these filters.</Empty>}
          >
            <div class="columns-2 gap-2 sm:columns-3 lg:columns-4 xl:columns-5">
              <For each={mediaList()}>
                {(m, i) => (
                  <MediaTile
                    item={m}
                    selecting={!!selected()}
                    selected={selected()?.has(m.id)}
                    onClick={pick(m.id, () => setMedia(i()))}
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={tab() !== "saved"}>
          <More query={source()} />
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
