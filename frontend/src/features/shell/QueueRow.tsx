import {
  ActionIcon,
  Badge,
  Collapse,
  Group,
  Image,
  Menu,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { type ReactNode, useId, useState } from "react";
import { api, useCancelJob, useModelName, usePreviews, useProfiles } from "studio-web";
import type { StoreJob } from "studio-web/types";

import { thumbSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { originMarks } from "../gallery/origins";
import {
  isDream,
  isFailed,
  isWaiting,
  jobReason,
  jobStatus,
  jobTitle,
  settingChips,
} from "./queueModel";
import { JobProgressBar, RowButton, RowLead, kindIcon } from "./QueueParts";
import type { QueueRowDrag } from "./SortableQueue";
import type { QueueControls } from "./useQueueControls";

import classes from "./Queue.module.css";

/** The latest partial image of each output while the job runs. */
function LivePreviews({ job }: { job: StoreJob }) {
  const previews = usePreviews()[job.id] ?? [];
  if (job.status !== "running" || !previews.length) return null;
  return (
    <Group gap={6} aria-label="Live Previews">
      {previews.map((preview) => (
        <Image
          key={preview.index}
          src={preview.url}
          alt={`Output ${preview.index + 1} So Far`}
          h={40}
          w={40}
          radius="sm"
        />
      ))}
    </Group>
  );
}

/** What a run asked for, shown under its row once opened; the title shows its whole prompt. */
function JobDetails({ job, reason }: { job: StoreJob; reason: string }) {
  const modelName = useModelName();
  const { profiles } = useProfiles();
  return (
    <Stack gap={6} pb="xs" className={classes.details}>
      {reason && (
        <Text size="xs" c={isFailed(job) ? "red" : "dimmed"} className={classes.text}>
          {reason}
        </Text>
      )}
      {job.requestSummary?.negativePrompt && (
        <Text size="xs" c="dimmed" className={classes.text}>
          Negative: {job.requestSummary.negativePrompt}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        {settingChips(job, modelName, profiles).join(" · ")}
      </Text>
      {!!job.requestSummary?.references?.length && (
        <Group gap="xs" aria-label="References">
          {job.requestSummary.references.map((id, index) => (
            <Image
              key={`${index}:${id}`}
              src={api.url("GET /api/media/{id}/thumb", { params: { id: String(id) } })}
              alt={`Reference ${index + 1}`}
              h={thumbSizes.sm}
              w={thumbSizes.sm}
              radius="sm"
            />
          ))}
        </Group>
      )}
    </Stack>
  );
}

/** A job's row: title with its origin and action, status, Radiance's error or fallback, progress and live previews. */
export function QueueRow({
  job,
  place,
  held,
  groupHeld,
  controls,
  soleFailure,
  drag,
  sortable,
  fixed,
}: {
  job: StoreJob;
  /** Its place in line while it waits. */
  place?: number;
  held: boolean;
  /** Its own group's pause, which its Pause and Resume change. */
  groupHeld: boolean;
  controls: QueueControls;
  /** Clearing its group's failures clears only this job. */
  soleFailure: boolean;
  drag?: QueueRowDrag;
  sortable?: boolean;
  fixed?: boolean;
}) {
  const modelName = useModelName();
  const [opened, setOpened] = useState(false);
  const detailsId = useId();
  const stop = useCancelJob();
  const failed = isFailed(job);
  const reason = jobReason(job, held);
  const marks = originMarks(job);
  const actions: ReactNode[] = [];
  if (failed && soleFailure)
    actions.push(
      <RowButton
        key="clear"
        label="Clear"
        icon={icons.clear}
        disabled={controls.clearGroup.isPending}
        onClick={() => controls.clearGroup.mutate(job.groupId)}
      />,
    );
  if (failed && job.retryable)
    actions.push(
      <RowButton
        key="retry"
        label="Retry"
        icon={icons.retry}
        disabled={controls.retry.isPending && controls.retry.variables === job.id}
        onClick={() => controls.retry.mutate(job.id)}
      />,
    );
  const stopping = job.status === "cancelling" || (stop.isPending && stop.variables === job.id);
  if (isWaiting(job))
    actions.push(
      <Menu key="menu" position="bottom-end">
        <PopupTooltip label="Generation Actions">
          <Menu.Target>
            <ActionIcon aria-label="Generation Actions" variant="subtle" color="gray">
              <icons.more size={16} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {!isDream(job) && (
            <>
              <Menu.Item
                leftSection={groupHeld ? <icons.resume size={16} /> : <icons.pause size={16} />}
                disabled={controls.holdGroup.isPending}
                onClick={() => controls.holdGroup.mutate({ id: job.groupId, held: !groupHeld })}
              >
                {groupHeld ? "Resume" : "Pause"}
              </Menu.Item>
              <Menu.Divider />
            </>
          )}
          <Menu.Item
            color="red"
            leftSection={<icons.stop size={16} />}
            disabled={stopping}
            onClick={() => stop.mutate(job.id)}
          >
            Stop
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>,
    );
  else if (job.status === "running" || job.status === "cancelling")
    actions.push(
      <RowButton
        key="stop"
        label={job.status === "cancelling" ? "Stopping" : "Stop"}
        icon={icons.stop}
        disabled={stopping}
        onClick={() => stop.mutate(job.id)}
      />,
    );
  return (
    <div ref={drag?.elementRef} className={classes.row}>
      <Group wrap="nowrap" gap="sm" py="xs">
        <RowLead
          sortable={sortable}
          fixed={fixed}
          drag={drag}
          icon={kindIcon(job, failed)}
          alert={failed}
        />
        {/* Only the handle drags, so a tap here never moves the row. */}
        <UnstyledButton
          className={classes.toggle}
          aria-expanded={opened}
          aria-controls={detailsId}
          onClick={() => setOpened((open) => !open)}
        >
          <Stack gap={2}>
            <NameWithFlags
              name={
                <Text
                  size="sm"
                  lineClamp={opened ? undefined : 2}
                  className={opened ? classes.text : undefined}
                >
                  {(opened && job.prompt?.trim()) || jobTitle(job)}
                </Text>
              }
              flags={
                marks.length > 0 &&
                marks.map((mark) => (
                  <Badge key={mark.label} color="gray" leftSection={<mark.icon size={12} />}>
                    {mark.label}
                  </Badge>
                ))
              }
            />
            <Text size="xs" c={failed ? "red" : "dimmed"} lineClamp={2}>
              {jobStatus(job, modelName, place, held)}
            </Text>
            {/* Studio ran it elsewhere, such as locally once the cloud limit was reached. */}
            {job.fallback && (
              <Text size="xs" c="dimmed" lineClamp={2}>
                {job.fallback}
              </Text>
            )}
            {reason && !opened && (
              <Text size="xs" c={failed ? "red" : "dimmed"} lineClamp={2} title={reason}>
                {reason}
              </Text>
            )}
            <JobProgressBar job={job} />
            <LivePreviews job={job} />
          </Stack>
        </UnstyledButton>
        {actions}
      </Group>
      <Collapse id={detailsId} expanded={opened} keepMounted={false}>
        <JobDetails job={job} reason={reason} />
      </Collapse>
    </div>
  );
}
