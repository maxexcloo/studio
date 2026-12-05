import { Alert, Button, Group, Loader, Paper, Stack, Text, ThemeIcon } from "@mantine/core";
import { useState } from "react";

import type { MediaItem } from "../../../shared/media";
import { terminalStatuses } from "../../../shared/queue";
import { icons } from "../../ui/icons";
import {
  JobProgressBar,
  explainedFailure,
  jobReason,
  jobStatus,
  statusLabels,
} from "../generation/JobProgress";
import { WritingStream } from "../generation/PromptWriting";
import { useQueue } from "../generation/Queue";
import { QueueJobAction } from "../generation/QueueJobAction";
import { useTryAgain } from "./useTryAgain";

import classes from "./MediaJobStatus.module.css";

/** Retry for a failure cleared from the queue, whose run is still recorded. */
function RetryCleared({
  item,
  jobId,
  onRetried,
}: {
  item: MediaItem;
  jobId: string;
  onRetried?: (jobId: string) => void;
}) {
  const tryAgain = useTryAgain([item]);
  const [pending, setPending] = useState(false);
  const retry = async () => {
    setPending(true);
    try {
      const replacement = (await tryAgain([jobId])).get(jobId);
      if (replacement) onRetried?.(replacement);
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      size="sm"
      radius="xl"
      leftSection={<icons.retry size={16} />}
      loading={pending}
      onClick={() => void retry()}
    >
      Retry
    </Button>
  );
}

/** Only a matching account-owned durable queue record can expose retry or cancellation. */
export function MediaJobStatus({
  item,
  onRetried,
}: {
  item: MediaItem;
  /** Receives the replacement job once a retry is accepted and the failed item is removed. */
  onRetried?: (jobId: string) => void;
}) {
  const queue = useQueue();
  const job = item.jobId ? queue.data?.jobs.find((job) => job.id === item.jobId) : undefined;
  const savedError = "error" in item && typeof item.error === "string" ? item.error : "";
  const loading = Boolean(item.jobId && queue.isPending);
  const status = job ? job.status : item.status;
  const failed = status === "failed";
  const cancelled = status === "cancelled";
  // A failure Studio retries by itself reads as pending work.
  const active = job && (!terminalStatuses.has(job.status) || job.retrying);
  const progress = job?.progress;
  const reason = (job && jobReason(job)) || savedError;
  const queueError = item.jobId ? queue.error : null;
  const explained = failed ? explainedFailure([item]) : undefined;

  if (!loading && !active && !cancelled) {
    return (
      <Paper
        className={classes.panel}
        role="status"
        aria-label="Generation Status"
        radius="lg"
        p="md"
        withBorder
        onClick={(event) => event.stopPropagation()}
      >
        <Group gap="xs" wrap="nowrap">
          <ThemeIcon color={failed ? "red" : "gray"} variant="light" radius="md">
            <icons.failed size={16} aria-hidden />
          </ThemeIcon>
          <Text fw={600}>
            {explained?.title || (failed ? "Generation Failed" : "Generation Unavailable")}
          </Text>
        </Group>
        <Stack className={classes.reason} gap="xs" tabIndex={0}>
          {explained && <Text size="sm">{explained.hint}</Text>}
          <Text size={explained ? "xs" : "sm"} c={explained ? "dimmed" : undefined}>
            {reason ||
              (failed
                ? "No error was recorded for this generation."
                : "This generation has no media.")}
          </Text>
          {queueError ? (
            <Text size="sm" c="dimmed">
              Couldn't load generation status. {queueError.message}
            </Text>
          ) : job?.status !== "failed" ? (
            <Text size="sm" c="dimmed">
              Use Edit to review the prompt and settings.
            </Text>
          ) : null}
        </Stack>
        {queueError ? (
          <Group justify="flex-end">
            <Button
              variant="default"
              size="sm"
              leftSection={<icons.refresh size={16} />}
              disabled={queue.isFetching}
              onClick={() => void queue.refetch()}
            >
              Refresh
            </Button>
          </Group>
        ) : job?.status === "failed" ? (
          <Group justify="flex-end">
            <QueueJobAction job={job} items={[item]} onRetried={onRetried} />
          </Group>
        ) : failed && item.jobId ? (
          <Group justify="flex-end">
            <RetryCleared item={item} jobId={item.jobId} onRetried={onRetried} />
          </Group>
        ) : null}
      </Paper>
    );
  }

  return (
    <Stack
      role="status"
      aria-label="Generation Status"
      aria-live="polite"
      align="center"
      gap="md"
      p="lg"
      maw="32rem"
      w="100%"
      onClick={(event) => event.stopPropagation()}
    >
      {(loading || active) && (
        <Loader
          size="sm"
          color="gray"
          aria-label={loading ? "Loading Generation Status" : jobStatus(job!)}
        />
      )}
      <Text size="lg" fw={600} ta="center">
        {loading ? "Loading Generation Status" : job ? jobStatus(job) : statusLabels.cancelled}
      </Text>
      {reason && (
        <Text size="sm" c="dimmed" ta="center" style={{ overflowWrap: "anywhere" }}>
          {reason}
        </Text>
      )}
      {active && <JobProgressBar job={job} />}
      {active && job?.status === "writing" && <WritingStream progress={progress} />}
      {queueError && (
        <Alert color="red" title="Couldn't Load Generation Status">
          <Stack gap="sm">
            <Text size="sm">{queueError.message}</Text>
            <Button
              variant="subtle"
              size="compact-sm"
              leftSection={<icons.refresh size={16} />}
              disabled={queue.isFetching}
              onClick={() => void queue.refetch()}
            >
              Refresh
            </Button>
          </Stack>
        </Alert>
      )}
      {job && (
        <Group justify="center">
          <QueueJobAction job={job} items={[item]} onRetried={onRetried} />
        </Group>
      )}
    </Stack>
  );
}
