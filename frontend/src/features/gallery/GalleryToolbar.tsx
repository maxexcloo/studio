import { Button, Group, Stack, Text, Tooltip } from "@mantine/core";
import { useHotkeys } from "@mantine/hooks";
import { Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { ChipPopup } from "../../ui/ChipPopup";
import { FilterButton } from "../../ui/FilterButton";
import { icons } from "../../ui/icons";
import { layerAbove } from "../../ui/popupClicks";
import { SearchInput } from "../../ui/SearchInput";
import { SortMenu } from "../../ui/SortMenu";
import { usePhone } from "../../ui/usePhone";
import { iconChipProps } from "../generation/chip";
import { type FilterChip, FilterChips } from "./GalleryFilters";
import { type Sort, sortGroups } from "./galleryState";
import { useGalleryColumns } from "./useGalleryLayout";
import { ZoomSlider } from "./ZoomSlider";

import classes from "./GalleryFilters.module.css";

/** The gallery's toolbar: view, search, Filter with its chips, count, Sort, tile size and actions. */
export function GalleryMediaToolbar({
  query,
  onQueryChange,
  sort,
  onSortChange,
  chips,
  onClear,
  panel,
  view,
  count,
  actions,
  review = false,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  /** No sort while Similar ranks the gallery. */
  sort?: Sort;
  onSortChange: (sort: Sort) => void;
  chips: FilterChip[];
  onClear: () => void;
  panel: ReactNode;
  view: ReactNode;
  count?: string;
  actions: ReactNode;
  /** Review's deck: no tile size or actions, and no verdict orders, as it holds only unrated items. */
  review?: boolean;
}) {
  return (
    <GalleryToolbar
      view={view}
      query={query}
      onQueryChange={onQueryChange}
      results={count}
      sort={
        sort && {
          label: review ? "Sort Review" : "Sort Gallery",
          groups: review ? sortGroups.filter((group) => !("liked" in group)) : sortGroups,
          value: sort,
          onChange: onSortChange,
        }
      }
      tileSize={!review}
      actions={!review && actions}
      filters={{ label: "Gallery Filters", chips, clear: onClear, panel }}
    />
  );
}

export function GalleryToolbar<Order extends string>({
  query,
  onQueryChange,
  searchLabel = "Search Gallery",
  sort,
  filters,
  tileSize,
  view,
  results,
  showResultsOnPhone,
  actions,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  searchLabel?: string;
  sort?: {
    label: string;
    groups: readonly Partial<Record<Order, string>>[];
    value: Order;
    onChange: (value: Order) => void;
  };
  filters?: {
    label: string;
    chips: FilterChip[];
    chipsInPhonePanel?: boolean;
    clear: () => void;
    panel: ReactNode;
    tools?: ReactNode;
  };
  tileSize?: boolean;
  view: ReactNode;
  results?: string;
  showResultsOnPhone?: boolean;
  actions?: ReactNode;
}) {
  const phone = usePhone();
  const [searching, setSearching] = useState(Boolean(query));
  const [filtering, setFiltering] = useState(false);
  const phoneSearch = phone && searching;
  useEffect(() => {
    if (query && phone) setSearching(true);
  }, [query, phone]);
  const toolbar = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  function focusSearch() {
    if (phone) setSearching(true);
    requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true }));
  }
  function openSearch(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      !toolbar.current ||
      layerAbove(toolbar.current, event)
    )
      return;
    event.preventDefault();
    focusSearch();
  }
  useHotkeys([
    ["/", openSearch, { preventDefault: false }],
    ["mod+f", openSearch, { preventDefault: false }],
  ]);
  function dismiss() {
    // Closing the phone's search ends it, so no hidden query keeps narrowing the gallery.
    onQueryChange("");
    setSearching(false);
    requestAnimationFrame(() => searchButton.current?.focus({ preventScroll: true }));
  }
  const search = (
    <SearchInput
      ref={searchInput}
      aria-label={searchLabel}
      value={query}
      onChange={(event) => onQueryChange(event.currentTarget.value)}
      onClear={() => onQueryChange("")}
      onClose={phone ? dismiss : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (phone) dismiss();
        else event.currentTarget.blur();
      }}
      className={phone ? classes.searchOpen : classes.search}
    />
  );
  const chipsInPanel = phone && filters?.chipsInPhonePanel;
  const filterChips = filters && filters.chips.length > 0 && (
    <FilterChips
      chips={filters.chips}
      onClear={chipsInPanel ? undefined : filters.clear}
      wrap={phoneSearch}
    >
      {filters.tools}
    </FilterChips>
  );
  const row = (
    <Group
      ref={toolbar}
      gap="xs"
      mih={44}
      wrap={phoneSearch ? "wrap" : "nowrap"}
      className={classes.mode}
      data-search-open={phoneSearch || undefined}
    >
      {view}
      {phone
        ? !phoneSearch && (
            <Tooltip label={searchLabel}>
              <Button
                {...iconChipProps}
                ref={searchButton}
                aria-label={searchLabel}
                variant={query ? "light" : "default"}
                onClick={focusSearch}
              >
                <Search size={16} />
              </Button>
            </Tooltip>
          )
        : search}
      {filters && (
        <ChipPopup
          title="Filter"
          tooltip={phone}
          spacious={false}
          opened={filtering}
          onOpenedChange={setFiltering}
          position="bottom-start"
          detail={
            results &&
            !showResultsOnPhone && (
              <Text size="sm" c="dimmed">
                {results}
              </Text>
            )
          }
          onClear={filters.clear}
          clearDisabled={!filters.chips.length}
          target={
            <FilterButton
              chip
              label={filters.label}
              count={filters.chips.length}
              opened={filtering}
              onClick={() => setFiltering(!filtering)}
            />
          }
        >
          {chipsInPanel ? (
            <Stack gap="xs">
              {filterChips}
              {filtering && filters.panel}
            </Stack>
          ) : (
            filtering && filters.panel
          )}
        </ChipPopup>
      )}
      {results && (showResultsOnPhone || !phone || !filters) && (
        <Text
          size="sm"
          c="dimmed"
          className={classes.count}
          data-keep-count={showResultsOnPhone || undefined}
          role={showResultsOnPhone ? "status" : undefined}
        >
          {results}
        </Text>
      )}
      {/* Desktop chips fill the row's free width; either way the actions end the row. */}
      {(!phone && filterChips) || <div className={classes.chips} />}
      {sort && (
        <SortMenu
          {...sort}
          withinPortal
          trigger={
            phone ? (
              <Button {...iconChipProps} aria-label={sort.label}>
                <icons.sort size={16} />
              </Button>
            ) : undefined
          }
        />
      )}
      {tileSize && !phone && <GalleryZoomSlider />}
      {actions}
    </Group>
  );
  return (
    <>
      {row}
      {phoneSearch && search}
      {phone && !chipsInPanel && filterChips}
    </>
  );
}

function GalleryZoomSlider() {
  const zoom = useGalleryColumns();
  return <ZoomSlider {...zoom} />;
}
