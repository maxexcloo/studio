import {
  ActionIcon,
  Anchor,
  Box,
  Checkbox,
  Group,
  Menu,
  Pagination,
  Stack,
  Table,
  Text,
  Tooltip,
  UnstyledButton,
  VisuallyHidden,
} from "@mantine/core";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { menuWidth } from "../theme";
import { EmptyState } from "./EmptyState";
import { icons } from "./icons";
import { LoadingState } from "./LoadingState";
import { NameWithFlags } from "./NameWithFlags";
import { PopupTooltip } from "./PopupTooltip";
import { PreviewList } from "./PreviewList";
import { selectable } from "./selectable";
import { SelectAll } from "./SelectAll";
import { usePhone } from "./usePhone";

import classes from "./DataTable.module.css";

interface DataColumn<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Makes the header sort the rows by this value; missing values sort last. */
  sortValue?: (row: T) => string | number | undefined;
  /**
   * Hides the column on phones; put what it shows in the main cell there instead. Phones fold the
   * other secondary columns (those without it) into the main cell themselves.
   */
  hideOnPhone?: boolean;
  /**
   * Lets a secondary column's long text wrap. Beside a main column the others size to their
   * content on one line, so counts, dates and statuses never break.
   */
  wrap?: boolean;
  width?: number;
  /** The column that takes the free width and wraps its text. */
  main?: boolean;
}
type Sort = { key: string; descending: boolean };
type SearchText<T> = (row: T) => (string | number | undefined | null | false)[];

export function filterTableRows<T>(rows: T[], query: string, searchText?: SearchText<T>) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length && searchText
    ? rows.filter((row) => {
        const text = searchText(row).filter(Boolean).join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : rows;
}

/** Natural name order for every name sort: case, accents and punctuation aside, numbers by value. */
export const compareNames = new Intl.Collator(undefined, {
  ignorePunctuation: true,
  numeric: true,
  sensitivity: "base",
}).compare;

/** A filename's underscores and dots offer line breaks, so it wraps between its words. */
const softBreaks = (name: ReactNode) =>
  typeof name === "string"
    ? name
        .split(/(?<=[_.])/)
        .flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]))
    : name;

/**
 * A record's name, any `flags` after it and its detail in its table's main cell; with `onOpen` the
 * name opens the record (its row menu's first action, named by `openLabel`) and shows any
 * `tooltip` on hover or focus. Flags sit outside the name's link.
 */
export function TableRecord({
  name,
  flags,
  detail,
  onOpen,
  openLabel,
  tooltip,
}: {
  name: ReactNode;
  flags?: ReactNode;
  detail?: ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  tooltip?: ReactNode;
}) {
  const title = onOpen ? (
    <Tooltip
      label={tooltip}
      // Undefined keeps the theme's touch default.
      disabled={tooltip ? undefined : true}
      events={{ hover: true, focus: true, touch: false }}
    >
      <Anchor
        component="button"
        type="button"
        size="sm"
        fw={500}
        maw="100%"
        ta="start"
        className={classes.recordText}
        aria-label={openLabel}
        onClick={onOpen}
      >
        {softBreaks(name)}
      </Anchor>
    </Tooltip>
  ) : (
    <Text size="sm" fw={500} className={classes.recordText}>
      {softBreaks(name)}
    </Text>
  );
  return (
    <>
      <NameWithFlags name={title} flags={flags} />
      {detail && (
        <Text size="xs" c="dimmed" className={classes.recordText}>
          {detail}
        </Text>
      )}
    </>
  );
}

function compare(a: string | number | undefined, b: string | number | undefined) {
  if (a === undefined || a === "") return b === undefined || b === "" ? 0 : 1;
  if (b === undefined || b === "") return -1;
  return typeof a === "number" && typeof b === "number" ? a - b : compareNames(`${a}`, `${b}`);
}

/**
 * Every list of records renders through this one Mantine table: sortable headers, the section's
 * text query, one empty line, a loading state and a row actions menu. Rows are named by `rowName`
 * for their accessible label and the actions trigger. Without `initialSort` rows keep the order
 * they arrive in, which matters for queues and histories. Phones keep the main column and the
 * actions, with the other columns' cells under the main cell's content (frontend/AGENTS.md › Theme & Layout).
 * Editable grids (`minWidth`) keep theirs and scroll.
 */
export function DataTable<T>({
  label,
  rows,
  rowKey,
  rowName,
  columns,
  rowActions,
  selection,
  query = "",
  searchText,
  initialSort,
  empty,
  compact = false,
  loading,
  minWidth,
  pageSize,
}: {
  label: string;
  rows: T[];
  rowKey: (row: T) => string;
  rowName: (row: T) => string;
  columns: DataColumn<T>[];
  /** Menu items for the row, or null when it has none. */
  rowActions?: (row: T) => ReactNode;
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (keys: string[], checked: boolean) => void;
    disabled?: boolean;
  };
  query?: string;
  /** The text the query matches; every word of the query must appear. */
  searchText?: SearchText<T>;
  initialSort?: Sort;
  /** Shown when there are no rows; a query that hides every row shows "No matches." */
  empty: ReactNode;
  /** Keeps the empty line to its own height, for a section that holds several lists. */
  compact?: boolean;
  /** The loading label while the rows are fetched. */
  loading?: string | false;
  /** For editable grids that cannot drop columns: scroll sideways below this width. */
  minWidth?: number;
  pageSize?: number;
}) {
  const [sortOverride, setSort] = useState<Sort>();
  const sort = sortOverride ?? initialSort;
  const [page, setPage] = useState(1);
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setPage(1);
  }
  const phone = usePhone();
  const hasMain = columns.some((column) => column.main);
  const fold = phone && !minWidth && hasMain;
  const folded = fold ? columns.filter((column) => !column.main && !column.hideOnPhone) : [];
  const shown = columns.filter(
    (column) => !folded.includes(column) && !(phone && column.hideOnPhone),
  );
  if (loading) return <LoadingState fill={compact} view={!compact} label={loading} />;
  const matching = filterTableRows(rows, query, searchText);
  if (!matching.length) {
    const line = rows.length ? "No matches." : empty;
    return typeof line === "string" ? <EmptyState fill={compact}>{line}</EmptyState> : line;
  }
  const sortValue = columns.find((column) => column.key === sort?.key)?.sortValue;
  const sorted =
    sort && sortValue
      ? [...matching].sort((a, b) => {
          const order = compare(sortValue(a), sortValue(b));
          return sort.descending && order ? -order : order;
        })
      : matching;
  const pages = pageSize ? Math.ceil(sorted.length / pageSize) : 1;
  const currentPage = Math.min(page, pages);
  const visible = pageSize
    ? sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize)
    : sorted;
  const keys = selection ? matching.map(rowKey) : [];
  const allSelected = Boolean(selection && keys.every((key) => selection.selected.has(key)));
  const table = (
    <Table
      aria-label={label}
      verticalSpacing="xs"
      classNames={{ th: classes.cell, td: classes.cell }}
    >
      <Table.Thead>
        <Table.Tr>
          {selection && (
            <Table.Th w={1}>
              <SelectAll
                selected={
                  allSelected || (keys.some((key) => selection.selected.has(key)) && "mixed")
                }
                disabled={selection.disabled}
                onClick={() => selection.onChange(keys, !allSelected)}
              />
            </Table.Th>
          )}
          {shown.map((column) => {
            const active = sort?.key === column.key;
            const Icon = !active ? ChevronsUpDown : sort.descending ? ChevronDown : ChevronUp;
            return (
              <Table.Th
                key={column.key}
                w={column.width}
                className={classes.nowrap}
                aria-sort={
                  column.sortValue
                    ? active
                      ? sort.descending
                        ? "descending"
                        : "ascending"
                      : "none"
                    : undefined
                }
              >
                {column.sortValue ? (
                  <UnstyledButton
                    fw="inherit"
                    fz="inherit"
                    onClick={() => {
                      setPage(1);
                      setSort({ key: column.key, descending: active && !sort.descending });
                    }}
                  >
                    <Group gap={4} wrap="nowrap">
                      {column.header}
                      <Icon size={14} opacity={active ? 1 : 0.4} aria-hidden />
                    </Group>
                  </UnstyledButton>
                ) : (
                  column.header
                )}
              </Table.Th>
            );
          })}
          {rowActions && (
            <Table.Th w={44} ta="end">
              <VisuallyHidden>Actions</VisuallyHidden>
            </Table.Th>
          )}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {visible.map((row) => {
          const name = rowName(row);
          const actions = rowActions?.(row);
          const key = rowKey(row);
          const selected = selection?.selected.has(key) ?? false;
          return (
            <Table.Tr
              key={key}
              aria-label={name}
              {...(selection &&
                selectable(
                  selected,
                  () => selection.onChange([key], !selected),
                  selection.disabled,
                ))}
            >
              {selection && (
                <Table.Td>
                  <Checkbox
                    size="sm"
                    aria-label={`Select ${name}`}
                    checked={selected}
                    disabled={selection.disabled}
                    onChange={(event) => selection.onChange([key], event.currentTarget.checked)}
                  />
                </Table.Td>
              )}
              {shown.map((column) => (
                <Table.Td
                  key={column.key}
                  className={hasMain && !column.main && !column.wrap ? classes.nowrap : undefined}
                  maw={column.main ? 0 : undefined}
                  w={column.main ? "100%" : undefined}
                >
                  {column.cell(row)}
                  {column.main && folded.length > 0 && (
                    <Group gap="xs" mt={4} align="baseline">
                      {folded.map((other) => {
                        const content = other.cell(row);
                        return (
                          content && (
                            <Box key={other.key} miw={0} maw="100%" className={classes.recordText}>
                              {content}
                            </Box>
                          )
                        );
                      })}
                    </Group>
                  )}
                </Table.Td>
              ))}
              {rowActions && (
                <Table.Td ta="end">
                  {actions && (
                    <Menu position="bottom-end" width={menuWidth}>
                      <PopupTooltip label="Actions">
                        <Menu.Target>
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            aria-label={`Actions for ${name}`}
                          >
                            <icons.more size={18} />
                          </ActionIcon>
                        </Menu.Target>
                      </PopupTooltip>
                      <Menu.Dropdown>{actions}</Menu.Dropdown>
                    </Menu>
                  )}
                </Table.Td>
              )}
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
  const content = minWidth ? (
    <Table.ScrollContainer minWidth={minWidth}>{table}</Table.ScrollContainer>
  ) : (
    table
  );
  return pages > 1 ? (
    <Stack gap="sm">
      {content}
      <Pagination
        aria-label={`${label} Pages`}
        total={pages}
        value={currentPage}
        onChange={setPage}
        size="sm"
        siblings={phone ? 0 : 1}
      />
    </Stack>
  ) : (
    content
  );
}

/** Keeps recent history compact and expands the same table in place. */
export function HistoryTable<T>({ rows, ...table }: Parameters<typeof DataTable<T>>[0]) {
  return <PreviewList items={rows}>{(shown) => <DataTable {...table} rows={shown} />}</PreviewList>;
}
