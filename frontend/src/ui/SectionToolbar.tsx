import { ActionIcon, Button, Group, Tooltip } from "@mantine/core";
import { ChevronDown, type LucideIcon, Search } from "lucide-react";
import {
  type AnimationEvent,
  type ComponentPropsWithRef,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { FilterPopover } from "./FilterChoices";
import { ScrollingSegments } from "./ScrollingSegments";
import { SearchInput } from "./SearchInput";
import { usePhone } from "./usePhone";
import { ViewMenu } from "./ViewMenu";

import classes from "./SectionToolbar.module.css";

/** A toolbar row's height, which a section heading without a toolbar keeps too. */
export const toolbarHeight = 44;

/** A section's heading (from `WorkspaceSections`) with its toolbar beside it. */
export function SectionHeader({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return (
    <div className={classes.header} data-section-header>
      {heading}
      <div>{children}</div>
    </div>
  );
}

/**
 * A section's create or primary action at the end of its toolbar: filled and labelled on desktop,
 * its icon alone on phones (with ▾ where it opens a menu), as the toolbar's other icons. It passes
 * other props on, so it can be a menu's target.
 */
export function ToolbarAction({
  label,
  icon: Icon,
  href,
  rightSection,
  variant,
  ...props
}: { label: string; icon: LucideIcon; href?: string } & Omit<
  ComponentPropsWithRef<typeof Button<"button">>,
  "children"
>) {
  const phone = usePhone();
  const renderLink =
    href && ((props: ComponentPropsWithRef<"a">) => <a {...props} href={href} download />);
  if (phone)
    return (
      <Tooltip label={label}>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={label}
          w={rightSection ? "auto" : undefined}
          px={rightSection ? 4 : undefined}
          renderRoot={renderLink || undefined}
          {...(props as ComponentPropsWithRef<typeof ActionIcon<"button">>)}
        >
          <Icon size={18} />
          {rightSection && <ChevronDown size={12} />}
        </ActionIcon>
      </Tooltip>
    );
  return (
    <Button
      size="compact-sm"
      leftSection={<Icon size={16} />}
      rightSection={rightSection}
      variant={variant}
      renderRoot={renderLink || undefined}
      {...props}
    >
      {label}
    </Button>
  );
}

/**
 * Library and Settings lists share one toolbar, on one line: segmented views (on phones a menu
 * named by the current view), then search (a field, or an icon when space is tight),
 * one filter popover, then the section's own `actions`, ending with the create action
 * (`ToolbarAction`). Escape leaves search, keeping the query, or closes the filters;
 * `data-mantine-stop-propagation` keeps that Escape from also closing the modal.
 */
export function SectionToolbar({
  label,
  views,
  view,
  onViewChange,
  query,
  onQueryChange,
  filters,
  filterCount = 0,
  onClearFilters,
  actions,
  searchName,
}: {
  label: string;
  views?: { value: string; label: string }[];
  view?: string;
  onViewChange?: (value: string) => void;
  query?: string;
  onQueryChange?: (value: string) => void;
  filters?: ReactNode;
  filterCount?: number;
  onClearFilters?: () => void;
  actions?: ReactNode;
  /** What search finds where it isn't the list itself, such as Creators. */
  searchName?: string;
}) {
  const phone = usePhone();
  const searchLabel = `Search ${searchName ?? label}`;
  const [searching, setSearching] = useState(false);
  // Only swapping the toolbar and its search fades, not a section's first or later reveal.
  const [swapped, setSwapped] = useState(false);
  const swap = (next: boolean) => {
    setSearching(next);
    setSwapped(true);
  };
  const enter = swapped ? classes.enter : undefined;
  const entered = (event: AnimationEvent) => {
    if (event.target === event.currentTarget) setSwapped(false);
  };
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (searching) input.current?.focus();
  }, [searching]);
  const close = () => {
    swap(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const search = (expanded: boolean) =>
    onQueryChange && (
      <SearchInput
        ref={input}
        aria-label={searchLabel}
        placeholder={searchName ? searchLabel : undefined}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onClear={() => onQueryChange("")}
        onClose={expanded ? close : undefined}
        data-mantine-stop-propagation
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (expanded) close();
          else event.currentTarget.blur();
        }}
        className={expanded ? classes.expandedSearch : classes.inlineSearch}
      />
    );
  const segments =
    views &&
    (phone ? (
      <ViewMenu
        label={`${label} View`}
        value={view ?? ""}
        groups={[views]}
        onChange={(value) => onViewChange?.(value)}
      />
    ) : (
      <ScrollingSegments
        aria-label={`${label} View`}
        radius="xl"
        data={views}
        value={view}
        onChange={onViewChange}
      />
    ));
  // A phone's open search takes the header's full width, under the description.
  if (searching && phone && onQueryChange)
    return (
      <Group
        className={`${enter ?? ""} ${classes.searching}`}
        gap="xs"
        mih={toolbarHeight}
        onAnimationEnd={entered}
      >
        {search(true)}
      </Group>
    );
  return (
    <Group
      className={enter}
      onAnimationEnd={entered}
      data-adaptive-search={phone && !views && onQueryChange ? "" : undefined}
      gap="xs"
      mih={toolbarHeight}
      wrap="nowrap"
      justify="flex-end"
    >
      {segments}
      <Group className={classes.controls} gap={4} wrap="nowrap">
        {(!phone || !views) && search(false)}
        {phone && onQueryChange && (
          <Tooltip label={searchLabel}>
            <ActionIcon
              className={classes.searchTrigger}
              ref={trigger}
              aria-label={searchLabel}
              variant={query ? "light" : "subtle"}
              color={query ? undefined : "gray"}
              onClick={() => swap(true)}
            >
              <Search size={18} />
            </ActionIcon>
          </Tooltip>
        )}
        {filters && (
          <FilterPopover label={`Filter ${label}`} count={filterCount} onClear={onClearFilters}>
            {filters}
          </FilterPopover>
        )}
        {actions && (
          <Group gap={phone ? 4 : "xs"} ml={phone ? 0 : "xs"} wrap="nowrap">
            {actions}
          </Group>
        )}
      </Group>
    </Group>
  );
}
