import { ActionIcon, Tooltip } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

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
  civitaiSearch,
  civitaiViewKind,
  civitaiViews,
} from "../../../../shared/civitai";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserView, BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { ScrollingSegments } from "../../ui/ScrollingSegments";
import { FilterChoices, FilterPopover } from "../../ui/SectionToolbar";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useIsAdmin } from "../auth/AccountGate";
import { CivitaiBookmarks } from "./CivitaiBookmarks";
import { CivitaiGrid } from "./CivitaiGrid";
import { CivitaiMedia } from "./CivitaiMedia";
import { CivitaiModel } from "./CivitaiModel";
import {
  type CivitaiImage,
  type CivitaiModelSummary,
  civitaiEnumsQuery,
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
  const phone = usePhone();
  const client = useQueryClient();
  const [views, setViews] = useCivitaiViews();
  // A model page returns to the listing it was opened from.
  const [listing, setListing] = useState(() =>
    page.view === "model" ? civitaiSearch("models", views.models) : page,
  );
  if (page.view !== "model" && civitaiPath(page) !== civitaiPath(listing)) setListing(page);
  const search = page.view === "model" ? listing : page;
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
          ? { ...civitaiCreator(page.view, typed), baseModels: page.baseModels }
          : { ...page, ...views[page.view], username: "" },
    );
  }, [typed, text, page, onPage, views]);
  const [opened, setOpened] = useState<CivitaiImage>();

  const baseModels = useQuery(civitaiEnumsQuery).data?.baseModels ?? [];
  const creator = useQuery({
    ...civitaiModelQuery(page.view === "model" ? page.id : 0),
    enabled: page.view === "model",
  }).data?.model.creator;
  const shown = ["civitai", civitaiPath(page)];
  const refreshing = useIsFetching({ queryKey: shown }) > 0;
  const change = (patch: Partial<CivitaiSearch>) => onPage({ ...search, ...patch });
  const remember = (kind: CivitaiViewKind | undefined, view: BrowserView) =>
    kind && setViews({ ...views, [kind]: view });
  const filters: ReactNode[] = [
    <FilterChoices
      key="base"
      label="Base Model"
      multiple
      searchable
      data={[...new Set([...search.baseModels, ...baseModels])].sort()}
      value={search.baseModels}
      onChange={(baseModels) => change({ baseModels })}
    />,
    search.modelVersionId && (
      <FilterChoices
        key="version"
        label="Model Version"
        data={[String(search.modelVersionId)]}
        value={String(search.modelVersionId)}
        onChange={(version) => change({ modelVersionId: version ? Number(version) : undefined })}
      />
    ),
    search.tag && (
      <FilterChoices
        key="tag"
        label="Tag"
        data={[search.tag]}
        value={search.tag}
        onChange={(tag) => change({ tag: tag ?? "" })}
      />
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
    onPage(
      search.view !== "models" && search.username && view !== "models"
        ? { ...civitaiCreator(view, search.username), baseModels: search.baseModels }
        : civitaiSearch(view, { ...views[view], baseModels: search.baseModels }),
    );
  const where =
    page.view === "model" ? (
      <Tooltip label="Back">
        <ActionIcon variant="subtle" color="gray" aria-label="Back" onClick={() => onPage(listing)}>
          <ChevronLeft size={18} />
        </ActionIcon>
      </Tooltip>
    ) : phone ? (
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
    );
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
      onPage={onPage}
    />
  );
  return (
    <BrowserFrame
      title="Browse Civitai"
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
        <CivitaiModel id={page.id} admin={admin} onPage={onPage} />
      ) : page.view === "models" ? (
        <Models page={page} onPage={onPage} />
      ) : (
        <Media page={page} onOpen={setOpened} />
      )}
      {opened && (
        <CivitaiMedia
          item={opened}
          admin={admin}
          onPage={(next) => {
            setOpened(undefined);
            onPage(next);
          }}
          onClose={() => setOpened(undefined)}
        />
      )}
    </BrowserFrame>
  );
}

function Models({ page, onPage }: { page: CivitaiSearch; onPage: (page: CivitaiPage) => void }) {
  const listing = useInfiniteQuery(civitaiListingQuery<CivitaiModelSummary>(page));
  const items = listing.data?.pages.flatMap((result) => result.items) ?? [];
  return (
    <CivitaiGrid
      label="Models"
      listing={listing}
      results={civitaiPath(page)}
      empty={page.query || civitaiFilterCount(page) ? "No matching models." : "No models."}
      tiles={items.map((model) => ({
        key: model.id,
        label: model.name,
        picture: model.image,
        title: model.name,
        detail: [typeLabel(model.type), model.baseModel, `${count.format(model.downloads)} ↓`]
          .filter(Boolean)
          .join(" · "),
      }))}
      onOpen={(index) => onPage({ view: "model", id: items[index].id })}
    />
  );
}

function Media({ page, onOpen }: { page: CivitaiSearch; onOpen: (item: CivitaiImage) => void }) {
  const listing = useInfiniteQuery(civitaiListingQuery<CivitaiImage>(page));
  const items = listing.data?.pages.flatMap((result) => result.items) ?? [];
  const label = page.view === "videos" ? "Videos" : "Images";
  return (
    <CivitaiGrid
      label={label}
      listing={listing}
      results={civitaiPath(page)}
      empty={
        page.username || civitaiFilterCount(page)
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
