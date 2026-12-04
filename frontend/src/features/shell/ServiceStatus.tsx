import { ActionIcon, Divider, Progress, Stack, Text, UnstyledButton } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";

import { plural } from "../../../../shared/plural";
import { activeStatuses, terminalStatuses } from "../../../../shared/queue";
import type { QueueJob } from "../../types";
import { ChipPopup } from "../../ui/ChipPopup";
import { icons } from "../../ui/icons";
import { useIsAdmin } from "../auth/AccountGate";
import { modelsQuery } from "../generation/GenerationProvider";
import { failedForGood } from "../generation/JobProgress";
import { Queue, QueueActions, queueEntries, useQueue } from "../generation/Queue";
import { useModelDownloads } from "../library/useModelDownloads";
import {
  ServiceHealthSummary,
  serviceSummary,
  servicesStatusQuery,
} from "../runtime/ServiceHealth";

import classes from "./ServiceStatus.module.css";

/** Include finished jobs whose lifetimes overlap the current uninterrupted stretch of work. */
function queueProgress(jobs: QueueJob[], unfinished: QueueJob[]) {
  if (!unfinished.length) return;
  let start = unfinished.reduce(
    (earliest, job) => (job.createdAt < earliest ? job.createdAt : earliest),
    unfinished[0].createdAt,
  );
  const history = jobs
    .filter((job) => terminalStatuses.has(job.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  let finished = 0;
  let failed = 0;
  for (const job of history) {
    if (job.updatedAt < start) break;
    if (job.createdAt < start) start = job.createdAt;
    if (job.status === "cancelled") continue;
    finished++;
    if (failedForGood(job)) failed++;
  }
  return { finished, failed, total: finished + unfinished.length };
}

/**
 * The one header entry to work in progress and service health on every breakpoint.
 */
export function StatusAction() {
  const [opened, setOpened] = useState(false);
  const close = () => setOpened(false);
  const queue = useQueue();
  const services = useQuery(servicesStatusQuery);
  const summary = serviceSummary(services);
  const jobs = queue.data?.jobs ?? [];
  const unfinished = jobs.filter((job) => !terminalStatuses.has(job.status));
  const paused = queue.data?.paused;
  const held = paused?.mine || paused?.all;
  const downloads = useModelDownloads();
  // The header's count is the popup's: every entry it lists.
  const count = queueEntries(jobs).length + downloads.length;
  const progress = queueProgress(jobs, unfinished);
  const progressLabel =
    progress &&
    [
      `${progress.finished} of ${progress.total} Finished`,
      progress.failed && `${progress.failed} Failed`,
    ]
      .filter(Boolean)
      .join(" · ");
  // The summary counts running work too, so it reads again as soon as the account's own starts or ends.
  const client = useQueryClient();
  const workers =
    services.data &&
    JSON.stringify(
      [services.data.services.image, services.data.services.video].map((service) =>
        service?.endpoints.map(({ id, state, version, workloads }) => [
          id,
          state,
          version,
          workloads,
        ]),
      ),
    );
  const previousWorkers = useRef(workers);
  useEffect(() => {
    if (!workers) return;
    const previous = previousWorkers.current;
    previousWorkers.current = workers;
    if (previous && previous !== workers)
      void client.invalidateQueries({ queryKey: modelsQuery.queryKey });
  }, [client, workers]);
  const running = unfinished.filter((job) => activeStatuses.has(job.status));
  const pending = unfinished.length - running.length;
  const failed = jobs.filter(failedForGood).length;
  const runningKey = running.map((job) => job.id).join();
  useEffect(() => {
    void client.invalidateQueries({ queryKey: servicesStatusQuery.queryKey });
  }, [client, runningKey]);
  const downloadLabels = [
    ["downloading", "in Progress"],
    ["queued", "Queued"],
    ["paused", "Stopped"],
    ["failed", "Failed"],
  ].map(([status, label]) => {
    const total = downloads.filter((download) => download.status === status).length;
    return total && `${plural(total, "Download")} ${label}`;
  });
  const tooltip =
    [
      held && "Queue Paused",
      running.length && "Generating",
      pending && `${pending} Pending`,
      failed && `${failed} Failed`,
      ...downloadLabels,
    ]
      .filter(Boolean)
      .join(" · ") || summary.label;
  const overall = progress && (
    <Stack gap={2}>
      <Text size="xs" c="dimmed">
        {progressLabel}
      </Text>
      <Progress
        aria-label="Overall Queue Progress"
        size="xs"
        value={(progress.finished * 100) / progress.total}
      />
    </Stack>
  );
  const failing = failed > 0 || downloads.some((item) => item.status === "failed");
  const trigger = (
    <ActionIcon
      data-touch-target
      aria-label="Open Status"
      aria-description={tooltip}
      aria-haspopup="dialog"
      aria-expanded={opened}
      variant="transparent"
      color={failing ? "yellow" : count || held ? "gray" : summary.colour}
      className={count ? classes.counted : undefined}
      data-queue-count
      onClick={() => setOpened(!opened)}
    >
      <icons.queue size={19} />
      {count > 0 && (
        <span aria-hidden className={classes.count} data-failing={failing || undefined}>
          {count}
        </span>
      )}
    </ActionIcon>
  );
  const admin = useIsAdmin();
  const location = useLocation();
  // Administrators manage the workers behind it; others only read it.
  const status = admin ? (
    <UnstyledButton
      component={Link}
      to="/settings#workers"
      state={{ backgroundLocation: location }}
      aria-label="Open Workers"
      className={classes.summary}
      onClick={close}
    >
      <ServiceHealthSummary />
    </UnstyledButton>
  ) : (
    <div className={classes.summary}>
      <ServiceHealthSummary />
    </div>
  );
  return (
    <ChipPopup
      title="Queue"
      detail={
        count > 0 && (
          <Text size="sm" c="dimmed">
            {plural(count, "Item")}
          </Text>
        )
      }
      actions={<QueueActions />}
      tooltip={tooltip}
      position="bottom-start"
      opened={opened}
      onOpenedChange={setOpened}
      target={trigger}
    >
      <div className={classes.panel}>
        {overall}
        <div className={classes.list}>
          <Queue downloads={downloads} onOpenItem={close} />
        </div>
        <Divider />
        {status}
      </div>
    </ChipPopup>
  );
}
