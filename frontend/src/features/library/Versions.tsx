import { Alert, Badge, Button, Menu, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { type LibraryEntryVersion, libraryQueries } from "studio-web/library";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import type { LibraryEntry } from "./entries";

/**
 * A versioned record's title with its version after it, small and dimmed (v5), left out of the
 * accessible name.
 */
export function VersionTitle({ title, version }: { title: string; version?: number | null }) {
  return (
    <>
      {title}{" "}
      {version ? (
        <Text span size="xs" fw={400} c="dimmed" aria-hidden>
          · v{version}
        </Text>
      ) : null}
    </>
  );
}

/**
 * A record's saved versions, newest first with the current one marked. Restore… hands the chosen
 * version to `onRestore`, which opens the record's editor on it as an unsaved change.
 */
export function VersionsDialog({
  entry,
  onRestore,
  close,
}: {
  entry: LibraryEntry;
  onRestore: (version: LibraryEntryVersion) => void;
  close: () => void;
}) {
  const id = useId();
  const versions = useQuery({ ...libraryQueries.versions(entry.kind, entry.id), gcTime: 0 });
  return (
    <PhoneModal
      opened
      id={id}
      onClose={closeWhenTop(id, close)}
      title={<VersionTitle title={`${entry.name || entry.id} Versions`} version={entry.version} />}
    >
      {versions.error && <Alert color="red">{versions.error.message}</Alert>}
      <DataTable
        label="Versions"
        preview
        rows={versions.data?.versions ?? []}
        rowKey={({ version }) => String(version)}
        rowName={({ version }) => `Version ${version}`}
        loading={versions.isPending && "Loading Versions"}
        empty="No versions."
        initialSort={{ key: "version", descending: true }}
        columns={[
          {
            key: "version",
            header: "Version",
            sortValue: ({ version }) => version,
            cell: ({ version }) => (
              <NameWithFlags
                name={
                  <Text size="sm" span>
                    v{version}
                  </Text>
                }
                flags={version === entry.version && <Badge color="gray">Current</Badge>}
              />
            ),
          },
          {
            key: "saved",
            header: "Saved",
            main: true,
            sortValue: ({ savedAt }) => savedAt,
            cell: ({ savedAt }) => (
              <Text size="sm" c="dimmed">
                {formatDateTime(savedAt)}
              </Text>
            ),
          },
          {
            key: "name",
            header: "Name",
            sortValue: ({ name }) => name,
            cell: ({ name }) => <Text size="sm">{name}</Text>,
          },
          {
            key: "by",
            header: "Saved By",
            sortValue: ({ savedBy }) => savedBy,
            cell: ({ savedBy }) => <Text size="sm">{savedBy}</Text>,
          },
        ]}
        rowActions={(version) =>
          version.version === entry.version ? undefined : (
            <Menu.Item
              leftSection={<icons.reset size={16} />}
              onClick={() => {
                close();
                onRestore(version);
              }}
            >
              Restore…
            </Menu.Item>
          )
        }
      />
      <DialogFooter>
        <Button onClick={close}>Done</Button>
      </DialogFooter>
    </PhoneModal>
  );
}
