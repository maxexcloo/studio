import { Button, Menu } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { StoreAccountJob } from "studio-web/types";

import { iconSizes } from "../../theme";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { TableRecord } from "../../ui/TableRecord";
import { useMultiUser } from "../auth/AccountGate";
import { useModelName } from "../generation/composer/models";
import { jobReason, jobStatus } from "../shell/queueModel";

type Job = StoreAccountJob;
type Action = "clear" | "retry" | "stop";

const settled = (job: Job) => job.status === "failed" || job.status === "cancelled";
// Header order is A–Z; Retry All runs at once, the others confirm.
const actions: Record<
  Action,
  { label: string; icon: typeof icons.retry; applies: (job: Job) => boolean; confirm?: string }
> = {
  clear: {
    label: "Clear",
    icon: icons.clearFailed,
    applies: settled,
    confirm:
      "Studio takes every listed failed and cancelled item out of its account's queue. Their records stay.",
  },
  retry: { label: "Retry", icon: icons.retry, applies: (job) => settled(job) && job.retryable },
  stop: {
    label: "Stop",
    icon: icons.stop,
    applies: (job) => !settled(job) && job.status !== "cancelling",
    confirm:
      "Studio stops every listed unfinished item. Work Radiance has accepted stays until it confirms.",
  },
};

const title = (job: Job) => job.prompt?.trim() || `Untitled ${job.kind}`;

/**
 * Settings › Workers › Unfinished Items: every account's unfinished work, then its failed and
 * cancelled work, which an administrator stops, retries or clears.
 */
export function UnfinishedItems({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const multiUser = useMultiUser();
  const modelName = useModelName();
  const list = useQuery({ ...settingsQueries.jobs(), enabled: opened });
  const [confirming, setConfirming] = useState<{ action: Action; jobs: Job[] }>();
  const act = useMutation({
    mutationFn: ({ action, jobs }: { action: Action; jobs: Job[] }) =>
      api.request("POST /api/admin/jobs", {
        body: { action, ids: jobs.filter(actions[action].applies).map((job) => job.id) },
      }),
    onSuccess: (jobs) => {
      client.setQueryData(settingsKeys.jobs, jobs);
      setConfirming(undefined);
    },
  });
  const jobs = list.data ?? [];
  const run = (action: Action, chosen: Job[]) =>
    actions[action].confirm
      ? setConfirming({ action, jobs: chosen })
      : act.mutate({ action, jobs: chosen });
  return (
    <>
      <PhoneModal
        size="xl"
        title="Unfinished Items"
        opened={opened}
        onClose={closeWhenTop("unfinished-items", onClose)}
        headerActions={(Object.keys(actions) as Action[]).map(
          (action) =>
            jobs.some(actions[action].applies) && (
              <ToolbarAction
                key={action}
                label={`${actions[action].label} All`}
                icon={actions[action].icon}
                variant="subtle"
                color={action === "clear" ? "red" : "gray"}
                disabled={act.isPending}
                onClick={() => run(action, jobs)}
              />
            ),
        )}
      >
        <DataTable
          label="Unfinished Items"
          rows={jobs}
          rowKey={(job) => String(job.id)}
          rowName={title}
          loading={list.isPending && "Loading Unfinished Items"}
          empty={<EmptyState inline>No unfinished items.</EmptyState>}
          columns={[
            {
              key: "item",
              header: "Item",
              main: true,
              cell: (job) => (
                <TableRecord
                  name={title(job)}
                  detail={[multiUser && job.account, jobStatus(job, modelName), jobReason(job)]
                    .filter(Boolean)
                    .join(" · ")}
                />
              ),
            },
          ]}
          rowActions={(job) => {
            const offered = (["retry", "stop", "clear"] as const).filter((action) =>
              actions[action].applies(job),
            );
            return offered.length
              ? offered.map((action) => {
                  const { label, icon: Icon } = actions[action];
                  return (
                    <Menu.Item
                      key={action}
                      color={action === "clear" ? "red" : undefined}
                      leftSection={<Icon size={iconSizes.md} />}
                      onClick={() => act.mutate({ action, jobs: [job] })}
                    >
                      {label}
                    </Menu.Item>
                  );
                })
              : null;
          }}
        />
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </PhoneModal>
      <ConfirmDialog
        opened={!!confirming}
        title={confirming ? `${actions[confirming.action].label} All Unfinished Items` : ""}
        action={confirming ? `${actions[confirming.action].label} All` : ""}
        pending={act.isPending}
        onConfirm={() => confirming && act.mutate(confirming)}
        onClose={() => setConfirming(undefined)}
      >
        {confirming && actions[confirming.action].confirm}
      </ConfirmDialog>
    </>
  );
}
