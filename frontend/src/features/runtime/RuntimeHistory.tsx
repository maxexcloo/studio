import { Badge, Menu, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { RuntimeOperation, RuntimeStatus } from "../../../../shared/runtime";
import { HistoryTable } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { SettingGroup } from "../../ui/SettingRows";
import { runtimeStatusQuery } from "./placement";
import { LogDialog, LogText, PodLog, logTime, useRequester } from "./RuntimeLogs";

const operationColour = (status: RuntimeOperation["status"]) =>
  ({
    running: "blue",
    completed: "green",
    failed: "red",
    interrupted: "yellow",
  })[status];
const operationLabel = (status: RuntimeOperation["status"]) =>
  ({
    running: "Running",
    completed: "Completed",
    failed: "Failed",
    interrupted: "Interrupted",
  })[status];

/** A change's steps as timestamped lines, then how it ended once it has. */
function logText(entry: RuntimeOperation) {
  const time = (at: string) => logTime.format(new Date(at));
  return [
    ...entry.steps.map((step) => `${time(step.at)}  ${step.message}`),
    ...(entry.finishedAt ? [`${time(entry.finishedAt)}  ${entry.error || entry.progress}`] : []),
  ].join("\n");
}

type WorkloadLabel = (id: string) => string;

export const workloadLabel =
  (workloads: RuntimeStatus["workloads"]): WorkloadLabel =>
  (id) =>
    workloads.find((workload) => workload.id === id)?.label ?? id;

/** Workload ids as their names, "None" for none. */
export const workloadNames = (label: WorkloadLabel) => (ids: string[]) =>
  ids.length ? ids.map(label).join(", ") : "None";

/** What a change did, as "Before → After" or "Restart X". */
const changeLine = (label: WorkloadLabel) => {
  const names = workloadNames(label);
  return (entry: RuntimeOperation) =>
    entry.type === "restart"
      ? `Restart ${names(entry.start)}`
      : `${names(entry.before)} → ${names(entry.after ?? entry.target)}`;
};

/** A change's one-line summary: what it did, how it ended, who asked and when. */
const changeSummary = (
  entry: RuntimeOperation,
  change: (entry: RuntimeOperation) => string,
  who: (requestedBy: string) => string,
) =>
  `${change(entry)} · ${operationLabel(entry.status)} · ${who(entry.requestedBy)} · ${formatDateTime(entry.startedAt)}`;

/** A runtime change's log: its steps, then the pods of each workload it started. */
export function OperationLog({
  entry,
  label,
  onClose,
}: {
  entry?: RuntimeOperation;
  label: WorkloadLabel;
  onClose: () => void;
}) {
  const who = useRequester();
  const change = changeLine(label);
  const started = [...new Set([...(entry?.start ?? []), ...(entry?.after ?? [])])];
  return (
    <LogDialog
      title="Runtime Log"
      opened={Boolean(entry)}
      onClose={onClose}
      parts={
        entry
          ? [
              {
                value: "steps",
                label: "Steps",
                content: (
                  <Stack gap="sm">
                    <Text size="sm" c="dimmed">
                      {changeSummary(entry, change, who)}
                    </Text>
                    <LogText
                      text={logText(entry)}
                      empty="No steps recorded."
                      label="Change Steps"
                    />
                  </Stack>
                ),
              },
              ...started.map((id) => ({
                value: id,
                label: label(id),
                content: <PodLog path={`/api/runtime/workloads/${encodeURIComponent(id)}/logs`} />,
              })),
            ]
          : []
      }
    />
  );
}

/** A workload's log: Changes, the steps of every change that touched it; and its pods' tail. */
export function WorkloadLog({
  workload,
  history,
  label,
  onClose,
}: {
  workload?: { id: string; label: string };
  history: RuntimeOperation[];
  label: WorkloadLabel;
  onClose: () => void;
}) {
  const who = useRequester();
  const change = changeLine(label);
  const id = workload?.id ?? "";
  const changes = history
    .filter((entry) => entry.stop.includes(id) || entry.start.includes(id))
    .reverse()
    .map((entry) => `# ${changeSummary(entry, change, who)}\n${logText(entry)}`)
    .join("\n\n");
  return (
    <LogDialog
      title={`${workload?.label ?? ""} Log`}
      opened={Boolean(workload)}
      onClose={onClose}
      initial="pod"
      parts={[
        {
          value: "changes",
          label: "Changes",
          content: <LogText text={changes} empty="No changes recorded." label="Change Steps" />,
        },
        {
          value: "pod",
          label: "Pod",
          content: workload && (
            <PodLog path={`/api/runtime/workloads/${encodeURIComponent(id)}/logs`} />
          ),
        },
      ]}
    />
  );
}

/** Settings › Workers › History: the runtime changes, the latest three until Show All. */
export function RuntimeHistory() {
  const status = useQuery(runtimeStatusQuery).data;
  const [logId, setLogId] = useState("");
  const who = useRequester();
  if (!status?.history.length) return null;
  const { history } = status;
  const label = workloadLabel(status.workloads);
  const change = changeLine(label);
  return (
    <SettingGroup title="History">
      <HistoryTable
        label="Runtime Changes"
        rows={history}
        rowKey={(entry) => entry.id}
        rowName={change}
        empty="No changes."
        rowActions={(entry) => (
          <Menu.Item leftSection={<icons.log size={16} />} onClick={() => setLogId(entry.id)}>
            View Logs
          </Menu.Item>
        )}
        columns={[
          {
            key: "time",
            header: "Time",
            cell: (entry) => (
              <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                {formatDateTime(entry.startedAt)}
              </Text>
            ),
          },
          {
            key: "change",
            header: "Change",
            main: true,
            cell: (entry) => (
              <Text
                size="sm"
                truncate
                title={`${entry.error || entry.progress} · ${who(entry.requestedBy)}`}
              >
                {change(entry)}
                {entry.error
                  ? ` · ${entry.error}`
                  : // Studio's own changes say why.
                    entry.requestedBy.startsWith("automatic: ") &&
                    ` · ${entry.requestedBy.slice("automatic: ".length)}`}
              </Text>
            ),
          },
          {
            key: "result",
            header: "Result",
            cell: (entry) => (
              <Badge color={operationColour(entry.status)} miw="max-content">
                {operationLabel(entry.status)}
              </Badge>
            ),
          },
        ]}
      />
      <OperationLog
        entry={history.find((entry) => entry.id === logId)}
        label={label}
        onClose={() => setLogId("")}
      />
    </SettingGroup>
  );
}
