import { Alert, Button, Menu } from "@mantine/core";
import { useState } from "react";

import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { SettingGroup } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { DuplicatesDialog, useDuplicates } from "./DuplicatesDialog";
import { type LibraryEntry, useAllEntries } from "./entries";
import { DraftModelDialog } from "./ModelDialogs";
import { profileSpec } from "./ModelFields";
import { RowFlags, UncensoredFlag, versionColumn } from "./RecordSection";
import { useRecords } from "./useRecords";

/**
 * Legacy ComfyUI profiles the import kept. Each can draft a Radiance model record; its graph stays
 * as data. Shown only while any remain.
 */
export function ProfilesGroup() {
  const profiles = useAllEntries("profiles");
  const duplicates = useDuplicates("profiles", profiles.items.length > 1);
  const [merging, setMerging] = useState(false);
  const [drafting, setDrafting] = useState<LibraryEntry | null>(null);
  const records = useRecords(profileSpec, {
    canEdit: true,
    ids: profiles.items.map(({ id }) => id),
  });
  if (!profiles.items.length && !profiles.error) return null;
  const name = (entry: LibraryEntry) => entry.name || entry.id;
  return (
    <SettingGroup
      title="Legacy Profiles"
      toolbar={
        duplicates.length > 0 && (
          <Button size="compact-sm" variant="default" onClick={() => setMerging(true)}>
            Duplicates
          </Button>
        )
      }
    >
      {profiles.error ? (
        <Alert color="red">{profiles.error.message}</Alert>
      ) : (
        <DataTable
          label="Legacy Profiles"
          pageSize={40}
          rows={profiles.items.map((entry) => ({ entry, saved: true }))}
          rowKey={({ entry }) => entry.id}
          rowName={({ entry }) => name(entry)}
          loading={profiles.isPending && "Loading Legacy Profiles"}
          initialSort={{ key: "name", descending: false }}
          empty="No legacy profiles."
          columns={[
            {
              key: "name",
              header: "Name",
              main: true,
              sortValue: ({ entry }) => name(entry),
              cell: (row) => (
                <TableRecord
                  name={name(row.entry)}
                  flags={
                    <RowFlags row={row}>{row.entry.uncensored && <UncensoredFlag />}</RowFlags>
                  }
                  openLabel={`Edit ${name(row.entry)}`}
                  onOpen={() => records.open(row)}
                />
              ),
            },
            versionColumn,
          ]}
          rowActions={(row) =>
            records.menu(
              row,
              <Menu.Item
                leftSection={<icons.profile size={16} />}
                onClick={() => setDrafting(row.entry)}
              >
                Draft Model…
              </Menu.Item>,
            )
          }
        />
      )}
      {records.dialogs}
      {drafting && <DraftModelDialog profile={drafting} close={() => setDrafting(null)} />}
      {merging && <DuplicatesDialog kind="profiles" close={() => setMerging(false)} />}
    </SettingGroup>
  );
}
