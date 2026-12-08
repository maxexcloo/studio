import { Box, Image, Text } from "@mantine/core";
import { type LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { iconSizes } from "../../theme";
import { ChipPopup } from "../../ui/ChipPopup";
import { FilterButton } from "../../ui/FilterButton";
import { ScrollingSegments } from "../../ui/ScrollingSegments";
import { SearchInput } from "../../ui/SearchInput";
import { usePhone } from "../../ui/usePhone";

import chipClasses from "./ChipContent.module.css";
import classes from "./Picker.module.css";

/**
 * The References and LoRA pickers share one header, tile, grid and footer, so tabs, search,
 * filters, selection and actions look and behave the same in both and on every breakpoint.
 */

/** Start a phone picker on Add when opened with an empty stack. */
export function usePickerChoices(opened: boolean, empty: boolean) {
  const [wasOpened, setWasOpened] = useState(opened);
  const [adding, setAdding] = useState(opened && empty);
  if (opened !== wasOpened) {
    setWasOpened(opened);
    setAdding(opened && empty);
  }
  return [adding, setAdding] as const;
}

/** The Stack heading's count of what is in use out of what the model takes. */
export function StackCount({
  active,
  capacity,
  noun,
}: {
  active: number;
  capacity?: number;
  noun: string;
}) {
  return (
    <Text
      span
      size="xs"
      c="dimmed"
      style={{ whiteSpace: "nowrap" }}
      aria-label={capacity ? `${active} of ${capacity} ${noun}` : `${active} ${noun}`}
    >
      {capacity ? `${active}/${capacity}` : active}
    </Text>
  );
}

/**
 * Tabs, then the search, Filter ▾ and `actions` in one compact row, in the gallery toolbar's order
 * and size; Filter ▾ opens the filters in a popup, as the gallery's does, and counts those applied
 * so choosing them never reflows the row.
 */
export function PickerHeader<Tab extends string>({
  label,
  searched = label,
  tabs,
  tab,
  onTabChange,
  query,
  onQueryChange,
  filters,
  filterCount = 0,
  onClearFilters,
  actions,
}: {
  /** Names the picker, such as "References" or "LoRAs". */
  label: string;
  /** What the search and filters cover, such as the current tab's "Gallery". */
  searched?: string;
  /** The views in one bar, its groups divided, such as the gallery's and the Library's. */
  tabs?: { value: Tab; label: string }[][];
  tab?: Tab;
  onTabChange?: (tab: Tab) => void;
  query: string;
  onQueryChange: (query: string) => void;
  filters?: ReactNode;
  filterCount?: number;
  onClearFilters?: () => void;
  actions?: ReactNode;
}) {
  const [filtering, setFiltering] = useState(false);
  const phone = usePhone();
  return (
    <Box className={classes.header}>
      <div className={classes.headerRow}>
        {tabs && (
          <ScrollingSegments
            className={classes.tabs}
            aria-label={`${label} View`}
            size={phone ? "xs" : undefined}
            classNames={{ control: classes.tab }}
            value={tab}
            onChange={(value) => onTabChange?.(value as Tab)}
            data={tabs.flatMap((group, index) =>
              group.map((item, position) => ({
                value: item.value,
                label: index && !position ? <span data-group-start>{item.label}</span> : item.label,
              })),
            )}
          />
        )}
        <div className={classes.searchRow}>
          <SearchInput
            className={classes.search}
            data-autofocus
            aria-label={`Search ${searched}`}
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            onClear={() => onQueryChange("")}
          />
          {filters && (
            <ChipPopup
              title={`Filter ${searched}`}
              tooltip={phone}
              spacious={false}
              opened={filtering}
              onOpenedChange={setFiltering}
              position="bottom-end"
              withinPortal={false}
              onClear={onClearFilters}
              clearDisabled={!filterCount}
              target={
                <FilterButton
                  label={`Filter ${searched}`}
                  count={filterCount}
                  opened={filtering}
                  onClick={() => setFiltering(!filtering)}
                />
              }
            >
              {filters}
            </ChipPopup>
          )}
          {actions}
        </div>
      </div>
    </Box>
  );
}

/**
 * A picker chip's content: its name, always in place, after one fixed-size picture that shows the
 * icon until items are chosen, then their thumbnails stacked with a count, so the chip keeps one
 * width as items come and go.
 */
export function ChipContent({
  label,
  icon: Icon,
  items,
}: {
  label: string;
  icon: LucideIcon;
  items: { key: string; label: string; src?: string; off?: boolean }[];
}) {
  const max = 3;
  return (
    <span className={chipClasses.chipContent}>
      <span className={chipClasses.stack}>
        {items.length ? (
          items.slice(0, max).map((item, index) => (
            <span
              key={item.key}
              className={chipClasses.thumb}
              data-off={item.off || undefined}
              title={item.label}
              style={{ zIndex: max - index, translate: `${index * 2}px 0` }}
            >
              {item.src ? (
                <Image src={item.src} alt={item.label} fallbackSrc="" />
              ) : (
                <Icon size={iconSizes.sm} aria-label={item.label} />
              )}
            </span>
          ))
        ) : (
          <Icon size={iconSizes.md} />
        )}
        {items.length > 1 && (
          <span className={chipClasses.count} aria-hidden>
            {items.length}
          </span>
        )}
      </span>
      {label}
    </span>
  );
}
