import { Button, Switch } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { StoreUsageTotal, StudioResponse } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { plural } from "../../ui/plural";
import { SectionToolbar } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import { useSave } from "./useSave";

type UsageEvents = StudioResponse<"GET /api/admin/usage-events">;

const labels = {
  action: {
    "composer-submitted": "Composer Submission",
    "suggestion-picked": "Suggestion Selected",
    "suggestions-opened": "Suggestions Opened",
  },
  surface: {
    animate: "Animate",
    composer: "Composer",
    draft: "Draft Changes",
    dream: "Dream",
    iteration: "Result Iteration",
    viewer: "Result Actions",
  },
  outcome: {
    accepted: "Accepted",
    failed: "Failed",
    ready: "Ready",
    selected: "Selected",
    unavailable: "No Choices",
  },
  wait: {
    "under-1s": "Under 1 s",
    "1-to-5s": "1 to <5 s",
    "5-to-15s": "5 to <15 s",
    "15s-plus": "15 s or More",
    none: "—",
  },
} as const;
const label = (row: StoreUsageTotal, field: keyof typeof labels) =>
  (labels[field] as Record<string, string>)[row[field]] ?? row[field];

/**
 * Settings › Usage › Interface Usage: whether Studio collects interface actions, their combined
 * counts, then Clear in the Danger Zone.
 */
export function InterfaceUsage() {
  const client = useQueryClient();
  const phone = usePhone();
  const usage = useQuery(settingsQueries.usageEvents());
  const collect = useSave<UsageEvents, boolean>({
    queryKey: settingsKeys.usageEvents,
    run: (enabled) => api.request("PUT /api/admin/usage-events", { body: { enabled } }),
    apply: (data, enabled) => ({ ...data, enabled }),
  });
  const [confirming, setConfirming] = useState(false);
  const clear = useMutation({
    mutationFn: () => api.request("DELETE /api/admin/usage-events"),
    onSuccess: (answer) => {
      client.setQueryData(settingsKeys.usageEvents, answer);
      setConfirming(false);
    },
  });
  const { rows, toolbar } = useListFilters(usage.data?.totals ?? [], {
    Action: (row) => label(row, "action"),
    Outcome: (row) => label(row, "outcome"),
    Wait: (row) => (row.wait === "none" ? "No Wait Recorded" : label(row, "wait")),
    Where: (row) => label(row, "surface"),
  });
  const totals = usage.data?.totals ?? [];
  return (
    <>
      <SettingGroup
        title="Interface Usage"
        toolbar={<SectionToolbar label="Interface Usage" {...toolbar} />}
      >
        <SettingRow
          label="Collect Usage Statistics"
          description="Count interface actions, such as opening suggestions, without recording who acted."
        >
          <Switch
            aria-label="Collect Usage Statistics"
            checked={!!usage.data?.enabled}
            disabled={!usage.data}
            onChange={(event) => collect.mutate(event.currentTarget.checked)}
          />
        </SettingRow>
        <SettingRow
          label={`Last ${usage.data?.days ?? 30} Days`}
          description={
            !usage.data
              ? undefined
              : totals.length
                ? "Combined counts across Studio. Suggestion waits count openings that reached a result."
                : "No usage statistics yet."
          }
        />
        {totals.length > 0 && (
          <DataTable
            label="Interface Usage"
            compact
            preview
            rows={rows}
            rowKey={(row) => [row.action, row.surface, row.outcome, row.wait].join(":")}
            rowName={(row) =>
              (["action", "surface", "outcome", "wait"] as const)
                .map((field) => label(row, field))
                .join(", ")
            }
            empty="No usage statistics yet."
            columns={[
              { key: "action", header: "Action", main: true, cell: (row) => label(row, "action") },
              { key: "surface", header: "Where", cell: (row) => label(row, "surface") },
              { key: "outcome", header: "Outcome", cell: (row) => label(row, "outcome") },
              { key: "wait", header: "Wait", cell: (row) => label(row, "wait") },
              {
                key: "count",
                header: "Count",
                // Folded under the action on phones, a bare number needs its noun.
                cell: (row) => (phone ? plural(row.count, "time") : row.count.toLocaleString()),
              },
            ]}
          />
        )}
      </SettingGroup>
      <SettingGroup danger>
        <SettingRow
          label="Clear Usage Statistics"
          description="Delete every stored usage count and wait measurement."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            disabled={!totals.length}
            onClick={() => setConfirming(true)}
          >
            Clear
          </Button>
        </SettingRow>
      </SettingGroup>
      <ConfirmDialog
        opened={confirming}
        title="Clear Usage Statistics"
        action="Clear"
        pending={clear.isPending}
        onConfirm={() => clear.mutate()}
        onClose={() => setConfirming(false)}
      >
        Clear all recorded usage statistics?
      </ConfirmDialog>
    </>
  );
}
