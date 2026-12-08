import { SegmentedControl, Select } from "@mantine/core";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queries, settingsKeys, settingsQueries } from "studio-web";
import type { StoreUsageRecord } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { usePhone } from "../../ui/usePhone";
import { useAccount, useMultiUser } from "../auth/AccountGate";
import { useModelName } from "../generation/composer/models";
import { InterfaceUsage } from "./InterfaceUsage";

type ModelUsage = Omit<StoreUsageRecord, "day">;
const periods = [7, 30, 90].map((days) => ({ value: String(days), label: `${days} Days` }));
const kinds: Record<string, string> = {
  "cloud.image": "Images",
  "cloud.video": "Videos",
  image: "Images",
  upscale: "Upscales",
  video: "Videos",
};

/** Per-day rows summed by model and kind. */
function byModel(rows: StoreUsageRecord[]): ModelUsage[] {
  const totals = new Map<string, ModelUsage>();
  for (const { day: _, ...row } of rows) {
    const key = `${row.kind}\n${row.model}`;
    const total = totals.get(key);
    if (!total) totals.set(key, { ...row });
    else
      for (const field of ["completed", "failed", "milliseconds", "outputs"] as const)
        total[field] += row[field];
  }
  return [...totals.values()];
}

/** "2 h 5 min", "4 min" or "12 s" of GPU time. */
function duration(milliseconds: number) {
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * Settings › About's usage statistics for administrators: what an account generated on each model
 * over a period, then the interface's action counts. Job events keep the generation counts current.
 */
export function UsageStatistics() {
  const client = useQueryClient();
  const self = useAccount().data?.id ?? 0;
  const multiUser = useMultiUser();
  const phone = usePhone();
  const modelName = useModelName();
  const accounts = useQuery({ ...queries.admin(), enabled: multiUser }).data?.accounts ?? [];
  const [owner, setOwner] = useState<number>();
  const [days, setDays] = useState(30);
  const usage = useQuery(settingsQueries.usage(owner ?? self, days));
  const refreshing =
    useIsFetching({ queryKey: settingsKeys.usage }) +
      useIsFetching({ queryKey: settingsKeys.usageEvents }) >
    0;
  const rows = byModel(usage.data ?? []);
  return (
    <>
      <SettingGroup
        title="Generation Usage"
        toolbar={
          <SectionToolbar
            label="Generation Usage"
            actions={
              <ToolbarAction
                label="Refresh"
                aria-label="Refresh Usage Statistics"
                icon={icons.refresh}
                variant="default"
                disabled={refreshing}
                onClick={() =>
                  [settingsKeys.usage, settingsKeys.usageEvents].forEach(
                    (queryKey) => void client.refetchQueries({ queryKey }),
                  )
                }
              />
            }
          />
        }
      >
        {multiUser && (
          <SettingRow wide label="Account">
            <Select
              aria-label="Account"
              allowDeselect={false}
              searchable={accounts.length > 8}
              data={accounts
                .map((account) => ({ value: String(account.id), label: account.name }))
                .sort((a, b) => compareNames(a.label, b.label))}
              value={String(owner ?? self)}
              onChange={(value) => value && setOwner(Number(value))}
            />
          </SettingRow>
        )}
        <SettingRow wide label="Period">
          <SegmentedControl
            aria-label="Period"
            fullWidth
            data={periods}
            value={String(days)}
            onChange={(value) => setDays(Number(value))}
          />
        </SettingRow>
        <DataTable
          label="Generation Usage"
          preview
          compact
          rows={rows}
          rowKey={(row) => `${row.kind}:${row.model}`}
          rowName={(row) => modelName(row.model)}
          loading={usage.isPending && "Loading Usage Statistics"}
          empty="Nothing generated in this period."
          initialSort={{ key: "outputs", descending: true }}
          columns={[
            {
              key: "model",
              header: "Model",
              main: true,
              sortValue: (row) => modelName(row.model),
              cell: (row) => (
                <TableRecord
                  name={modelName(row.model)}
                  detail={[
                    kinds[row.kind] ?? row.kind,
                    // Phones drop the count columns, so the detail names each count.
                    ...(phone
                      ? [
                          plural(row.outputs, "Result"),
                          `${row.failed.toLocaleString()} Failed`,
                          `${duration(row.milliseconds)} GPU`,
                        ]
                      : []),
                  ].join(" · ")}
                />
              ),
            },
            {
              key: "outputs",
              header: "Results",
              hideOnPhone: true,
              sortValue: (row) => row.outputs,
              cell: (row) => row.outputs.toLocaleString(),
            },
            {
              key: "failed",
              header: "Failed",
              hideOnPhone: true,
              sortValue: (row) => row.failed,
              cell: (row) => row.failed.toLocaleString(),
            },
            {
              key: "time",
              header: "GPU Time",
              hideOnPhone: true,
              sortValue: (row) => row.milliseconds,
              cell: (row) => duration(row.milliseconds),
            },
          ]}
        />
      </SettingGroup>
      <InterfaceUsage />
    </>
  );
}
