import { Alert, Badge, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { compareNames } from "../../ui/compareNames";
import { DataTable } from "../../ui/DataTable";
import { formatDate, formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { AiFlag } from "../../ui/NameWithFlags";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { TableRecord } from "../../ui/TableRecord";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import type { Row } from "./useRecords";

type Column = Parameters<typeof DataTable<Row>>[0]["columns"][number];
type Filter = Parameters<typeof useListFilters<Row>>[1][string];

/** A record's flags after its name: AI for a pending draft, then any the kind adds. */
export function RowFlags({ row, children }: { row: Row; children?: ReactNode }) {
  const flags = [row.draft && <AiFlag key="ai" />, children].filter(Boolean);
  return flags.length ? <>{flags}</> : null;
}

/** The dimmed secondary text phones fold under a row's name. */
export function Secondary({ children, wrap = false }: { children: ReactNode; wrap?: boolean }) {
  const phone = usePhone();
  return (
    <Text
      size={phone ? "xs" : "sm"}
      c={phone ? "dimmed" : undefined}
      style={wrap ? undefined : { whiteSpace: "nowrap" }}
    >
      {children}
    </Text>
  );
}

export const versionColumn: Column = {
  key: "version",
  header: "Version",
  sortValue: ({ entry }) => entry.version,
  // A draft of a new record reads Draft; an uncatalogued one has no version yet.
  cell: ({ entry, draft, saved }) => (
    <Text size="xs" c="dimmed">
      {saved ? `v${entry.version}` : draft ? "Draft" : ""}
    </Text>
  ),
};

export const updatedColumn: Column = {
  key: "updated",
  header: "Updated",
  sortValue: ({ entry }) => entry.savedAt,
  cell: ({ entry }) =>
    entry.savedAt ? (
      <Secondary>
        <span title={formatDateTime(entry.savedAt)}>{formatDate(entry.savedAt)}</span>
      </Secondary>
    ) : null,
};

/**
 * A Library section listing records in a table under its toolbar: search, filters, any `actions`,
 * then New <noun> where the account may create one. The name opens the record.
 */
export function RecordSection({
  heading,
  label,
  noun,
  rows,
  loading,
  error,
  columns = [],
  filters = {},
  flags,
  detail,
  searchText = () => [],
  initialSort = { key: "name", descending: false },
  actions,
  above,
  onCreate,
  onOpen,
  menu,
  empty,
  views,
}: {
  heading: ReactNode;
  label: string;
  noun: string;
  rows: Row[];
  loading: boolean;
  error: Error | null;
  /** Columns beside Name, in order; Name comes first unless one sorts before it (`before`). */
  columns?: (Column & { before?: boolean })[];
  filters?: Record<string, Filter>;
  flags?: (row: Row) => ReactNode;
  detail?: (row: Row) => ReactNode;
  searchText?: (row: Row) => (string | undefined)[];
  initialSort?: { key: string; descending: boolean };
  actions?: ReactNode;
  above?: ReactNode;
  onCreate?: () => void;
  onOpen: (row: Row) => void;
  menu: (row: Row) => ReactNode;
  empty?: ReactNode;
  /** A view selector before search, such as LoRAs' Installed, Available and Outdated. */
  views?: {
    data: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
  };
}) {
  const [query, setQuery] = useState("");
  const { rows: filtered, toolbar } = useListFilters(rows, filters);
  const name = (row: Row) => row.entry.name || row.entry.id;
  const main: Column = {
    key: "name",
    header: "Name",
    main: true,
    sortValue: name,
    cell: (row) => (
      <TableRecord
        name={name(row)}
        flags={<RowFlags row={row}>{flags?.(row)}</RowFlags>}
        openLabel={`Edit ${name(row)}`}
        onOpen={() => onOpen(row)}
        detail={detail?.(row)}
      />
    ),
  };
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label={label}
          views={views?.data}
          view={views?.value}
          onViewChange={views?.onChange}
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <>
              {actions}
              {onCreate && (
                <ToolbarAction label={`New ${noun}`} icon={icons.add} onClick={onCreate} />
              )}
            </>
          }
        />
      </SectionHeader>
      {above}
      {error ? (
        <Alert color="red">{error.message}</Alert>
      ) : (
        <DataTable
          label={label}
          pageSize={40}
          rows={[...filtered].sort((a, b) => compareNames(name(a), name(b)))}
          rowKey={(row) => `${row.entry.kind}:${row.entry.id}`}
          rowName={name}
          loading={loading && `Loading ${label}`}
          query={query}
          searchText={(row) => [
            row.entry.name,
            row.entry.id,
            row.entry.description,
            ...searchText(row),
          ]}
          initialSort={initialSort}
          // Sentence case keeps an acronym: No models., No LoRAs.
          empty={empty ?? `No ${label.replace(/\b[A-Z][a-z]+\b/g, (word) => word.toLowerCase())}.`}
          columns={[
            ...columns.filter((column) => column.before),
            main,
            ...columns.filter((column) => !column.before),
          ]}
          rowActions={menu}
        />
      )}
    </Stack>
  );
}

/** A red badge for a record the account may see only with uncensored models allowed. */
export const UncensoredFlag = () => <Badge color="orange">Uncensored</Badge>;
