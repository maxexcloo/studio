import { ActionIcon, Button, Group, Text, Tooltip } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import {
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useIsFetching,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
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
  civitaiSiteUrl,
  civitaiViewKind,
  civitaiViews,
  maxCivitaiBaseModels,
} from "../../../../shared/civitai";
import { failure } from "../../api";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserView, BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { ScrollingSegments } from "../../ui/ScrollingSegments";
import { SearchInput } from "../../ui/SearchInput";
import { FilterChoices, FilterPopover } from "../../ui/SectionToolbar";
import { SelectAll } from "../../ui/SelectAll";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useAccount, useIsAdmin } from "../auth/AccountGate";
import { galleryKey } from "../gallery/queries";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { ZoomSlider } from "../gallery/ZoomSlider";
import { useImportLink } from "../library/importMutations";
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

import classes from "./Civitai.module.css";

const typeLabel = (value: string) =>
  civitaiModelTypes.find((type) => type.value === value)?.label.replace(/s$/, "") ?? value;
const count = new Intl.NumberFormat(undefined, { notation: "compact" });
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
  const zoom = useGalleryColumns("civitai");
  const [text, setText] = useState<string>();
  const local = text ?? search.prompt;
  const needle = local.trim().toLowerCase();
  const searchProvider = () => {
    const term = local.trim();
    if (!term) return;
    follow(
      search.view === "models"
        ? { ...search, ...(!search.query && views.search), query: term, prompt: "" }
        : { ...search, username: term, sort: "Newest", period: "AllTime", prompt: "" },
    );
    setText("");
  };
  const mediaPage = page.view === "images" || page.view === "videos";
  const mediaListing = useInfiniteQuery({
    ...civitaiListingQuery<CivitaiImage>(search),
    enabled: mediaPage,
  });
  const loaded = (mediaPage && mediaListing.data?.pages.flatMap((result) => result.items)) || [];
  const media = needle
    ? loaded.filter((item) =>
        [
          item.creator,
          item.baseModel,
          item.recipe?.prompt,
          ...(item.tags ?? []).map(({ name }) => name),
        ].some((value) => value?.toLowerCase().includes(needle)),
      )
    : loaded;
  const [selection, setSelection] = useState<{ listing: string; ids: Set<number> }>();
  const results = civitaiPath(search);
  const selected = selection?.listing === results ? selection.ids : undefined;
  const allSelected = media.length > 0 && media.every(({ id }) => selected?.has(id));
  const selectAll = () => {
    const ids = new Set(selected);
    for (const item of media) {
      if (allSelected) ids.delete(item.id);
      else ids.add(item.id);
    }
    setSelection({ listing: results, ids });
  };
  const upload = useImportLink();
  const [importing, setImporting] = useState(false);
  const toggle = (id: number) => {
    const ids = new Set(selected);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setSelection({ listing: results, ids });
  };
  const importSelected = async () => {
    if (!selected?.size || importing) return;
    setImporting(true);
    const failed = new Set<number>();
    for (const id of selected) {
      try {
        const { import: record } = await upload.mutateAsync(civitaiSiteUrl(`/images/${id}`));
        if (record.state === "failed") failed.add(id);
      } catch {
        failed.add(id);
      }
    }
    if (failed.size < selected.size) void client.invalidateQueries({ queryKey: galleryKey });
    if (failed.size) failure(`Couldn't import ${failed.size} of ${selected.size} selected items.`);
    setSelection((current) =>
      current?.ids === selected
        ? failed.size
          ? { listing: results, ids: failed }
          : undefined
        : current,
    );
    setImporting(false);
  };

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
        compact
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
      title="Civitai"
      history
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
              label: "Search Loaded Results",
              value: local,
              onChange: setText,
              provider: { label: "Search Civitai", onSearch: searchProvider },
            }
      }
      headerActions={
        <>
          {bookmarks}
          {page.view !== "model" && (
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
            </>
          )}
        </>
      }
      actions={
        page.view !== "model" &&
        (selected ? (
          <Group gap={2} wrap="nowrap" aria-label="Civitai Selection">
            <ActionIcon
              aria-label="Exit Selection"
              variant="subtle"
              color="gray"
              disabled={importing}
              onClick={() => setSelection(undefined)}
            >
              <icons.clear size={18} />
            </ActionIcon>
            <SelectAll
              selected={allSelected || (media.some(({ id }) => selected.has(id)) && "mixed")}
              disabled={importing || !media.length}
              onClick={selectAll}
            />
            <Text size="xs" fw={500} role="status" style={{ whiteSpace: "nowrap" }}>
              {selected.size} Selected
            </Text>
            <Button
              size="compact-sm"
              disabled={importing || !selected.size}
              onClick={() => void importSelected()}
            >
              Import
            </Button>
          </Group>
        ) : (
          <>
            <ZoomSlider {...zoom} className={classes.tileZoom} />
            {admin && page.view !== "models" && (
              <Tooltip label="Select Items">
                <ActionIcon
                  aria-label="Select Items"
                  variant="subtle"
                  color="gray"
                  onClick={() => setSelection({ listing: results, ids: new Set() })}
                >
                  <icons.select size={18} />
                </ActionIcon>
              </Tooltip>
            )}
          </>
        ))
      }
      busy={importing}
      onRefresh={() => void client.refetchQueries({ queryKey: shown })}
      refreshing={refreshing}
      onClose={onClose}
    >
      {page.view === "model" ? (
        <CivitaiModel key={page.id} page={page} admin={admin} onPage={followRelated} />
      ) : page.view === "models" ? (
        <Models
          page={page}
          needle={needle}
          columns={zoom.columns}
          positions={positions.current}
          onPage={follow}
        />
      ) : (
        <Media
          page={page}
          items={media}
          listing={mediaListing}
          needle={needle}
          columns={zoom.columns}
          positions={positions.current}
          selected={selected}
          importing={importing}
          onToggle={toggle}
          admin={admin}
          onPage={followRelated}
        />
      )}
    </BrowserFrame>
  );
}

function Models({
  page,
  needle,
  columns,
  positions,
  onPage,
}: {
  page: CivitaiSearch;
  needle: string;
  columns: number;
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
  ].filter(
    (model) =>
      !needle ||
      [model.name, model.creator, model.baseModel, typeLabel(model.type)].some((value) =>
        value?.toLowerCase().includes(needle),
      ),
  );
  return (
    <CivitaiGrid
      label="Models"
      columns={columns}
      manualPaging={Boolean(needle)}
      listing={listing}
      results={civitaiPath(page)}
      positions={positions}
      empty={
        needle
          ? "No matches in loaded results."
          : page.query || civitaiFilterCount(page)
            ? "No matching models."
            : "No models."
      }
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
  items,
  listing,
  needle,
  columns,
  positions,
  selected,
  importing,
  onToggle,
  admin,
  onPage,
}: {
  page: CivitaiSearch;
  items: CivitaiImage[];
  listing: UseInfiniteQueryResult;
  needle: string;
  columns: number;
  positions: Map<string, number>;
  selected?: Set<number>;
  importing: boolean;
  onToggle: (id: number) => void;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
}) {
  const label = page.view === "videos" ? "Videos" : "Images";
  const [openId, setOpenId] = useState<number>();
  const opened = items.findIndex(({ id }) => id === openId);
  const previous = items[opened - 1];
  const next = items[opened + 1];
  return (
    <>
      <CivitaiGrid
        label={label}
        columns={columns}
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
        selected={selected}
        selectingDisabled={importing}
        onOpen={(index) => (selected ? onToggle(items[index].id) : setOpenId(items[index].id))}
      />
      {opened >= 0 && (
        <CivitaiMedia
          item={items[opened]}
          admin={admin}
          onPrevious={previous && (() => setOpenId(previous.id))}
          onNext={next && (() => setOpenId(next.id))}
          onPage={(target) => {
            setOpenId(undefined);
            onPage(target);
          }}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </>
  );
}
