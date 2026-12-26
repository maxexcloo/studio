import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type { CivitaiItem, CivitaiModel as Model } from "../../api/types.gen";
import { civitaiQueries, type CivitaiModelQuery } from "../../data/plugins/civitai/queries";
import { columnsOn, withColumns } from "../../lib/columns";
import { pick } from "../../lib/pick";
import { desktop } from "../../lib/viewport";
import {
  useCivitaiInstall,
  useCivitaiMedia,
  useCivitaiModels,
  useCivitaiOwnedModels,
  useCivitaiCreator,
} from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { isAdmin, useMe } from "../../queries/settings";
import { ContextMenu } from "../../ui/context-menu";
import { More } from "../../ui/load-more";
import { toast } from "../../ui/toast";
import { BackButton, Step } from "../browse/back-button";
import { Frame } from "../browse/frame";
import { useHides } from "../browse/hides";
import { hideItem, menuOf } from "../browse/offer";
import { asked, civitaiKind, setAsked, setCivitaiKind, setPlace } from "../browse/open";
import { Pending } from "../browse/pending";
import { PlaceMenu } from "../browse/place-menu";
import { useHandoff, useInstalls } from "./civitai-actions";
import { ActiveChips, Filters, ListingSort, viewItems } from "./civitai-bar";
import { CivitaiModel, type Opened } from "./civitai-detail";
import { found, matches, NoMatches, searchedSoFar, useScan } from "./civitai-find";
import { useFollowing } from "./civitai-following";
import { Masonry } from "./civitai-grid";
import { useInstalling } from "./civitai-install";
import { civitaiLink, civitaiVersion, type CivitaiLink } from "./civitai-link";
import { useSaved } from "./civitai-lists";
import {
  mediaEntry,
  modelEntry,
  modelActs,
  pageOf,
  refOf,
  hiddenEntry,
  offerOf,
  type Entry,
} from "./civitai-menu";
import { useMine } from "./civitai-mine";
import {
  isMedia,
  installedOnly,
  kept,
  listingName,
  listingPath,
  installable,
  openPlace,
  period,
  place as address,
  restoreStep,
  sort,
  setTrail,
  setView,
  showOnly,
  step,
  type Tab,
  TABS,
  trail,
  TYPES,
  view,
} from "./civitai-options";
import { useCivitaiPlace } from "./civitai-places";
import { CivitaiReview } from "./civitai-review";
import { SavedSort, SavedTab, useSavedEntries } from "./civitai-saved";
import { SearchField } from "./civitai-search";
import { SelectedBar } from "./civitai-selection";
import { FeedCard, feedHeight, MediaTile, ModelTile } from "./civitai-tiles";
import { CivitaiViewer } from "./civitai-viewer";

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
  return lane / (view.display === "grid" ? even : shape);
};
const thumbnail = (e: Entry) =>
  (mediaOf(e) ?? modelOf(e)!.modelVersions?.[0]?.images?.[0])?.thumbnail;
/** A listing page this full of matches is worth following with another unasked. */
export default function Civitai() {
  onSettled(() => {
    // Opened from Library for one kind of model.
    const kind = untrack(civitaiKind);
    if (kind && TYPES[kind]) setView({ tab: "models", types: [kind] });
    setCivitaiKind(undefined);
  });
  const me = useMe(),
    mine = useMine(),
    saved = useSaved(),
    handoff = useHandoff(mine),
    listing = () => {
      const path = !view.following && listingPath(mine.asked());
      return path ? { name: listingName(), path } : undefined;
    };
  const installs = useInstalls(),
    install = useCivitaiInstall(),
    installing = useInstalling();
  const versionOf = (m: Model) => civitaiVersion(m.modelVersions ?? [], mine.takers);
  /** Whether a model runs here, as its tile says it. */
  const works = (m: Model) =>
    mine.works(
      m.type,
      (m.modelVersions ?? []).map((v) => v.baseModel),
    );
  /** What this Studio has of a model, as its tile says it. */
  const have = (m: Model) =>
    installing(versionOf(m)?.id) ??
    (mine.has(m.id) ? "Installed" : m.imported ? "In Library" : undefined);
  /** Installs a LoRA's version for this Studio from its tile, where the account may and it isn't here. */
  const installOf = (e: Entry) => {
    const m = modelOf(e);
    const v = m && versionOf(m);
    if (!v || v.earlyAccess || !installs() || !installable(m.type) || have(m)) return undefined;
    return () => void install.mutate(v.id).catch(() => {});
  };
  /** A model tile's menu actions its viewer's bar leads with: the main one, then making from its sample. */
  const leadOf = (e: Entry) => {
    const m = modelOf(e);
    const v = m && versionOf(m);
    if (!v) return [];
    return modelActs(m, v, {
      mine,
      handoff,
      admin: isAdmin(me),
      installs: installs() && !installing(v.id),
      install: (version) => void install.mutate(version).catch(() => {}),
    });
  };
  const [model, setModel] = createSignal<Opened>();
  const [viewer, setViewer] = createSignal<{
    items: () => CivitaiItem[];
    start: number;
    more?: () => void;
  }>();
  /** The item the viewer has stepped to. */
  const [seen, setSeen] = createSignal<CivitaiItem>();
  const [selected, setSelected] = createSignal<Set<string>>();
  const [reviewing, setReviewing] = createSignal(false);
  const [reviewUndo, setReviewUndo] = createSignal<(() => void) | undefined>();
  const canReview = () => isMedia() && !view.saved;
  createEffect(
    () => !canReview() && reviewing(),
    (off) => void (off && setReviewing(false)),
  );

  /** Opens what a pasted Civitai link names. */
  const openLink = async (link: CivitaiLink) => {
    if ("creator" in link) return showOnly({ tab: "models", creator: link.creator });
    if ("tag" in link) return showOnly({ tab: "models", tag: link.tag });
    if ("model" in link) return setModel({ id: link.model, version: link.version, name: "Model" });
    const missing = () => void toast.error("Couldn't open that link.");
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
    const [item] = items ?? [];
    if (!item) return missing();
    // The listing follows it, so the viewer steps on from an address as from a tile.
    const rest = () => viewable().filter((i) => i.id !== item.id);
    setViewer({ items: () => [item, ...rest()], start: 0, more: () => further() });
  };
  /** Shows what an address names: its listing, and the model, image or video open over it. */
  const visit = (to: string) => {
    const open = openPlace(to);
    if (open.model) setModel({ ...open.model, name: "Model" });
    else if (open.media) void openLink({ media: open.media });
  };
  onSettled(() => {
    // Opened from its address, or from a link pasted into Import.
    const to = untrack(asked);
    setAsked(undefined);
    if (!to) return;
    const link = civitaiLink(to);
    if (link) return void openLink(link);
    visit(to);
  });
  /** Returns to where the browser was before it last moved elsewhere, preserving all filters. */
  const back = () => {
    const to = trail().at(-1);
    if (to === undefined) return;
    setTrail((t) => t.slice(0, -1));
    setViewer();
    setSeen(undefined);
    setModel();
    setSelected(undefined);
    visit(to.address);
    restoreStep(to);
  };
  onCleanup(() => setTrail([]));
  // The address names the listing and the model, image or video open over it, so a reload or a link opens them again.
  createEffect(
    () => {
      const v = viewer();
      return address({ model: model(), media: seen() ?? v?.items()[v.start] });
    },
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
    ...(view.post ? { postId: String(view.post.id) } : {}),
    ...(view.mediaTag ? { tagId: String(view.mediaTag.id) } : {}),
  }));
  const following = useFollowing();
  const here = useCivitaiPlace({ saved, following, listing });
  const creator = useCivitaiCreator(() => (view.saved ? undefined : view.creator || undefined));
  const creators = () => (view.following ? following.names() : undefined);
  const models = useCivitaiModels(
      modelQuery,
      () => view.tab === "models" && !view.installed,
      creators,
    ),
    media = useCivitaiMedia(mediaQuery, isMedia, creators);
  const source = () => (isMedia() ? media : models);
  /** The listing with what narrows it here, whose place in the scroll is its own. */
  const place = () =>
    view.saved
      ? `saved ${view.tab} ${view.list} ${view.savedSort} ${view.q}`
      : isMedia()
        ? JSON.stringify([mediaQuery(), view.q, view.prompted, view.hideOwned, view.lengths])
        : JSON.stringify([modelQuery(), view.hideOwned]);

  const wanted = (i: CivitaiItem) => matches(i, view.q) && kept(i);
  const mediaPages = () => (media.data?.pages ?? []).map((p) => p.items ?? []);
  const read = createMemo(() => unique(mediaPages().flat()));
  const shownMedia = createMemo(() => read().filter(wanted));
  // Installed lists what this Studio has, of the kinds, base models and ratings asked for.
  const owned = useCivitaiOwnedModels(
    () => (mine.owned() ?? []).slice(0, 100),
    () => {
      const { baseModel, kind, rating }: CivitaiModelQuery = modelQuery();
      return { ...(baseModel && { baseModel }), ...(kind && { kind }), ...(rating && { rating }) };
    },
    installedOnly,
  );
  const has = (m: Model) =>
    m.name.toLowerCase().includes(view.q.toLowerCase()) &&
    (!view.creator || m.creator?.username?.toLowerCase() === view.creator.toLowerCase()) &&
    (!view.tag || !!m.tags?.includes(view.tag));
  const shownModels = createMemo(() =>
    unique(
      installedOnly()
        ? (ready(owned) ?? []).filter(has)
        : (models.data?.pages ?? []).flatMap((p) => p.items ?? []),
    ).filter((m) => !view.hideOwned || !m.imported),
  );
  /** Whether the listing has answered: what is installed is read from this Studio first. */
  const listed = () =>
    installedOnly()
      ? !!mine.owned() && (!mine.owned()!.length || !owned.isPending)
      : !!source().data?.pages;
  const savedEntries = useSavedEntries(saved, () => view.saved);
  const hides = useHides("civitai");
  const keep = { handoff, saved, hides };
  const entries = createMemo((): Entry[] =>
    view.saved
      ? savedEntries
          .entries()
          .map((e) => (e.kind === "model" ? modelEntry(e.model) : mediaEntry(e.item)))
      : (isMedia() ? shownMedia().map(mediaEntry) : shownModels().map(modelEntry)).filter(
          (e) => !hiddenEntry(hides, e),
        ),
  );
  const viewable = () => entries().flatMap((e) => ("item" in e ? [e.item] : []));

  const scan = useScan({
    place,
    read: () => read().length,
    found: () => shownMedia().length,
    source,
  });
  const { paused, more } = scan;

  const further = () =>
    isMedia() &&
    source().hasNextPage &&
    !source().isFetchingNextPage &&
    !paused() &&
    void source().fetchNextPage();
  const openEntry = (e: Entry) => {
    if ("model" in e) return setModel({ id: e.model.id, name: e.model.name, seed: e.model });
    setViewer({
      items: viewable,
      start: viewable().findIndex((i) => i.id === e.item.id),
      more: further,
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
    onLike: () => saved.toggle([refOf(e())]),
    onDislike: () => hideItem(offerOf(e(), keep)),
  });

  /** Lists a model's images or videos, which Back returns from. */
  const moreOf = (e: Entry) => {
    const m = modelOf(e);
    return m
      ? (tab: "images" | "videos") => showOnly({ tab, model: { id: m.id, name: m.name } })
      : undefined;
  };
  // The tile a hold or right-click landed on, whose actions the menu lists.
  const [held, setHeld] = createSignal<Entry>();
  const menu = () => {
    const e = held();
    return e
      ? menuOf(offerOf(e, { ...keep, lead: leadOf(e), onMore: moreOf(e) }), {
          onSelect: () => toggle(e.key),
        })
      : [];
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
                      {(m) => (
                        <ModelTile {...tile(e)} model={m()} have={have(m())} works={works(m())} />
                      )}
                    </Show>
                  }
                >
                  <FeedCard
                    {...tile(e)}
                    of={e()}
                    have={modelOf(e()) && have(modelOf(e())!)}
                    works={modelOf(e()) && works(modelOf(e())!)}
                    onInstall={installOf(e())}
                    busy={handoff.busy()}
                    menu={() =>
                      menuOf(offerOf(e(), { ...keep, lead: leadOf(e()), onMore: moreOf(e()) }))
                    }
                    onImport={() => handoff.use(mediaOf(e())!, "import")}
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
  // A model opened from an image or video closes the media viewer before pushing onto the trail.
  const openAt = (id: number, version: number, name: string) => {
    setViewer();
    setSeen(undefined);
    step();
    setModel({ id, version, name, stepped: true });
  };
  // Each kind keeps the place it is looking in: the liked videos, a creator's images.
  const show = (tab: Tab) => {
    if (view.tab !== tab) step();
    setSelected(undefined);
    setView({ tab });
  };
  return (
    <Frame
      back={<BackButton steps={trail().length} onBack={back} />}
      pages={{ label: "Civitai", value: view.tab, options: TABS, onChange: (t) => show(t as Tab) }}
      start={
        <PlaceMenu
          title={here.title()}
          count={view.saved && !savedEntries.pending() ? entries().length : undefined}
          image={creator.data?.image}
          detail={
            creator.data
              ? `${creator.data.modelCount} ${creator.data.modelCount === 1 ? "model" : "models"}`
              : undefined
          }
          items={here.items}
          actions={here.actions}
        />
      }
      noun={TABS.find((t) => t.value === view.tab)!.label}
      field={(phone, done) => (
        <SearchField autofocus={phone} onDone={done} onLink={(link) => void openLink(link)} />
      )}
      onClear={() => setView({ q: "" })}
      filters={<Show when={!view.saved}>{<Filters mine={mine} />}</Show>}
      chips={<Show when={!view.saved}>{<ActiveChips inline />}</Show>}
      sort={
        <Show
          when={view.saved}
          fallback={!view.following && !installedOnly() ? <ListingSort /> : undefined}
        >
          <SavedSort />
        </Show>
      }
      columns={view.display === "feed" ? undefined : columnsOn(view.columns)}
      onColumns={(n) => setView({ columns: withColumns(view.columns, n) })}
      display={viewItems}
      selecting={!!selected()}
      onSelecting={() => setSelected(selected() ? undefined : new Set<string>())}
      reviewing={reviewing()}
      onReview={
        canReview()
          ? () => {
              setSelected(undefined);
              setReviewing((r) => !r);
            }
          : undefined
      }
      onUndo={reviewUndo()}
      onRefresh={() => (view.saved ? savedEntries.refresh() : void source().refetch())}
      refreshing={view.saved ? savedEntries.refreshing() : source().isRefetching}
      selection={
        <SelectedBar
          entries={entries().filter((e) => selected()?.has(e.key))}
          total={entries().length}
          saved={saved}
          hides={hides}
          onAll={() => setSelected(new Set(entries().map((e) => e.key)))}
          onSelect={(keys) => setSelected(keys)}
        />
      }
    >
      <Show when={!view.saved} fallback={<SavedTab entries={savedEntries}>{grid}</SavedTab>}>
        <Show when={!desktop() && !reviewing()}>
          <ActiveChips />
        </Show>
        <Show when={!reviewing() && isMedia() && view.q && entries().length}>
          <p role="status" class="px-(--media-text-inset) pb-2 text-sm text-muted tabular-nums">
            {found(shownMedia().length, read().length)}
          </p>
        </Show>
        <Show
          when={listed()}
          fallback={<Pending what="Civitai" query={installedOnly() ? owned : source()} />}
        >
          <Show
            when={!reviewing()}
            fallback={
              <CivitaiReview
                items={viewable()}
                scope={place()}
                active={!viewer() && !model()}
                hasMore={!!more.hasNextPage && !paused()}
                mine={mine}
                handoff={handoff}
                saved={saved}
                hides={hides}
                onLow={further}
                onUndoReady={(run) => setReviewUndo(() => run)}
                onZoom={(item) => openEntry(mediaEntry(item))}
                onModel={openAt}
                onLeave={() => setReviewing(false)}
              />
            }
          >
            <Show
              when={entries().length}
              fallback={
                <NoMatches more={more} paused={paused()} read={read().length} media={isMedia()} />
              }
            >
              {grid()}
              <More
                query={more}
                paused={paused()}
                searching={scan.searching()}
                ahead={scan.searching()}
                note={searchedSoFar(read().length)}
              />
            </Show>
            <Show when={!entries().length && !paused()}>
              <More query={more} quiet />
            </Show>
          </Show>
        </Show>
      </Show>
      <For each={trail()} keyed={false}>
        {() => <Step back={back} />}
      </For>
      <Show when={model()?.id} keyed>
        <CivitaiModel
          open={model()!}
          mine={mine}
          handoff={handoff}
          onModel={openAt}
          onShow={(at) => setModel((m) => m && { ...m, ...at })}
          onLeave={() => setModel(undefined)}
          onClose={() => (model()?.stepped ? back() : setModel(undefined))}
        />
      </Show>
      <Show when={viewer()} keyed>
        {(v) => (
          <CivitaiViewer
            items={v.items()}
            start={v.start}
            isPost={!!view.post}
            mine={mine}
            handoff={handoff}
            onMore={v.more}
            onShow={setSeen}
            onModel={openAt}
            onClose={() => {
              setViewer(undefined);
              setSeen(undefined);
            }}
          />
        )}
      </Show>
    </Frame>
  );
}
