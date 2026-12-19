import { Search, WandSparkles, X } from "lucide";
import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";

import type { CivitaiItem, CivitaiModel as Model } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { useCivitaiMedia, useCivitaiModels } from "../../queries/browse";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { Segmented } from "../../ui/segmented";
import { TextField } from "../../ui/text-field";
import { useHandoff } from "./civitai-actions";
import { ListingBar } from "./civitai-bar";
import { CivitaiModel, type Opened } from "./civitai-detail";
import { matches, MediaSearch } from "./civitai-find";
import { Masonry } from "./civitai-grid";
import { ListsDialog, openLists, useSaved, type Ref } from "./civitai-lists";
import { useMine } from "./civitai-mine";
import { isMedia, listingPath, period, setView, TABS, TYPES, view } from "./civitai-options";
import { openSaveSearch, SavedTab, SaveSearch, useSavedEntries } from "./civitai-saved";
import { SelectedBar } from "./civitai-selection";
import { mediaName, MediaTile, modelFoot, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";
import { Frame, SelectButton } from "./frame";
import { civitaiKind, setCivitaiKind } from "./open";
import { More, Pending } from "./pending";
import { USES } from "./use";

/** What a tile shows: a model, or an image or video. */
type Entry = { key: string } & ({ model: Model } | { item: CivitaiItem });
const modelEntry = (model: Model): Entry => ({ key: `model:${model.id}`, model });
const mediaEntry = (item: CivitaiItem): Entry => ({ key: `media:${item.id}`, item });
const unique = <T extends { id: number }>(items: T[]) => [
  ...new Map(items.map((i) => [i.id, i])).values(),
];
/** A listing page this full of matches is worth following with another unasked. */
const ENOUGH = 4;
const refOf = (e: Entry): Ref =>
  "model" in e
    ? { kind: "model", id: e.model.id, name: e.model.name }
    : { kind: "media", id: e.item.id, name: mediaName(e.item) };

export default function Civitai() {
  onSettled(() => {
    // Opened from Library for one kind of model.
    const kind = untrack(civitaiKind);
    if (kind && TYPES[kind]) setView({ tab: "models", types: [kind] });
    setCivitaiKind(undefined);
  });
  const mine = useMine(),
    saved = useSaved(),
    handoff = useHandoff(mine);
  const [model, setModel] = createSignal<Opened>();
  const [viewer, setViewer] = createSignal<{
    items: () => CivitaiItem[];
    start: number;
    more?: () => void;
  }>();
  const [selected, setSelected] = createSignal<Set<string>>();

  const common = () => ({
    period: period(),
    ...(mine.asked().length ? { baseModel: mine.asked() } : {}),
    ...(view.rating ? { rating: view.rating } : {}),
    ...(view.creator ? { username: view.creator } : {}),
  });
  const modelQuery = createMemo(() => ({
    ...common(),
    sort: view.modelSort,
    ...(view.q ? { q: view.q } : {}),
    ...(view.types.length ? { kind: [...view.types] } : {}),
    ...(view.tag ? { tag: view.tag } : {}),
  }));
  // Civitai can't search prompts, so a search narrows the pages read rather than asking again.
  const mediaQuery = createMemo(() => ({
    ...common(),
    sort: view.mediaSort,
    kind: view.tab === "videos" ? "video" : "image",
    ...(view.version ? { versionId: String(view.version.id) } : {}),
    ...(view.model ? { modelId: String(view.model.id) } : {}),
    ...(view.mediaTag ? { tagId: String(view.mediaTag.id) } : {}),
  }));
  const models = useCivitaiModels(modelQuery, () => view.tab === "models" && mine.ready()),
    media = useCivitaiMedia(mediaQuery, () => isMedia() && mine.ready());
  const source = () => (isMedia() ? media : models);
  /** The listing with what narrows it here, whose place in the scroll is its own. */
  const place = () =>
    view.tab === "saved"
      ? `saved ${view.list} ${view.savedKind} ${view.savedSort} ${view.savedQ}`
      : isMedia()
        ? JSON.stringify([mediaQuery(), view.q, view.prompted, view.hideOwned])
        : JSON.stringify([modelQuery(), view.hideOwned]);

  const wanted = (i: CivitaiItem) =>
    matches(i, view.q) &&
    (!view.prompted || !!i.generation?.prompt) &&
    (!view.hideOwned || !i.mediaId);
  const mediaPages = () => (media.data?.pages ?? []).map((p) => p.items ?? []);
  const read = createMemo(() => unique(mediaPages().flat()));
  const shownMedia = createMemo(() => read().filter(wanted));
  const shownModels = createMemo(() =>
    unique((models.data?.pages ?? []).flatMap((p) => p.items ?? [])).filter(
      (m) => !view.hideOwned || !m.imported,
    ),
  );
  const savedEntries = useSavedEntries(saved, () => view.tab === "saved");
  const entries = createMemo((): Entry[] =>
    view.tab === "saved"
      ? savedEntries
          .entries()
          .map((e) => (e.kind === "model" ? modelEntry(e.model) : mediaEntry(e.item)))
      : isMedia()
        ? shownMedia().map(mediaEntry)
        : shownModels().map(modelEntry),
  );
  const viewable = () => entries().flatMap((e) => ("item" in e ? [e.item] : []));

  // Two pages running with next to nothing that matches stop the reading, so a rare search never
  // spends Civitai's rate limit; Search More reads on from there.
  const [searched, setSearched] = createSignal({ search: "", pages: 0 });
  const paused = () => {
    if (!isMedia()) return false;
    const from = searched().search === place() ? searched().pages : 0;
    const last = mediaPages().slice(from).slice(-2);
    return last.length === 2 && last.every((p) => p.filter(wanted).length < ENOUGH);
  };
  const more = {
    get hasNextPage() {
      return source().hasNextPage;
    },
    get isFetchingNextPage() {
      return source().isFetchingNextPage;
    },
    get isFetchNextPageError() {
      return source().isFetchNextPageError;
    },
    fetchNextPage: () => {
      if (untrack(paused)) setSearched({ search: place(), pages: mediaPages().length });
      return source().fetchNextPage();
    },
  };

  const openEntry = (e: Entry) => {
    if ("model" in e) return setModel({ id: e.model.id, name: e.model.name });
    const media = isMedia();
    setViewer({
      items: viewable,
      start: viewable().findIndex((i) => i.id === e.item.id),
      more: media
        ? () =>
            media &&
            source().hasNextPage &&
            !source().isFetchingNextPage &&
            !paused() &&
            void source().fetchNextPage()
        : undefined,
    });
  };
  const toggle = (key: string) =>
    setSelected((s) => {
      const next = new Set<string>(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const tile = (e: () => Entry) => ({
    get selecting() {
      return !!selected();
    },
    get selected() {
      return selected()?.has(e().key);
    },
    get saved() {
      return !!saved.of(refOf(e()));
    },
    onClick: () => (selected() ? toggle(e().key) : openEntry(e())),
    onSave: () => saved.toggle(refOf(e())),
    onLists: () => openLists([refOf(e())]),
  });

  // The tile a hold or right-click landed on, whose actions the menu lists.
  const [held, setHeld] = createSignal<Entry>();
  const menu = (): MenuItem[] => {
    const e = held();
    if (!e) return [];
    const ref = refOf(e);
    const keep: MenuItem[] = [
      { label: saved.of(ref) ? "Remove from Saved" : "Save", onSelect: () => saved.toggle(ref) },
      { label: "Save to List…", onSelect: () => openLists([ref]) },
    ];
    const last = (url: string): MenuItem[] => [
      { divider: true, label: "Select", onSelect: () => toggle(e.key) },
      { label: "Open on Civitai", onSelect: () => open(url, "_blank", "noreferrer") },
    ];
    if ("model" in e) return [...keep, ...last(e.model.source ?? "")];
    const { item } = e;
    return [
      ...(item.generation?.prompt
        ? [
            {
              label: "Use Prompt",
              icon: <Icon of={WandSparkles} />,
              onSelect: () => handoff.usePrompt(item),
            },
            { label: "Copy Prompt", onSelect: () => void copy(item.generation!.prompt!) },
          ]
        : []),
      ...USES.filter((u) => u.use !== "import" || !item.mediaId).map((u, i) => ({
        divider: !i && !!item.generation?.prompt,
        label: u.label,
        icon: <Icon of={u.icon} />,
        onSelect: () => void handoff.use(item, u.use),
      })),
      ...(item.mediaId
        ? [{ label: "View in Gallery", onSelect: () => handoff.inGallery(item) }]
        : []),
      ...keep.map((k, i) => ({ ...k, divider: !i })),
      ...last(item.source),
    ];
  };
  const hold = (el: HTMLElement) =>
    el.addEventListener(
      "contextmenu",
      (e) => {
        const key = (e.target as Element).closest<HTMLElement>("[data-tile]")?.dataset.tile;
        const entry = entries().find((x) => x.key === key);
        if (entry && !selected()) return void setHeld(entry);
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );

  const grid = () => (
    <div ref={hold} class="pt-1">
      <ContextMenu items={menu}>
        {/* Each listing has its own grid, which opens at the place it was left. */}
        <Show when={place()} keyed>
          {(at) => (
            <Masonry
              items={entries()}
              place={at}
              height={(e, lane) =>
                "model" in e
                  ? lane * 1.25 + modelFoot()
                  : lane / Math.min(2.2, Math.max(0.5, e.item.width / e.item.height || 1))
              }
            >
              {(e) => (
                <Show
                  when={"model" in e()}
                  fallback={<MediaTile {...tile(e)} item={(e() as { item: CivitaiItem }).item} />}
                >
                  <ModelTile
                    {...tile(e)}
                    model={(e() as { model: Model }).model}
                    installed={mine.has((e() as { model: Model }).model.id)}
                  />
                </Show>
              )}
            </Masonry>
          )}
        </Show>
      </ContextMenu>
    </div>
  );
  const openAt = (id: number, version: number, name: string) => {
    setViewer();
    setModel({ id, version, name });
  };
  return (
    <Frame
      search={
        <NoticeSlot class="flex-1">
          <SearchField />
        </NoticeSlot>
      }
      filters={
        <Segmented
          label="Show"
          value={view.tab}
          onChange={(tab) => {
            setSelected(undefined);
            setView({ tab });
          }}
          options={TABS}
          class="shrink-0 max-md:w-full"
        />
      }
      actions={
        <SelectButton
          on={!!selected()}
          onClick={() => setSelected(selected() ? undefined : new Set<string>())}
        />
      }
      foot={
        <Show when={selected()}>
          {(s) => (
            <SelectedBar
              entries={entries().filter((e) => s().has(e.key))}
              saved={saved}
              refOf={refOf}
              onAll={() => setSelected(new Set(entries().map((e) => e.key)))}
              onSelect={(keys) => setSelected(keys)}
            />
          )}
        </Show>
      }
    >
      <Show
        when={view.tab !== "saved"}
        fallback={
          <SavedTab saved={saved} entries={savedEntries}>
            {grid}
          </SavedTab>
        }
      >
        <ListingBar mine={mine} onRefresh={() => void source().refetch()} onSave={openSaveSearch} />
        <Show when={isMedia() && view.q}>
          <MediaSearch read={read()} found={shownMedia().length} />
        </Show>
        <Show when={source().data?.pages} fallback={<Pending what="Civitai" query={source()} />}>
          <Show
            when={entries().length}
            fallback={
              <Show
                when={!source().hasNextPage || paused()}
                fallback={<LoadingState label="Searching" />}
              >
                <Empty>{`No ${view.tab} match these filters${paused() ? " so far" : ""}.`}</Empty>
              </Show>
            }
          >
            {grid()}
          </Show>
          <More query={more} paused={paused()} />
        </Show>
      </Show>
      <CivitaiModel
        open={model()}
        mine={mine}
        handoff={handoff}
        onClose={() => setModel(undefined)}
        onSamples={(items, start) => setViewer({ items, start })}
      />
      <SaveSearch path={() => listingPath(mine.asked())} />
      <ListsDialog />
      <Show when={viewer()} keyed>
        {(v) => (
          <CivitaiViewer
            items={v.items()}
            start={v.start}
            mine={mine}
            handoff={handoff}
            onMore={v.more}
            onModel={openAt}
            onClose={() => setViewer(undefined)}
          />
        )}
      </Show>
    </Frame>
  );
}

/** The search: names on Models, what the pages read say on Images and Videos, and Saved's own. */
function SearchField() {
  const now = () => (view.tab === "saved" ? view.savedQ : view.q);
  const [text, setText] = createSignal(untrack(now));
  let timer = 0;
  const apply = (value: string) => {
    clearTimeout(timer);
    if (value.trim() !== now())
      setView(view.tab === "saved" ? { savedQ: value.trim() } : { q: value.trim() });
  };
  // A tab or a saved search brings its own words.
  createEffect(now, (q) => {
    if (untrack(text).trim() !== q) setText(q);
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply(text());
      }}
      class="relative min-w-0 flex-1 md:w-64 md:min-w-40 md:flex-initial"
    >
      <TextField
        label="Search Civitai"
        hideLabel
        placeholder={`Search ${TABS.find((t) => t.value === view.tab)!.label}`}
        value={text()}
        onChange={(value) => {
          setText(value);
          clearTimeout(timer);
          timer = window.setTimeout(() => apply(value), 400);
        }}
        icon={<Icon of={Search} />}
        inputmode="search"
      />
      <Show when={text()}>
        <Button
          variant="ghost"
          size="sm"
          label="Clear Search"
          class="absolute top-1/2 right-0.5 -translate-y-1/2"
          onClick={() => {
            setText("");
            apply("");
          }}
        >
          <Icon of={X} />
        </Button>
      </Show>
    </form>
  );
}
