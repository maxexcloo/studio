import { Button, Checkbox, Loader, Text, UnstyledButton } from "@mantine/core";
import { type MouseEvent, memo } from "react";
import { useCancelJob } from "studio-web";
import type { Preview } from "studio-web";
import type { StoreJob } from "studio-web/types";

import { icons } from "../../ui/icons";
import { useModelName } from "../generation/composer/models";
import { jobReason, jobStatus, jobTitle } from "../shell/queueModel";
import { JobProgressBar } from "../shell/QueueParts";
import type { TileSlot } from "./MediaGrid";

import classes from "./MediaTile.module.css";

/**
 * Unfinished or failed work among the media: its live preview and progress with Stop on the
 * job's first output, or the failure and Retry.
 */
export const WorkTile = memo(function WorkTile({
  entryKey,
  job,
  output,
  preview,
  slot,
  selecting,
  selected,
  retrying,
  onActivate,
  onRetry,
  onToggle,
}: {
  entryKey: string;
  job: StoreJob;
  output: number;
  preview?: Preview;
  slot: TileSlot;
  selecting: boolean;
  selected: boolean;
  retrying: boolean;
  onActivate: (key: string, event: MouseEvent) => void;
  onRetry: (job: StoreJob) => void;
  onToggle: (key: string) => void;
}) {
  const modelName = useModelName();
  const cancel = useCancelJob();
  const failed = job.status === "failed";
  const title = jobTitle(job);
  const stoppable = output === 0 && (job.status === "queued" || job.status === "running");
  return (
    <div className={classes.tile} style={slot.style} data-selected={selected || undefined}>
      <UnstyledButton
        className={classes.button}
        data-media-id={entryKey}
        aria-label={`${selecting ? "Select" : failed ? "Failed" : "Unfinished"} ${job.kind}: ${title}`}
        aria-pressed={selecting ? selected : undefined}
        onKeyDown={slot.onKeyDown}
        onClick={(event) => onActivate(entryKey, event)}
      >
        {preview && <img className={classes.media} data-loaded src={preview.url} alt="" />}
        <div className={classes.status} data-failed={failed || undefined}>
          {failed ? (
            <icons.failed size={20} color="var(--mantine-color-red-6)" />
          ) : (
            <Loader size="sm" color="gray" />
          )}
          <Text size="sm" fw={600} c={failed ? "red" : undefined} lineClamp={3}>
            {failed ? "Failed" : jobStatus(job, modelName)}
          </Text>
          <Text size="xs" c="dimmed" lineClamp={2} title={jobReason(job) || undefined}>
            {jobReason(job) || title}
          </Text>
        </div>
        <div className={classes.progress}>
          <JobProgressBar job={job} />
        </div>
      </UnstyledButton>
      {selecting ? (
        <Checkbox
          className={classes.check}
          checked={selected}
          aria-label={`Select ${title}`}
          onChange={() => onToggle(entryKey)}
        />
      ) : (
        (stoppable || (failed && job.retryable)) && (
          <div className={classes.statusAction}>
            {stoppable ? (
              <Button
                size="compact-sm"
                variant="default"
                radius="xl"
                leftSection={<icons.stop size={14} />}
                aria-label={`Stop ${title}`}
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(job.id)}
              >
                Stop
              </Button>
            ) : (
              <Button
                size="compact-sm"
                variant="default"
                radius="xl"
                leftSection={<icons.retry size={14} />}
                aria-label={`Retry ${title}`}
                disabled={retrying}
                onClick={() => onRetry(job)}
              >
                Retry
              </Button>
            )}
          </div>
        )
      )}
    </div>
  );
});
