import { Button, Group, Image, Loader, Paper, Stack, Text, ThemeIcon } from "@mantine/core";
import { useCancelJob, type FeedEntry } from "studio-web";

import { icons } from "../../ui/icons";
import { useModelName } from "../generation/composer/models";
import { jobReason, jobStatus } from "../shell/queueModel";
import { JobProgressBar } from "../shell/QueueParts";
import { useQueueControls } from "../shell/useQueueControls";

import classes from "./MediaJobStatus.module.css";

/**
 * Work the viewer shows before it has media: its status, progress and latest partial picture
 * with Stop while it waits or runs; a failure's reason with Retry. Queue events keep it current.
 */
export function MediaJobStatus({ entry }: { entry: FeedEntry }) {
  const { job, phase, previews } = entry;
  const cancel = useCancelJob();
  const modelName = useModelName();
  const { retry } = useQueueControls();
  const stop = (
    <Button
      variant="default"
      size="sm"
      radius="xl"
      leftSection={<icons.stop size={14} />}
      disabled={cancel.isPending || phase === "cancelling"}
      onClick={() => cancel.mutate(job.id)}
    >
      Stop
    </Button>
  );
  if (phase === "failed" || phase === "cancelled")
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
          <ThemeIcon color={phase === "failed" ? "red" : "gray"} variant="light" radius="md">
            <icons.failed size={16} aria-hidden />
          </ThemeIcon>
          <Text fw={600}>{phase === "failed" ? "Generation Failed" : "Generation Stopped"}</Text>
        </Group>
        <Stack className={classes.reason} gap="xs" tabIndex={0}>
          <Text size="sm">
            {phase === "failed"
              ? entry.error || "No error was recorded for this generation."
              : "This generation was stopped before it finished."}
          </Text>
        </Stack>
        {job.retryable && (
          <Group justify="flex-end">
            <Button
              size="sm"
              radius="xl"
              leftSection={<icons.retry size={16} />}
              disabled={retry.isPending}
              onClick={() => retry.mutate(job.id)}
            >
              Retry
            </Button>
          </Group>
        )}
      </Paper>
    );
  const preview = previews.at(-1);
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
      {preview ? (
        <Image src={preview.url} alt="Partial Result" radius="md" mah="50dvh" fit="contain" />
      ) : (
        <Loader size="sm" color="gray" aria-label={jobStatus(job, modelName)} />
      )}
      <Text size="lg" fw={600} ta="center">
        {phase === "cancelling" ? "Stopping" : jobStatus(job, modelName)}
      </Text>
      {jobReason(job) && (
        <Text size="sm" c="dimmed" ta="center" style={{ overflowWrap: "anywhere" }}>
          {jobReason(job)}
        </Text>
      )}
      <JobProgressBar job={job} />
      {job.id > 0 && <Group justify="center">{stop}</Group>}
    </Stack>
  );
}
