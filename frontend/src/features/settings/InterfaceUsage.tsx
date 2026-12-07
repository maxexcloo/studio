import { Button } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { StoreUsageTotal } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { plural } from "../../ui/plural";
import { SectionToolbar } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";

const labels = {
  action: { "suggestion-picked": "Suggestion Selected" },
  surface: { animate: "Animate", composer: "Composer", viewer: "Result Actions" },
  outcome: { selected: "Selected" },
} as const;
const label = (row: StoreUsageTotal, field: keyof typeof labels) =>
  (labels[field] as Record<string, string>)[row[field]] ?? row[field];

/**
 * Settings › About › Interface Usage: combined counts of interface actions while Studio
 * collects them (Settings › Studio), then Clear in the Danger Zone.
 */
export function InterfaceUsage() {
  const client = useQueryClient();
  const phone = usePhone();
  const usage = useQuery(settingsQueries.usageEvents());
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
          label={`Last ${usage.data?.days ?? 30} Days`}
          description={
            !usage.data
              ? undefined
              : !usage.data.enabled
                ? "Studio isn't collecting these; turn it on in Settings › Studio."
                : totals.length
                  ? "Combined counts across Studio."
                  : "No usage statistics yet."
          }
        />
        {totals.length > 0 && (
          <DataTable
            label="Interface Usage"
            compact
            preview
            rows={rows}
            rowKey={(row) => [row.action, row.surface, row.outcome].join(":")}
            rowName={(row) =>
              (["action", "surface", "outcome"] as const)
                .map((field) => label(row, field))
                .join(", ")
            }
            empty="No usage statistics yet."
            columns={[
              { key: "action", header: "Action", main: true, cell: (row) => label(row, "action") },
              { key: "surface", header: "Where", cell: (row) => label(row, "surface") },
              { key: "outcome", header: "Outcome", cell: (row) => label(row, "outcome") },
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
        <SettingRow label="Clear Usage Statistics" description="Delete every stored usage count.">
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
