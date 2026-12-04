import { Alert, Button, Stack } from "@mantine/core";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import {
  type UsageTotal,
  usageDays,
  usageStatisticsSetting,
} from "../../../../shared/usage-statistics";
import { api } from "../../api";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { deploymentQuery, useDeploymentSetting } from "./deployment";
import { DeploymentFlagRow } from "./DeploymentFlagRow";

export const usageStatisticsQuery = queryOptions({
  queryKey: ["usage-statistics"],
  queryFn: () => api<{ totals: UsageTotal[] }>("/api/usage-statistics"),
});

const actions = {
  "composer-submitted": "Composer Submission",
  "suggestion-picked": "Suggestion Selected",
  "suggestions-opened": "Suggestions Opened",
};
const surfaces = {
  animate: "Animate",
  composer: "Composer",
  draft: "Draft Changes",
  dream: "Dream",
  iteration: "Result Iteration",
  viewer: "Result Actions",
};
const outcomes = {
  accepted: "Accepted",
  failed: "Failed",
  ready: "Ready",
  selected: "Selected",
  unavailable: "No Choices",
};
const waits = {
  "under-1s": "Under 1 s",
  "1-to-5s": "1 to <5 s",
  "5-to-15s": "5 to <15 s",
  "15s-plus": "15 s or More",
  none: "—",
};

export function UsageStatistics({ heading }: { heading: ReactNode }) {
  const statistics = useQuery(usageStatisticsQuery);
  const deployment = useQuery(deploymentQuery);
  const save = useDeploymentSetting();
  const flag = deployment.data?.catalogue.find(({ key }) => key === usageStatisticsSetting);
  return (
    <Stack gap="lg">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Usage Statistics"
          actions={
            <ToolbarAction
              label="Refresh"
              icon={icons.refresh}
              variant="default"
              disabled={statistics.isFetching}
              onClick={() => void statistics.refetch()}
            />
          }
        />
      </SectionHeader>
      <SettingGroup>
        {flag && (
          <DeploymentFlagRow
            flag={flag}
            onChange={(value) => save.mutate({ key: flag.key, value })}
          />
        )}
        <SettingRow
          label={`Last ${usageDays} Days`}
          description="Combined counts across Studio. Suggestion waits count openings that reached a result."
        />
      </SettingGroup>
      {statistics.isPending && <LoadingState label="Loading Usage Statistics" />}
      {statistics.error && <Alert color="red">{statistics.error.message}</Alert>}
      {statistics.data && (
        <DataTable
          label="Usage Statistics"
          rows={statistics.data.totals}
          rowKey={(row) => [row.action, row.surface, row.outcome, row.wait].join(":")}
          rowName={(row) =>
            `${actions[row.action]}, ${surfaces[row.surface]}, ${outcomes[row.outcome]}, ${waits[row.wait]}`
          }
          empty="No usage statistics yet."
          columns={[
            { key: "action", header: "Action", main: true, cell: (row) => actions[row.action] },
            { key: "surface", header: "Where", cell: (row) => surfaces[row.surface] },
            { key: "outcome", header: "Outcome", cell: (row) => outcomes[row.outcome] },
            { key: "wait", header: "Wait", cell: (row) => waits[row.wait] },
            { key: "count", header: "Count", cell: (row) => row.count.toLocaleString() },
          ]}
        />
      )}
      <SettingGroup danger>
        <ClearUsageStatistics />
      </SettingGroup>
    </Stack>
  );
}

function ClearUsageStatistics() {
  const client = useQueryClient();
  const statistics = useQuery(usageStatisticsQuery);
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api<{ totals: UsageTotal[] }>("/api/usage-statistics", { method: "DELETE" }),
    onSuccess: async (answer) => {
      await client.cancelQueries({ queryKey: usageStatisticsQuery.queryKey });
      client.setQueryData(usageStatisticsQuery.queryKey, answer);
      setConfirming(false);
    },
  });
  return (
    <SettingRow
      label="Clear Usage Statistics"
      description="Delete every stored usage count and wait measurement."
    >
      <Button
        size="compact-sm"
        color="red"
        variant="light"
        disabled={!statistics.data?.totals.length}
        onClick={() => setConfirming(true)}
      >
        Clear
      </Button>
      <ConfirmDialog
        opened={confirming}
        title="Clear Usage Statistics"
        action="Clear"
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onClose={() => setConfirming(false)}
      >
        Clear all recorded usage statistics?
      </ConfirmDialog>
    </SettingRow>
  );
}
