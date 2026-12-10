import { Bookmark, Download, Heart, Search, Star } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { CivitaiItem } from "studio-web/types";
const compact = new Intl.NumberFormat("en-AU", { notation: "compact" }).format;
import { useCivitaiBookmarks, useCivitaiMedia, useCivitaiModels } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { CivitaiMedia, CivitaiModel } from "./civitai-detail";
import { Pending } from "./pending";

const SORTS: Record<string, string> = {
  "Highest Rated": "Highest Rated",
  "Most Downloaded": "Most Downloaded",
  Newest: "Newest",
};
const TYPES: Record<string, string | undefined> = {
  "All Types": undefined,
  LoRAs: "LORA",
  Checkpoints: "Checkpoint",
};
const BASES = ["All Bases", "Flux.2", "Qwen", "SDXL 1.0", "Wan Video 2.2"];
const tile =
  "group overflow-hidden rounded-md bg-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-focus";

export default function Civitai() {
  const [tab, setTab] = createSignal<"models" | "images" | "bookmarks">("models");
  const [text, setText] = createSignal(""),
    [q, setQ] = createSignal("");
  const [sort, setSort] = createSignal("Highest Rated"),
    [type, setType] = createSignal("All Types"),
    [base, setBase] = createSignal("All Bases");
  const [model, setModel] = createSignal<number>(),
    [media, setMedia] = createSignal<CivitaiItem>();
  const query = createMemo(() => ({
    sort: SORTS[sort()],
    ...(q() ? { q: q() } : {}),
    ...(TYPES[type()] ? { kind: TYPES[type()]! } : {}),
    ...(base() !== "All Bases" ? { baseModel: base() } : {}),
  }));
  const models = useCivitaiModels(query),
    images = useCivitaiMedia(q),
    bookmarks = useCivitaiBookmarks();
  const modelList = () => models.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const imageList = () => images.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const source = () => (tab() === "images" ? images : models);
  const marked = () => new Set((bookmarks.data ?? []).map((b) => b.id));
  const shown = () =>
    tab() === "bookmarks" ? modelList().filter((m) => marked().has(m.id)) : modelList();
  const more = () => (tab() === "images" ? images : models);
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex flex-wrap items-end gap-2 px-4 pb-3 md:px-6">
        <Segmented
          label="Show"
          value={tab()}
          onChange={setTab}
          options={[
            { value: "models", label: "Models" },
            { value: "images", label: "Images" },
            {
              value: "bookmarks",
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
        <Show when={tab() === "models"}>
          <Select
            label="Sort"
            class="w-44"
            value={sort()}
            options={Object.keys(SORTS)}
            onChange={setSort}
          />
          <Select
            label="Type"
            class="w-36"
            value={type()}
            options={Object.keys(TYPES)}
            onChange={setType}
          />
          <Select
            label="Base Model"
            class="w-40"
            value={base()}
            options={BASES}
            onChange={setBase}
          />
        </Show>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6 md:px-6">
        <Show
          when={!source().isPending && !source().isError}
          fallback={<Pending what="Civitai" query={source()} />}
        >
          <Show
            when={tab() === "images"}
            fallback={
              <Show
                when={shown().length}
                fallback={
                  <Empty>
                    {tab() === "bookmarks"
                      ? "Models you save show here."
                      : "No models match these filters."}
                  </Empty>
                }
              >
                <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  <For each={shown()}>
                    {(m) => (
                      <button type="button" class={tile} onClick={() => setModel(m.id)}>
                        <div class="relative aspect-[4/5] overflow-hidden bg-default">
                          <img
                            src={m.modelVersions?.[0]?.images?.[0]?.thumbnail}
                            alt=""
                            loading="lazy"
                            class="size-full object-cover transition-transform duration-(--duration-base) group-hover:scale-[1.03]"
                          />
                          <span class="absolute top-2 left-2 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white">
                            {m.type === "LORA" ? "LoRA" : m.type}
                          </span>
                          <Show when={m.installed}>
                            <span class="absolute top-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white">
                              In Library
                            </span>
                          </Show>
                        </div>
                        <div class="p-2">
                          <p class="truncate text-sm">{m.name}</p>
                          <p class="flex items-center gap-2 text-xs text-muted tabular-nums">
                            {m.modelVersions?.[0]?.baseModel}
                            <span class="flex items-center gap-0.5">
                              <Icon of={Download} class="size-3" />
                              {compact(m.stats?.downloadCount ?? 0)}
                            </span>
                            <span class="flex items-center gap-0.5">
                              <Icon of={Star} class="size-3" />
                              {(m.stats?.rating ?? 0).toFixed(1)}
                            </span>
                          </p>
                        </div>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            }
          >
            <div class="columns-2 gap-2 sm:columns-3 lg:columns-4">
              <For each={imageList()}>
                {(m) => (
                  <button
                    type="button"
                    class={[tile, "relative mb-2 block w-full break-inside-avoid"]}
                    onClick={() => setMedia(m)}
                  >
                    <img
                      src={m.thumbnail}
                      alt=""
                      loading="lazy"
                      style={{ "aspect-ratio": `${m.width} / ${m.height}` }}
                      class="w-full bg-default object-cover"
                    />
                    <span class="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white tabular-nums">
                      <Icon of={Heart} class="size-3" />
                      {compact(m.stats?.likeCount ?? 0)}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={tab() !== "bookmarks" && more().hasNextPage}>
            <div class="flex justify-center pt-4">
              <Button
                variant="tertiary"
                disabled={more().isFetchingNextPage}
                onClick={() => more().fetchNextPage()}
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
      <CivitaiMedia item={media()} onClose={() => setMedia(undefined)} />
    </div>
  );
}
