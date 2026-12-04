import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  type CivitaiPage,
  type CivitaiSearch,
  type CivitaiViewKind,
  civitaiBookmarkTarget,
  civitaiCreator,
  civitaiFilterCount,
  civitaiImageSorts,
  civitaiModelSorts,
  civitaiModelTypes,
  civitaiPath,
  civitaiPeriods,
  civitaiRatings,
  civitaiSearch,
  civitaiViewKind,
  civitaiViews,
  maxCivitaiBaseModels,
} from "../../../../shared/civitai";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserView, BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { compareNames } from "../../ui/DataTable";
import { ScrollingSegments } from "../../ui/ScrollingSegments";
import { SearchInput } from "../../ui/SearchInput";
import { FilterChoices, FilterPopover } from "../../ui/SectionToolbar";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useAccount, useIsAdmin } from "../auth/AccountGate";
import { preferencesQuery } from "../settings/accountPreferences";
import { CivitaiBookmarks } from "./CivitaiBookmarks";
import { CivitaiGrid } from "./CivitaiGrid";
import { CivitaiMedia } from "./CivitaiMedia";
import { CivitaiModel } from "./CivitaiModel";
import {
  type CivitaiImage,
  type CivitaiModelSummary,
  civitaiEnumsQuery,
  civitaiListingPath,
  civitaiListingQuery,
  civitaiModelQuery,
} from "./queries";
import { useCivitaiLink, useCivitaiViews } from "./useCivitaiLink";

const typeLabel = (value: string) =>
  civitaiModelTypes.find((type) => type.value === value)?.label.replace(/s$/, "") ?? value;
const count = new Intl.NumberFormat(undefined, { notation: "compact" });
/** Models search their names; images and videos can only be found by their creator. */
const searched = (page: CivitaiSearch) => (page.view === "models" ? page.query : page.username);
const choices = (sorts: string[]) => sorts.map((sort) => ({ value: sort, label: sort }));
/** Civitai's periods cover every sort. */
const timed = () => true;

function ListingSearch({
  label,
  placeholder,
  maxLength,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  maxLength: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    if (value !== text.trim()) setText(value);
  }
  const [typed] = useDebouncedValue(text.trim(), 500);
  useEffect(() => {
    if (typed === text.trim() && typed !== value) onChange(typed);
  }, [typed, text, value, onChange]);
  return (
    <SearchInput
      label={label}
      aria-label={label}
      placeholder={placeholder}
      size="xs"
      value={text}
      maxLength={maxLength}
      onChange={(event) => setText(event.currentTarget.value)}
      onClear={() => {
        setText("");
        onChange("");
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") onChange(text.trim());
      }}
    />
  );
}

/** Browse Civitai, over the page its `?civitai=` link opened it on. */
export function CivitaiBrowser() {
  const { page, show, close } = useCivitaiLink();
  if (!page) return null;
  return <Browser page={page} onPage={show} onClose={close} />;
}

function Browser({
  page,
  onPage,
  onClose,
}: {
  page: CivitaiPage;
  onPage: (page: CivitaiPage) => void;
  onClose: () => void;
}) {
  const admin = useIsAdmin();
  const account = useAccount().data;
  const preferences = useQuery(preferencesQuery).data;
  const uncensored =
    account?.mode === "single-user" ||
    Boolean(preferences?.grants.uncensoredModels && preferences.preferences.uncensoredModels);
  const phone = usePhone();
  const client = useQueryClient();
  const [views, setViews] = useCivitaiViews();
  // A model page returns to the listing it was opened from.
  const [listing, setListing] = useState(() =>
    page.view === "model"
      ? civitaiSearch("models", { ...views.models, ratings: page.ratings })
      : page,
  );
  if (page.view !== "model" && civitaiPath(page) !== civitaiPath(listing)) setListing(page);
  const search = page.view === "model" ? listing : page;
  const [trail, setTrail] = useState<CivitaiPage[]>([]);
  const [ahead, setAhead] = useState<CivitaiPage[]>([]);
  const positions = useRef(new Map<string, number>());
  const follow = (next: CivitaiPage) => {
    if (civitaiPath(next) === civitaiPath(page)) return;
    setTrail((pages) => [...pages, page]);
    setAhead([]);
    onPage(next);
  };
  const followRelated = (next: CivitaiPage) => follow({ ...next, ratings: page.ratings });
  const back = () => {
    onPage(trail.at(-1) ?? listing);
    setTrail((pages) => pages.slice(0, -1));
    setAhead((pages) => [page, ...pages]);
  };
  const forward = (next: CivitaiPage) => {
    onPage(next);
    setTrail((pages) => [...pages, page]);
    setAhead((pages) => pages.slice(1));
  };
  const [text, setText] = useState(searched(search));
  const [textFor, setTextFor] = useState(searched(search));
  if (searched(search) !== textFor) {
    setTextFor(searched(search));
    setText(searched(search));
  }
  const [typed] = useDebouncedValue(text.trim(), 500);
  useEffect(() => {
    if (page.view === "model" || typed !== text.trim() || typed === searched(page)) return;
    onPage(
      page.view === "models"
        ? // Starting or ending a search opens it in its own view.
          {
            ...page,
            ...(Boolean(typed) !== Boolean(page.query) && views[typed ? "search" : "models"]),
            query: typed,
          }
        : typed
          ? { ...page, username: typed, sort: "Newest", period: "AllTime" }
          : { ...page, ...views[page.view], username: "" },
    );
  }, [typed, text, page, onPage, views]);
  const [opened, setOpened] = useState<CivitaiImage>();

  const baseModels =
    useQuery({ ...civitaiEnumsQuery, enabled: page.view !== "model" }).data?.baseModels ?? [];
  const creator = useQuery({
    ...civitaiModelQuery(page.view === "model" ? page : undefined),
    enabled: page.view === "model",
  }).data?.model.creator;
  const shown = ["civitai", page.view === "model" ? civitaiPath(page) : civitaiListingPath(page)];
  const refreshing = useIsFetching({ queryKey: shown }) > 0;
  const change = (patch: Partial<CivitaiSearch>) => onPage({ ...search, ...patch });
  const remember = (kind: CivitaiViewKind | undefined, view: BrowserView) =>
    kind && setViews({ ...views, [kind]: view });
  const baseModelOptions = [...new Set([...baseModels, ...search.baseModels])].sort(compareNames);
  const filters: ReactNode[] = [
    baseModelOptions.length > 0 && (
      <FilterChoices
        key="base"
        label="Base Model"
        multiple
        searchable
        choiceLimit={maxCivitaiBaseModels}
        data={baseModelOptions}
        value={search.baseModels}
        onChange={(baseModels) => change({ baseModels })}
      />
    ),
    search.modelVersionId && (
      <FilterChoices
        key="version"
        label="Model Version"
        data={[String(search.modelVersionId)]}
        value={String(search.modelVersionId)}
        onChange={(version) => change({ modelVersionId: version ? Number(version) : undefined })}
      />
    ),
    search.view !== "models" && (
      <ListingSearch
        key="prompt"
        label="Search Loaded Media"
        placeholder="Prompts or tags"
        value={search.prompt}
        maxLength={200}
        onChange={(prompt) => change({ prompt })}
      />
    ),
    <FilterChoices
      key="rating"
      label="Rating"
      multiple
      data={uncensored ? civitaiRatings : civitaiRatings.slice(0, 2)}
      value={search.ratings}
      onChange={(ratings) => change({ ratings })}
    />,
    search.view === "models" ? (
      <ListingSearch
        key="tag"
        label="Search Tags"
        placeholder="Tag name"
        value={search.tag}
        maxLength={60}
        onChange={(tag) => change({ tag })}
      />
    ) : (
      search.tagId && (
        <FilterChoices
          key="tag"
          label="Tag"
          data={[{ value: String(search.tagId), label: search.tag || `Tag ${search.tagId}` }]}
          value={String(search.tagId)}
          onChange={(tag) => !tag && change({ tag: "", tagId: undefined })}
        />
      )
    ),
    search.view === "models" && (
      <FilterChoices
        key="types"
        label="Type"
        multiple
        data={civitaiModelTypes}
        value={search.types}
        onChange={(types) => change({ types })}
      />
    ),
  ].filter(Boolean);
  const sorts = choices(search.view === "models" ? civitaiModelSorts : civitaiImageSorts);
  // A creator's images and videos stay theirs between those two.
  const switchView = (view: CivitaiSearch["view"]) =>
    follow(
      search.view !== "models" && view !== "models"
        ? { ...search, view, ...(!search.username && views[view]) }
        : civitaiSearch(view, {
            ...views[view],
            baseModels: search.baseModels,
            ratings: search.ratings,
          }),
    );
  const where =
    page.view !== "model" &&
    (phone ? (
      <ViewMenu
        label="Civitai View"
        value={search.view}
        groups={[civitaiViews]}
        onChange={switchView}
      />
    ) : (
      <ScrollingSegments
        aria-label="Civitai View"
        radius="xl"
        data={[...civitaiViews]}
        value={search.view}
        onChange={(view) => switchView(view as CivitaiSearch["view"])}
      />
    ));
  // A model page saves its creator.
  const bookmarks = (
    <CivitaiBookmarks
      target={
        page.view !== "model"
          ? civitaiBookmarkTarget(search)
          : creator
            ? civitaiBookmarkTarget(civitaiCreator("models", creator))
            : undefined
      }
      current={civitaiPath(page)}
      onPage={follow}
    />
  );
  return (
    <BrowserFrame
      title="Browse Civitai"
      onBack={trail.length || page.view === "model" ? back : undefined}
      onForward={ahead[0] && (() => forward(ahead[0]))}
      onHome={
        page.view === "model"
          ? () => follow(civitaiSearch("models", { ...views.models, ratings: page.ratings }))
          : undefined
      }
      where={where}
      search={
        page.view === "model"
          ? undefined
          : {
              label: search.view === "models" ? "Search Civitai" : "Search Creators",
              value: text,
              onChange: setText,
              view: search.view === "models" && (
                <BrowserViewMenu
                  label="Search View"
                  iconOnly
                  position="bottom-end"
                  sorts={sorts}
                  periods={civitaiPeriods}
                  timed={timed}
                  value={views.search}
                  onChange={(view) => {
                    remember("search", view);
                    if (search.query) change(view);
                  }}
                />
              ),
            }
      }
      actions={
        page.view === "model" ? (
          bookmarks
        ) : (
          <>
            <BrowserViewMenu
              label="View"
              sorts={sorts}
              periods={civitaiPeriods}
              timed={timed}
              value={search}
              onChange={({ sort, period }) => {
                remember(civitaiViewKind(search), { sort, period });
                change({ sort, period });
              }}
            />
            <FilterPopover
              label="Filter Civitai"
              compact
              count={civitaiFilterCount(search)}
              onClear={() =>
                onPage(
                  civitaiSearch(search.view, {
                    query: search.query,
                    sort: search.sort,
                    period: search.period,
                    username: search.username,
                  }),
                )
              }
            >
              {filters}
            </FilterPopover>
            {bookmarks}
          </>
        )
      }
      onRefresh={() => void client.refetchQueries({ queryKey: shown })}
      refreshing={refreshing}
      onClose={onClose}
    >
      {page.view === "model" ? (
        <CivitaiModel key={page.id} page={page} admin={admin} onPage={followRelated} />
      ) : page.view === "models" ? (
        <Models page={page} positions={positions.current} onPage={follow} />
      ) : (
        <Media page={page} positions={positions.current} onOpen={setOpened} />
      )}
      {opened && (
        <CivitaiMedia
          item={opened}
          admin={admin}
          onPage={(next) => {
            setOpened(undefined);
            followRelated(next);
          }}
          onClose={() => setOpened(undefined)}
        />
      )}
    </BrowserFrame>
  );
}

function Models({
  page,
  positions,
  onPage,
}: {
  page: CivitaiSearch;
  positions: Map<string, number>;
  onPage: (page: CivitaiPage) => void;
}) {
  const listing = useInfiniteQuery(civitaiListingQuery<CivitaiModelSummary>(page));
  const installed = listing.data?.pages[0]?.installed ?? [];
  const installedIds = new Set(installed.map(({ id }) => id));
  const items = [
    ...installed,
    ...(listing.data?.pages.flatMap(({ items }) =>
      items.filter(({ id }) => !installedIds.has(id)),
    ) ?? []),
  ];
  return (
    <CivitaiGrid
      label="Models"
      listing={listing}
      results={civitaiPath(page)}
      positions={positions}
      empty={page.query || civitaiFilterCount(page) ? "No matching models." : "No models."}
      tiles={items.map((model) => ({
        key: model.id,
        label: model.name,
        picture: model.image,
        title: model.name,
        detail: [
          model.installed && "Installed",
          typeLabel(model.type),
          model.baseModel,
          `${count.format(model.downloads)} ↓`,
        ]
          .filter(Boolean)
          .join(" · "),
      }))}
      onOpen={(index) => onPage({ view: "model", id: items[index].id, ratings: page.ratings })}
    />
  );
}

function Media({
  page,
  positions,
  onOpen,
}: {
  page: CivitaiSearch;
  positions: Map<string, number>;
  onOpen: (item: CivitaiImage) => void;
}) {
  const listing = useInfiniteQuery(civitaiListingQuery<CivitaiImage>(page));
  const needle = page.prompt.trim().toLowerCase();
  const loaded = listing.data?.pages.flatMap((result) => result.items) ?? [];
  const items = needle
    ? loaded.filter((item) =>
        [item.recipe?.prompt, ...(item.tags ?? []).map(({ name }) => name)].some((value) =>
          value?.toLowerCase().includes(needle),
        ),
      )
    : loaded;
  const label = page.view === "videos" ? "Videos" : "Images";
  return (
    <CivitaiGrid
      label={label}
      listing={listing}
      results={civitaiPath(page)}
      positions={positions}
      manualPaging={Boolean(needle)}
      empty={
        needle
          ? "No matches in loaded results."
          : page.username || civitaiFilterCount(page)
            ? `No matching ${label.toLowerCase()}.`
            : `No ${label.toLowerCase()}.`
      }
      tiles={items.map((item) => ({
        key: item.id,
        label: `${label.slice(0, -1)} by ${item.creator || "Unknown"}`,
        picture: item,
        title: item.creator || "Unknown",
        detail: [item.baseModel, `${count.format(item.likes)} ♥`].filter(Boolean).join(" · "),
      }))}
      onOpen={(index) => onOpen(items[index])}
    />
  );
}
