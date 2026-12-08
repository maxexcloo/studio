import { Badge, Menu, Stack, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { StudioError, api } from "studio-web";
import {
  type AgentDownload,
  type AgentListing,
  libraryKeys,
  libraryQueries,
  withDownload,
} from "studio-web/library";

import { formatBytes } from "../../ui/bytes";
import { DataTable } from "../../ui/DataTable";
import { formatDate } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { TableRecord } from "../../ui/TableRecord";
import { useListFilters } from "../../ui/useListFilters";
import { useFamilyLabel } from "../generation/composer/models";
import { AddFileDialog, folders } from "./AddFileDialog";
import { useFileActions } from "./FileActions";

/** A file beside Radiance, or a download that hasn't become one: queued, running, failed or stopped. */
type Row = {
  key: string;
  directory: string;
  name: string;
  path: string;
  /** The SHA-256 a LoRA's metadata records, which Verify compares. */
  sha256?: string;
  size: number;
  when: number;
  /** A file's kind (LoRA, or the model's Image, Video or Chat) and family; downloads have neither. */
  type?: string;
  family?: string;
  download?: AgentDownload;
};

const typeLabels: Record<string, string> = {
  chat: "Chat",
  image: "Image",
  lora: "LoRA",
  video: "Video",
};

const states: Record<string, [label: string, color: string]> = {
  cancelled: ["Stopped", "gray"],
  downloading: ["Downloading", "yellow"],
  failed: ["Failed", "red"],
  queued: ["Queued", "yellow"],
};

function statusOf({ download }: Row): [string, string] {
  if (!download) return ["Installed", "green"];
  const [label, color] = states[download.state] ?? [download.state, "gray"];
  const share = download.total ? Math.floor((download.received / download.total) * 100) : 0;
  return [download.state === "downloading" && share ? `${label} ${share}%` : label, color];
}

const sha256Of = (metadata: unknown) => {
  const sha256 = (metadata as { sha256?: unknown } | undefined)?.sha256;
  return typeof sha256 === "string" ? sha256.toLowerCase() : undefined;
};

/** Free space per disk, once for folders that share one. */
function diskSpace(listing: AgentListing) {
  const disks = listing.disks ?? [];
  const shared = disks.every(
    (disk) => disk.total === disks[0]?.total && disk.free === disks[0]?.free,
  );
  return (shared ? disks.slice(0, 1) : disks)
    .map(
      (disk) =>
        `${shared ? "" : `${folders[disk.directory] ?? disk.directory}: `}${formatBytes(disk.free)} free of ${formatBytes(disk.total)}`,
    )
    .join(" · ");
}

function rowsOf(listing: AgentListing): Row[] {
  return [
    ...(listing.downloads ?? [])
      .filter((download) => download.state !== "done")
      .map((download) => ({
        key: download.id,
        directory: download.directory,
        name: download.name,
        path: download.path,
        size: download.total ?? download.received,
        when: download.started,
        download,
      })),
    ...(listing.files ?? []).map((file) => ({
      key: `${file.directory}/${file.name}`,
      directory: file.directory,
      name: file.name,
      path: file.path,
      sha256: sha256Of(file.metadata),
      size: file.size,
      when: file.modified,
      type: file.type && (typeLabels[file.type] ?? file.type),
      family: file.family,
    })),
  ];
}

/**
 * Library › Files: the model and LoRA files studio-agent keeps beside Radiance, and its downloads.
 * Download events keep the list current.
 */
export function FilesSection({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const familyLabel = useFamilyLabel();
  const familyOf = (row: Row) => row.family && familyLabel(row.family);
  const listing = useQuery(libraryQueries.files());
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const fileActions = useFileActions();
  const started = (download: AgentDownload) =>
    client.setQueryData(libraryKeys.files, (data: AgentListing | undefined) =>
      withDownload(data, download),
    );
  const act = useMutation({
    mutationFn: ({ row, action }: { row: Row; action: "clear" | "retry" }) => {
      const { download } = row;
      if (action === "retry" && download)
        return api
          .request("POST /api/plugins/library/files", {
            body: { directory: download.directory, name: download.name, url: download.url },
          })
          .then(started);
      return api.request("DELETE /api/plugins/library/downloads/{id}", {
        params: { id: download!.id },
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: libraryKeys.files }),
  });
  const all = listing.data ? rowsOf(listing.data) : [];
  const { rows, toolbar } = useListFilters(all, {
    Family: familyOf,
    Folder: (row) => folders[row.directory] ?? row.directory,
    Status: (row) => statusOf(row)[0].replace(/ \d+%$/, ""),
    Type: (row) => row.type,
  });
  const unavailable = listing.error instanceof StudioError && listing.error.status === 503;
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Files"
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <ToolbarAction
              label="Add File"
              icon={icons.add}
              disabled={!listing.data}
              onClick={() => setAdding(true)}
            />
          }
        />
      </SectionHeader>
      {unavailable ? (
        <EmptyState>
          Managing model files needs studio-agent (agent in Settings › Configuration).
        </EmptyState>
      ) : listing.error ? (
        <LoadFailed error={listing.error}>Couldn't load Files.</LoadFailed>
      ) : (
        <DataTable
          label="Model Files"
          rows={rows}
          query={query}
          searchText={(row) => [row.name]}
          rowKey={(row) => row.key}
          rowName={(row) => row.name}
          loading={listing.isPending && "Loading Files"}
          initialSort={{ key: "name", descending: false }}
          empty="No files."
          columns={[
            {
              key: "type",
              header: "Type",
              sortValue: (row) => row.type,
              cell: (row) => row.type,
            },
            {
              key: "family",
              header: "Family",
              sortValue: familyOf,
              cell: familyOf,
            },
            {
              key: "name",
              header: "Name",
              main: true,
              sortValue: (row) => row.name,
              cell: (row) => <TableRecord name={row.name} detail={row.download?.error} />,
            },
            {
              key: "folder",
              header: "Folder",
              sortValue: (row) => folders[row.directory] ?? row.directory,
              cell: (row) => folders[row.directory] ?? row.directory,
            },
            {
              key: "size",
              header: "Size",
              sortValue: (row) => row.size,
              cell: (row) => (row.size ? formatBytes(row.size) : ""),
            },
            {
              key: "status",
              header: "Status",
              sortValue: (row) => statusOf(row)[0],
              cell: (row) => {
                const [label, color] = statusOf(row);
                return (
                  <Badge color={color} miw="max-content">
                    {label}
                  </Badge>
                );
              },
            },
            {
              key: "updated",
              header: "Updated",
              sortValue: (row) => row.when,
              cell: (row) => formatDate(row.when),
            },
          ]}
          rowActions={(row) =>
            !row.download ? (
              fileActions.menu(row)
            ) : ["queued", "downloading"].includes(row.download.state) ? (
              <Menu.Item
                leftSection={<icons.stop size={16} />}
                onClick={() => act.mutate({ row, action: "clear" })}
              >
                Stop
              </Menu.Item>
            ) : (
              <>
                <Menu.Item
                  leftSection={<icons.retry size={16} />}
                  onClick={() => act.mutate({ row, action: "retry" })}
                >
                  Retry
                </Menu.Item>
                <Menu.Item
                  leftSection={<icons.clear size={16} />}
                  onClick={() => act.mutate({ row, action: "clear" })}
                >
                  Clear
                </Menu.Item>
              </>
            )
          }
        />
      )}
      {listing.data?.disks?.length ? (
        <Text size="sm" c="dimmed">
          {diskSpace(listing.data)}
        </Text>
      ) : null}
      <AddFileDialog opened={adding} onClose={() => setAdding(false)} onStarted={started} />
      {fileActions.dialogs}
    </Stack>
  );
}
