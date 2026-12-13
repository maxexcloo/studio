import { Bookmark, Search, SquareCheck } from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { toast } from "solid-sonner";

import {
  useCivitaiBookmark,
  useCivitaiBookmarks,
  useCivitaiEnums,
  useCivitaiImport,
  useCivitaiMedia,
  useCivitaiModels,
  useCivitaiPages,
} from "../../queries/browse";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { CivitaiModel } from "./civitai-detail";
import { NoSaved, SavedPages, SaveSearch } from "./civitai-saved";
import { MediaTile, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";
import { civitaiKind, setCivitaiKind } from "./open";
import { Pending } from "./pending";

type Tab = "models" | "images" | "videos" | "saved";

const MODEL_SORTS = ["Highest Rated", "Most Downloaded", "Newest"];
const MEDIA_SORTS = ["Most Reactions", "Most Comments", "Newest"];
const PERIODS: Record<string, string> = {
  "All Time": "AllTime",
  "This Year": "Year",
  "This Month": "Month",
  "This Week": "Week",
  Today: "Day",
};
const KINDS: Record<string, string | undefined> = {
  "All Types": undefined,
  Checkpoints: "model",
  LoRAs: "lora",
  LoCons: "locon",
  VAEs: "vae",
};
const ALL = "All Bases";
const named = (map: Record<string, string | undefined>, value: string) =>
  Object.keys(map).find((k) => map[k] === value);

export default function Civitai() {
  const [tab, setTab] = createSignal<Tab>("models");
  const [text, setText] = createSignal(""),
    [q, setQ] = createSignal("");
  const [sort, setSort] = createSignal(MODEL_SORTS[0]!),
    [type, setType] = createSignal(named(KINDS, civitaiKind() ?? "") ?? "All Types"),
    [base, setBase] = createSignal(ALL),
    [period, setPeriod] = createSignal("All Time");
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
  const filters = () => ({
    sort: sort(),
    period: PERIODS[period()]!,
    ...(q() ? { q: q() } : {}),
    ...(base() !== ALL ? { baseModel: base() } : {}),
  });
  const models = useCivitaiModels(() => ({
    ...filters(),
    ...(KINDS[type()] ? { kind: [KINDS[type()]!] } : {}),
  }));
  const kind = () => (tab() === "videos" ? "video" : "image");
  const images = useCivitaiMedia(() => ({ ...filters(), kind: kind() }));
  const modelList = () => models.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const mediaList = () => images.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const isMedia = () => tab() === "images" || tab() === "videos";
  const source = () => (isMedia() ? images : models);
  const marked = () => new Set((bookmarks.data ?? []).map((b) => b.id));
  const shown = () =>
    tab() === "saved" ? modelList().filter((m) => marked().has(m.id)) : modelList();
  const sorts = () => (isMedia() ? MEDIA_SORTS : MODEL_SORTS);
  const switchTab = (next: Tab) => {
    setTab(next);
    setSelected(undefined);
    const valid = next === "images" || next === "videos" ? MEDIA_SORTS : MODEL_SORTS;
    if (!valid.includes(sort())) setSort(valid[0]!);
  };
  // The listing on screen as a saved page's path, which the plugin takes per kind.
  const path = createMemo(() => {
    const f = new URLSearchParams();
    if (tab() === "models") {
      if (q()) f.set("query", q());
      if (KINDS[type()]) f.set("types", KINDS[type()]!);
    } else if (q()) f.set("prompt", q());
    if (base() !== ALL) f.set("baseModels", base());
    f.set("sort", sort());
    f.set("period", PERIODS[period()]!);
    return `/${tab() === "saved" ? "models" : tab()}?${f}`;
  });
  const openPage = (saved: string) => {
    const url = new URL(saved, "https://studio.invalid");
    const p = url.searchParams;
    setTab(url.pathname.slice(1) as Tab);
    setQ(p.get("query") ?? p.get("prompt") ?? "");
    setText(q());
    setType(named(KINDS, p.get("types") ?? "") ?? "All Types");
    setBase(p.get("baseModels") ?? ALL);
    setSort(p.get("sort") ?? sorts()[0]!);
    setPeriod(named(PERIODS, p.get("period") ?? "") ?? "All Time");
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
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex flex-wrap items-center gap-2 px-4 pb-3 md:px-6">
        <Segmented
          label="Show"
          value={tab()}
          onChange={switchTab}
          options={[
            { value: "models", label: "Models" },
            { value: "images", label: "Images" },
            { value: "videos", label: "Videos" },
            {
              value: "saved",
              label: (
                <>
                  <Icon of={Bookmark} />
                  Saved
                </>
              ),
            },
          ]}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQ(text());
          }}
          class="min-w-0 flex-1 basis-48"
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
        <Show when={tab() !== "saved"}>
          <Select label="Sort" class="w-44" value={sort()} options={sorts()} onChange={setSort} />
          <Select
            label="Period"
            class="w-36"
            value={period()}
            options={Object.keys(PERIODS)}
            onChange={setPeriod}
          />
          <Show when={tab() === "models"}>
            <Select
              label="Type"
              class="w-36"
              value={type()}
              options={Object.keys(KINDS)}
              onChange={setType}
            />
          </Show>
          <Select
            label="Base Model"
            class="w-40"
            value={base()}
            options={[ALL, ...(bases.data ?? [])]}
            onChange={setBase}
          />
          <SaveSearch path={path} />
        </Show>
        <Show
          when={selected()}
          fallback={
            <Button
              variant="tertiary"
              label="Select"
              onClick={() => setSelected(new Set<number>())}
            >
              <Icon of={SquareCheck} />
            </Button>
          }
        >
          <Button disabled={!selected()!.size || busy()} onClick={act}>
            {busy() ? <Spinner /> : `${isMedia() ? "Import" : "Save"} ${selected()!.size}`}
          </Button>
          <Button variant="tertiary" onClick={() => setSelected(undefined)}>
            Cancel
          </Button>
        </Show>
      </div>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-6 md:px-6">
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
                <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  <For each={shown()}>
                    {(m) => (
                      <ModelTile
                        model={m}
                        marked={selected()?.has(m.id)}
                        onClick={pick(m.id, () => setModel(m.id))}
                      />
                    )}
                  </For>
                </div>
              </Show>
            }
          >
            <div class="columns-2 gap-2 sm:columns-3 lg:columns-4">
              <For each={mediaList()}>
                {(m, i) => (
                  <MediaTile
                    item={m}
                    marked={selected()?.has(m.id)}
                    onClick={pick(m.id, () => setMedia(i()))}
                  />
                )}
              </For>
            </div>
          </Show>
          <Show when={tab() !== "saved" && source().hasNextPage}>
            <div class="flex justify-center pt-4">
              <Button
                variant="tertiary"
                disabled={source().isFetchingNextPage}
                onClick={() => source().fetchNextPage()}
              >
                Show More
              </Button>
            </div>
          </Show>
        </Show>
      </div>
      <CivitaiModel
        id={model()}
        saved={model() !== undefined && marked().has(model()!)}
        onClose={() => setModel(undefined)}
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
    </div>
  );
}
