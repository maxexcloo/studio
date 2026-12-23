import {
  Bookmark,
  BookmarkX,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ListPlus,
  Search,
  SquareCheck,
  TextQuote,
  WandSparkles,
} from "lucide";
import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";

import type { CivitaiItem, CivitaiModel as Model } from "../../api/types.gen";
import { civitaiQueries, type CivitaiModelQuery } from "../../data/plugins/civitai/queries";
import { copy } from "../../lib/clipboard";
import { columnsOn, withColumns } from "../../lib/columns";
import { pick } from "../../lib/pick";
import { desktop } from "../../lib/viewport";
import { useCivitaiMedia, useCivitaiModels, useCivitaiOwnedModels } from "../../queries/browse";
import { queryClient, ready } from "../../queries/client";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { Segmented } from "../../ui/segmented";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { useHandoff } from "./civitai-actions";
import { Filters, ListingSort, ListingStrip, SaveSearch, ViewOptions } from "./civitai-bar";
import { CivitaiModel, type Opened } from "./civitai-detail";
import { matches, MediaSearch } from "./civitai-find";
import { Masonry } from "./civitai-grid";
import { civitaiLink, civitaiPage, type CivitaiLink } from "./civitai-link";
import { ListsDialog, openLists, useSaved, type Ref } from "./civitai-lists";
import { useMine } from "./civitai-mine";
import {
  isMedia,
  listingName,
  listingPath,
  mature,
  openPlace,
  period,
  place as address,
  sort,
  setView,
  showOnly,
  TABS,
  TYPES,
  view,
} from "./civitai-options";
import {
  SavedKind,
  SavedSort,
  SavedStrip,
  SavedTab,
  useSavedEntries,
  useSaveSearch,
} from "./civitai-saved";
import { SelectedBar } from "./civitai-selection";
import { FeedCard, feedHeight, mediaName, MediaTile, modelFoot, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";
import { Frame } from "./frame";
import { asked, civitaiKind, setAsked, setCivitaiKind, setPlace } from "./open";
import { Pending } from "./pending";
import { USES } from "./use";

/** What a tile shows: a model, or an image or video. */
type Entry = { key: string } & ({ model: Model } | { item: CivitaiItem });
const modelEntry = (model: Model): Entry => ({ key: `model:${model.id}`, model });
const mediaEntry = (item: CivitaiItem): Entry => ({ key: `media:${item.id}`, item });
const unique = <T extends { id: number }>(items: T[]) => [
  ...new Map(items.map((i) => [i.id, i])).values(),
];
const modelOf = (e: Entry) => ("model" in e ? e.model : undefined);
const mediaOf = (e: Entry) => ("item" in e ? e.item : undefined);
/** A tile's height for its lane: a feed's card, a grid's even tiles or a masonry's own shapes. */
const height = (e: Entry, lane: number) => {
  if (view.display === "feed") return feedHeight(e, lane);
  const of = mediaOf(e) ?? modelOf(e)!.modelVersions?.[0]?.images?.[0];
  const shape = Math.min(2.2, Math.max(0.5, (of && of.width / of.height) || 1));
  const even = modelOf(e) ? 0.8 : 1;
  return lane / (view.display === "grid" ? even : shape) + (modelOf(e) ? modelFoot() : 0);
};
const thumbnail = (e: Entry) =>
  (mediaOf(e) ?? modelOf(e)!.modelVersions?.[0]?.images?.[0])?.thumbnail;
/** A listing page this full of matches is worth following with another unasked. */
const ENOUGH = 4;
const refOf = (e: Entry): Ref =>
  "model" in e
    ? { kind: "model", id: e.model.id, name: e.model.name }
    : { kind: "media", id: e.item.id, name: mediaName(e.item) };

/** An entry's page on Civitai, which a middle click or Open on Civitai opens. */
const pageOf = (e: Entry) =>
  "model" in e
    ? civitaiPage(e.model.source ?? `https://civitai.com/models/${e.model.id}`, e.model.nsfw)
    : civitaiPage(e.item.source, mature(e.item.nsfwLevel));

export default function Civitai() {
  onSettled(() => {
    // Opened from Library for one kind of model.
    const kind = untrack(civitaiKind);
    if (kind && TYPES[kind]) setView({ tab: "models", types: [kind] });
    setCivitaiKind(undefined);
  });
  const mine = useMine(),
    saved = useSaved(),
    handoff = useHandoff(mine),
    saveSearch = useSaveSearch(() => {
      const path = listingPath(mine.asked());
      return path ? { name: listingName(mine.asked().length > 0), path } : undefined;
    });
  const [model, setModel] = createSignal<Opened>();
  const [viewer, setViewer] = createSignal<{
    items: () => CivitaiItem[];
    start: number;
    more?: () => void;
  }>();
  const [selected, setSelected] = createSignal<Set<string>>();

  /** Opens what a pasted Civitai link names. */
  const openLink = async (link: CivitaiLink) => {
    if ("creator" in link) return showOnly({ tab: "models", creator: link.creator });
    if ("tag" in link) return showOnly({ tab: "models", tag: link.tag });
    if ("model" in link) return setModel({ id: link.model, version: link.version, name: "Model" });
    const missing = () => void toast.error("Couldn't open that link");
    if ("version" in link) {
      const found = await queryClient
        .fetchQuery(civitaiQueries.resources([String(link.version)], []))
        .catch(() => undefined);
      const of = found?.items?.[0];
      return of ? setModel({ id: of.modelId, version: of.versionId, name: of.name }) : missing();
    }
    const items = await queryClient
      .fetchQuery(civitaiQueries.savedMedia([link.media]))
      .catch(() => undefined);
    return items?.length ? setViewer({ items: () => items, start: 0 }) : missing();
  };
  onSettled(() => {
    // Opened from its address, or from a link pasted into Import.
    const to = untrack(asked);
    setAsked(undefined);
    if (!to) return;
    const link = civitaiLink(to);
    if (link) return void openLink(link);
    const open = openPlace(to);
    if (open) setModel({ ...open, name: "Model" });
  });
  // The address names the listing and the model open over it, so a reload or a link opens them again.
  createEffect(
    () => address(model()),
    (at) => void setPlace("civitai", at),
  );

  const common = () => ({
    period: period(),
    ...(mine.asked().length ? { baseModel: mine.asked() } : {}),
    // Civitai's levels are bits, so several ask as their sum.
    ...(view.ratings.length
      ? { rating: String(view.ratings.reduce((sum, r) => sum + Number(r), 0)) }
      : {}),
    ...(view.creator ? { username: view.creator } : {}),
  });
  const modelQuery = createMemo(() => ({
    ...common(),
    sort: sort(),
    ...(view.q ? { q: view.q } : {}),
    ...(view.types.length ? { kind: [...view.types] } : {}),
    ...(view.tag ? { tag: view.tag } : {}),
  }));
  // Civitai can't search prompts, so a search narrows the pages read rather than asking again.
  const mediaQuery = createMemo(() => ({
    ...common(),
    sort: sort(),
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
  // The Models landing opens with what this Studio has, of the kinds and base models asked for.
  const landing = () =>
    view.tab === "models" && !view.q && !view.tag && !view.creator && !view.hideOwned;
  const owned = useCivitaiOwnedModels(
    () => (mine.owned() ?? []).slice(0, 100),
    () => {
      const { baseModel, kind, rating }: CivitaiModelQuery = modelQuery();
      return { ...(baseModel && { baseModel }), ...(kind && { kind }), ...(rating && { rating }) };
    },
    landing,
  );
  /** Those models, nothing where the listing takes none, and undefined until they are known. */
  const heading = () => {
    if (!landing()) return [];
    const ids = mine.owned();
    if (!ids || (ids.length && owned.isPending)) return undefined;
    return (ready(owned) ?? []).slice(0, 20);
  };
  const shownModels = createMemo(() =>
    unique([
      ...(heading() ?? []),
      ...(models.data?.pages ?? []).flatMap((p) => p.items ?? []),
    ]).filter((m) => !view.hideOwned || !m.imported),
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
    if ("model" in e) return setModel({ id: e.model.id, name: e.model.name, seed: e.model });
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
  // Shift selects everything from the last tile pressed, as in the gallery.
  let last: string | undefined;
  const toggle = (key: string, range = false) => {
    const keys = entries().map((x) => x.key);
    setSelected((s) => pick(s ?? [], keys, key, last, range));
    last = key;
  };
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
    get href() {
      return pageOf(e());
    },
    onClick: (ev: MouseEvent) =>
      selected() || ev.shiftKey || ev.metaKey || ev.ctrlKey
        ? toggle(e().key, ev.shiftKey)
        : openEntry(e()),
    onSave: () => saved.toggle(refOf(e())),
    onLists: () => openLists([refOf(e())]),
  });

  // The tile a hold or right-click landed on, whose actions the menu lists.
  const [held, setHeld] = createSignal<Entry>();
  const menu = (): MenuItem[] => {
    const e = held();
    if (!e) return [];
    const ref = refOf(e);
    const url = pageOf(e);
    const item = "item" in e ? e.item : undefined;
    const prompt = item?.generation?.prompt;
    return [
      ...(item
        ? USES.filter((u) => u.use !== "import").map((u) => ({
            label: u.label,
            icon: <Icon of={u.icon} />,
            onSelect: () => void handoff.use(item, u.use),
          }))
        : []),
      ...(prompt
        ? [
            {
              label: "Use Prompt",
              icon: <Icon of={WandSparkles} />,
              onSelect: () => handoff.usePrompt(item!),
            },
          ]
        : []),
      ...group([
        {
          label: "Open on Civitai",
          icon: <Icon of={ExternalLink} />,
          onSelect: () => open(url, "_blank", "noreferrer"),
        },
        ...(item?.mediaId
          ? [
              {
                label: "Show in Gallery",
                icon: <Icon of={ImageIcon} />,
                onSelect: () => handoff.inGallery(item),
              },
            ]
          : []),
      ]),
      ...group([
        ...(item && !item.mediaId
          ? [
              {
                label: "Import",
                icon: <Icon of={Download} />,
                onSelect: () => void handoff.use(item, "import"),
              },
            ]
          : []),
        {
          label: saved.of(ref) ? "Remove From Saved" : "Save",
          icon: <Icon of={saved.of(ref) ? BookmarkX : Bookmark} />,
          onSelect: () => saved.toggle(ref),
        },
        {
          label: "Save to List…",
          icon: <Icon of={ListPlus} />,
          onSelect: () => openLists([ref]),
        },
        { label: "Select", icon: <Icon of={SquareCheck} />, onSelect: () => toggle(e.key) },
      ]),
      ...(prompt
        ? group([
            {
              label: "Copy Prompt",
              icon: <Icon of={TextQuote} />,
              onSelect: () => void copy(prompt),
            },
          ])
        : []),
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
    <div ref={hold}>
      <ContextMenu items={menu}>
        {/* Each listing has its own grid, which opens at the place it was left. */}
        <Show when={place()} keyed>
          {(at) => (
            <Masonry items={entries()} place={at} height={height} thumbnail={thumbnail}>
              {(e) => (
                <Show
                  when={view.display === "feed"}
                  fallback={
                    <Show
                      when={modelOf(e())}
                      fallback={<MediaTile {...tile(e)} item={mediaOf(e())!} />}
                    >
                      {(m) => <ModelTile {...tile(e)} model={m()} installed={mine.has(m().id)} />}
                    </Show>
                  }
                >
                  <FeedCard
                    {...tile(e)}
                    of={e()}
                    installed={!!modelOf(e()) && mine.has(modelOf(e())!.id)}
                    busy={handoff.busy()}
                    onImport={() => void handoff.use(mediaOf(e())!, "import")}
                    onPrompt={() => handoff.usePrompt(mediaOf(e())!)}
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
      search={<SearchField onLink={(link) => void openLink(link)} />}
      strip={
        <>
          <Segmented
            label="Show"
            value={view.tab}
            onChange={(tab) => {
              setSelected(undefined);
              setView({ tab });
            }}
            options={TABS}
            class="shrink-0 max-md:grow"
          />
          <Show when={view.tab === "saved"} fallback={<ListingStrip mine={mine} />}>
            <SavedStrip saved={saved} />
          </Show>
        </>
      }
      sort={
        <Show when={view.tab === "saved"} fallback={<ListingSort />}>
          <SavedSort />
        </Show>
      }
      filters={
        <Show when={view.tab === "saved"} fallback={<Filters mine={mine} />}>
          <SavedKind />
        </Show>
      }
      columns={view.display === "feed" ? undefined : columnsOn(view.columns)}
      onColumns={(n) => setView({ columns: withColumns(view.columns, n) })}
      view={
        <Show when={view.tab === "saved"} fallback={<ViewOptions save={saveSearch} />}>
          <ViewOptions />
        </Show>
      }
      tools={
        <Show when={view.tab !== "saved"}>
          <SaveSearch save={saveSearch} />
        </Show>
      }
      selecting={!!selected()}
      onSelecting={() => setSelected(selected() ? undefined : new Set<string>())}
      onRefresh={() => (view.tab === "saved" ? savedEntries.refresh() : void source().refetch())}
      refreshing={view.tab === "saved" ? savedEntries.refreshing() : source().isRefetching}
      selection={
        <SelectedBar
          entries={entries().filter((e) => selected()?.has(e.key))}
          total={entries().length}
          saved={saved}
          refOf={refOf}
          onAll={() => setSelected(new Set(entries().map((e) => e.key)))}
          onSelect={(keys) => setSelected(keys)}
        />
      }
    >
      <Show
        when={view.tab !== "saved"}
        fallback={<SavedTab entries={savedEntries}>{grid}</SavedTab>}
      >
        <Show when={isMedia() && view.q}>
          <MediaSearch read={read()} found={shownMedia().length} />
        </Show>
        <Show
          when={source().data?.pages && (isMedia() || heading())}
          fallback={<Pending what="Civitai" query={source()} />}
        >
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
      <Show when={model()?.id} keyed>
        <CivitaiModel
          open={model()!}
          mine={mine}
          handoff={handoff}
          onClose={() => setModel(undefined)}
        />
      </Show>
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

/** The search: names on Models, what the pages read say on Images and Videos, and Saved's own; a pasted Civitai link opens what it names. */
function SearchField(props: { onLink: (link: CivitaiLink) => void }) {
  const now = () => (view.tab === "saved" ? view.savedQ : view.q);
  const [text, setText] = createSignal(untrack(now));
  let timer = 0;
  const apply = (value: string, entered = false) => {
    clearTimeout(timer);
    // A link opens once entered, whole.
    const link = civitaiLink(value);
    if (link) {
      if (!entered) return;
      setText(now());
      return props.onLink(link);
    }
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
        apply(text(), true);
        // Enter on a phone's keyboard puts it away.
        if (!desktop()) (document.activeElement as HTMLElement | null)?.blur();
      }}
      class="relative min-w-0 flex-1 md:max-w-xl"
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
        enterkeyhint="search"
        onClear={() => {
          setText("");
          apply("");
        }}
      />
    </form>
  );
}
