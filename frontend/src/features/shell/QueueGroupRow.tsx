import { ActionIcon, Collapse, Group, Menu, Stack, Text, UnstyledButton } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { StoreJob } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useModelName } from "../generation/composer/models";
import {
  type QueueEntry,
  groupSummary,
  isActive,
  isFailed,
  isWaiting,
  jobReason,
  jobStatus,
} from "./queueModel";
import { RowButton, RowLead, kindIcon } from "./QueueParts";
import type { QueueRowDrag } from "./SortableQueue";
import type { QueueControls } from "./useQueueControls";

import classes from "./Queue.module.css";

const stops = {
  cancel: {
    title: "Stop Run",
    action: "Stop",
    text: "Cancel waiting generations and stop running generations in this run.",
  },
  "cancel-waiting": {
    title: "Cancel Waiting",
    action: "Cancel Waiting",
    text: "Cancel the waiting generations in this run. Running generations will finish.",
  },
} as const;

/**
 * The jobs submitted together: their title and counts, the leading job's status, its ⋯ menu to
 * pause or stop them, Retry Failed and Clear Failed once only failures remain, and its jobs below
 * once opened. Dream's rows have no group of their own; Dream pauses itself.
 */
export function QueueGroupRow({
  entry,
  held,
  controls,
  row,
  drag,
  sortable,
  fixed,
}: {
  entry: QueueEntry;
  held: boolean;
  controls: QueueControls;
  row: (job: StoreJob) => ReactNode;
  drag?: QueueRowDrag;
  sortable?: boolean;
  fixed?: boolean;
}) {
  const modelName = useModelName();
  const [opened, setOpened] = useState(false);
  const [confirming, setConfirming] = useState<keyof typeof stops>();
  const jobsId = useId();
  const { jobs, group } = entry;
  const waiting = jobs.some(isWaiting);
  const active = jobs.some(isActive);
  const unfinished = waiting || active;
  const failed = jobs.filter(isFailed);
  const lead = jobs.find(isActive) ?? jobs.find(isWaiting);
  const reason = lead && jobReason(lead, held);
  const busy =
    controls.holdGroup.isPending || controls.stopGroup.isPending || controls.retryGroup.isPending;
  const retryButton = group !== undefined && failed.some((job) => job.retryable) && (
    <RowButton
      label="Retry Failed"
      icon={icons.retry}
      disabled={busy}
      onClick={() => controls.retryGroup.mutate(group)}
    />
  );
  return (
    <div ref={drag?.elementRef} className={classes.row}>
      <Group wrap="nowrap" gap="sm" py="xs">
        <RowLead
          sortable={sortable}
          fixed={fixed}
          drag={drag}
          icon={kindIcon(jobs[0], !unfinished)}
          alert={!unfinished}
        />
        <UnstyledButton
          className={classes.toggle}
          aria-expanded={opened}
          aria-controls={jobsId}
          onClick={() => setOpened((open) => !open)}
        >
          <Group wrap="nowrap" gap="sm">
            <Stack gap={2} flex={1} miw={0}>
              <Text size="sm" lineClamp={2}>
                {entry.title}
              </Text>
              <Text size="xs" c="dimmed" lineClamp={1}>
                {groupSummary(jobs, held, entry.done)}
              </Text>
              {lead && (
                <Text size="xs" c="dimmed" lineClamp={2}>
                  {jobStatus(lead, modelName)}
                </Text>
              )}
              {reason && (
                <Text size="xs" c="dimmed" lineClamp={2} title={reason}>
                  {reason}
                </Text>
              )}
            </Stack>
            <ChevronDown
              size={16}
              aria-hidden
              className={classes.chevron}
              data-opened={opened || undefined}
            />
          </Group>
        </UnstyledButton>
        {group !== undefined && (unfinished || held) && (
          <Menu position="bottom-end">
            <PopupTooltip label="Run Actions">
              <Menu.Target>
                <ActionIcon aria-label="Run Actions" variant="subtle" color="gray" disabled={busy}>
                  <icons.more size={16} />
                </ActionIcon>
              </Menu.Target>
            </PopupTooltip>
            <Menu.Dropdown>
              {(waiting || held) && (
                <Menu.Item
                  leftSection={held ? <icons.resume size={16} /> : <icons.pause size={16} />}
                  onClick={() => controls.holdGroup.mutate({ id: group, held: !held })}
                >
                  {held ? "Resume" : "Pause"}
                </Menu.Item>
              )}
              {(waiting || held) && unfinished && <Menu.Divider />}
              {waiting && active && (
                <Menu.Item
                  color="red"
                  leftSection={<icons.cancelWaiting size={16} />}
                  onClick={() => setConfirming("cancel-waiting")}
                >
                  Cancel Waiting
                </Menu.Item>
              )}
              {unfinished && (
                <Menu.Item
                  color="red"
                  leftSection={<icons.stop size={16} />}
                  onClick={() => setConfirming("cancel")}
                >
                  Stop Run
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        )}
        {!unfinished && failed.length > 0 && (
          <>
            {retryButton}
            {group !== undefined && !opened && (
              <RowButton
                label="Clear Failed"
                icon={icons.clearFailed}
                disabled={controls.clearGroup.isPending}
                onClick={() => controls.clearGroup.mutate(group)}
              />
            )}
          </>
        )}
      </Group>
      {group !== undefined && (
        <ConfirmDialog
          opened={confirming !== undefined}
          title={confirming ? stops[confirming].title : ""}
          action={confirming ? stops[confirming].action : ""}
          pending={controls.stopGroup.isPending}
          onClose={() => setConfirming(undefined)}
          onConfirm={() =>
            controls.stopGroup
              .mutateAsync({ id: group, waitingOnly: confirming === "cancel-waiting" })
              .then(() => setConfirming(undefined))
              // The failure notice reports it; the dialog stays open to try again.
              .catch(() => undefined)
          }
        >
          {confirming && stops[confirming].text}
        </ConfirmDialog>
      )}
      <Collapse id={jobsId} expanded={opened} keepMounted={false}>
        <div className={classes.set}>
          {jobs.map(row)}
          {unfinished && retryButton && (
            <Group justify="end" py="xs">
              {retryButton}
            </Group>
          )}
        </div>
      </Collapse>
    </div>
  );
}
