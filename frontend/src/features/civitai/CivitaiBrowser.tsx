import { ActionIcon, Group, Tooltip } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiBookmarkTarget,
  civitaiCreator,
  civitaiFilterCount,
  civitaiImageSorts,
  civitaiModelSorts,
  civitaiModelTypes,
  civitaiPath,
  civitaiPeriods,
  civitaiSearch,
  civitaiViews,
} from "../../../../shared/civitai";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { FilterChoices, SectionToolbar } from "../../ui/SectionToolbar";
import { SortMenu } from "../../ui/SortMenu";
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
import { useCivitaiLink } from "./useCivitaiLink";

const typeLabel = (value: string) =>
  civitaiModelTypes.find((type) => type.value === value)?.label.replace(/s$/, "") ?? value;
const count = new Intl.NumberFormat(undefined, { notation: "compact" });
/** Models search their names; images and videos can only be found by their creator. */
const searched = (page: CivitaiSearch) => (page.view === "models" ? page.query : page.username);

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
  // A model page returns to the listing it was opened from.
  const [listing, setListing] = useState(() =>
    page.view === "model" ? civitaiSearch("models") : page,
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
        ? { ...page, query: typed }
        : typed
          ? { ...civitaiCreator(page.view, typed), baseModels: page.baseModels }
          : { ...page, username: "" },
    );
  }, [typed, text, page, onPage]);
  const [opened, setOpened] = useState<CivitaiImage>();

  const baseModels = useQuery(civitaiEnumsQuery).data?.baseModels ?? [];
  const creator = useQuery({
    ...civitaiModelQuery(page.view === "model" ? page.id : 0),
    enabled: page.view === "model",
  }).data?.model.creator;
  const change = (patch: Partial<CivitaiSearch>) => onPage({ ...search, ...patch });
  const filters: ReactNode[] = [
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
    <FilterChoices
      key="base"
      label="Base Model"
      multiple
      searchable
      data={[...new Set([...search.baseModels, ...baseModels])].sort()}
      value={search.baseModels}
      onChange={(baseModels) => change({ baseModels })}
    />,
    <FilterChoices
      key="period"
      label="Period"
      data={civitaiPeriods.filter(({ value }) => value !== "AllTime")}
      value={search.period === "AllTime" ? null : search.period}
      onChange={(period) => change({ period: period ?? "AllTime" })}
    />,
    search.tag && (
      <FilterChoices
        key="tag"
        label="Tag"
        data={[search.tag]}
        value={search.tag}
        onChange={(tag) => change({ tag: tag ?? "" })}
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
  ].filter(Boolean);
  const sorts = search.view === "models" ? civitaiModelSorts : civitaiImageSorts;
  const bar =
    page.view === "model" ? (
      <Group gap={4} wrap="nowrap" style={{ flex: 1 }}>
        <Tooltip label="Back">
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label="Back"
            me="auto"
            onClick={() => onPage(listing)}
          >
            <ChevronLeft size={18} />
          </ActionIcon>
        </Tooltip>
        {/* A model page saves its creator. */}
        <CivitaiBookmarks
          target={creator ? civitaiBookmarkTarget(civitaiCreator("models", creator)) : undefined}
          current={civitaiPath(page)}
          onPage={onPage}
        />
      </Group>
    ) : (
      <div style={{ flex: 1, minWidth: 0 }}>
        <SectionToolbar
          label="Civitai"
          views={[...civitaiViews]}
          view={search.view}
          onViewChange={(view) =>
            onPage(
              civitaiSearch(view as CivitaiSearch["view"], {
                baseModels: search.baseModels,
                username: search.view === "models" ? "" : search.username,
              }),
            )
          }
          searchName={search.view === "models" ? undefined : "Creators"}
          query={text}
          onQueryChange={setText}
          filters={filters}
          filterCount={civitaiFilterCount(search)}
          onClearFilters={() =>
            onPage(
              civitaiSearch(search.view, {
                query: search.query,
                sort: search.sort,
                username: search.username,
              }),
            )
          }
          actions={
            <>
              <SortMenu
                label="Sort"
                groups={[Object.fromEntries(sorts.map((sort) => [sort, sort]))]}
                value={search.sort}
                onChange={(sort) => change({ sort })}
              />
              <CivitaiBookmarks
                target={civitaiBookmarkTarget(search)}
                current={civitaiPath(search)}
                onPage={onPage}
              />
            </>
          }
        />
      </div>
    );
  return (
    <BrowserFrame title="Browse Civitai" bar={bar} onClose={onClose}>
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
