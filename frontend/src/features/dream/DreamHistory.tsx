import { Alert, Anchor, ScrollArea, Text } from "@mantine/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { dreamViews } from "studio-web/dream";

import { DataTable } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { viewerPath } from "../gallery/viewerLink";
import { type DreamKind, choiceLabels } from "./cards";
import { LoadMore } from "./ResultGrid";
import { historyResults } from "./results";

/** Every Dream decision kept, imported ones included, newest first, a page at a time. */
export function DreamHistory({ kind }: { kind: DreamKind }) {
  const history = useInfiniteQuery(dreamViews.history(kind));
  if (history.isError && !history.data)
    return (
      <Alert color="red" title="Couldn't Load History">
        {history.error.message}
      </Alert>
    );
  const rows =
    history.data?.pages.flatMap((page) =>
      (page.history ?? []).flatMap((entry) => historyResults(entry.source, entry.record)),
    ) ?? [];
  return (
    <ScrollArea flex={1} mih={0}>
      <Text size="xs" c="dimmed" mb="sm">
        Dream's decisions, newest first.
      </Text>
      <DataTable
        label="Dream History"
        rows={rows}
        rowKey={(row) => row.key}
        rowName={(row) => row.title}
        loading={history.isPending && "Loading History"}
        empty="No decisions yet."
        columns={[
          {
            key: "choice",
            header: "Verdict",
            cell: (row) => (
              <Text size="sm" style={{ whiteSpace: "nowrap" }}>
                {(row.choice && choiceLabels[row.choice]) ?? row.choice ?? ""}
              </Text>
            ),
          },
          {
            key: "result",
            header: "Result",
            main: true,
            cell: (row) => (
              <Anchor
                component={Link}
                to={viewerPath({ id: String(row.media), type: row.kind })}
                size="sm"
                truncate
                display="block"
              >
                {row.title}
              </Anchor>
            ),
          },
          {
            key: "at",
            header: "Time",
            cell: (row) => (
              <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                {row.at ? formatDateTime(row.at) : ""}
              </Text>
            ),
          },
        ]}
      />
      <LoadMore paging={history} />
    </ScrollArea>
  );
}
