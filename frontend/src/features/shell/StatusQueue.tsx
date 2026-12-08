import { Alert, Button, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Suspense, useEffect } from "react";
import { queries } from "studio-web";
import type { StoreJob } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import { usePauseControl, usePausesEveryone } from "./QueueActions";
import { QueueGroupRow } from "./QueueGroupRow";
import {
  type QueueEntry,
  isFailed,
  isHeld,
  isWaiting,
  linePositions,
  movable,
  newPositions,
  queueEntries,
} from "./queueModel";
import { QueueRow } from "./QueueRow";
import type { QueueRowDrag } from "./SortableQueue";
import { useQueueControls } from "./useQueueControls";

const [SortableQueue, loadSortable] = lazyLoaded(() =>
  import("./SortableQueue").then((module) => module.default),
);

/** The account's work in dispatch order: running, waiting, then failed. */
export function StatusQueue() {
  const state = useQuery(queries.queue()).data;
  const listing = useQuery(queries.queueJobs());
  const controls = useQueueControls();
  const pause = usePauseControl(controls, state);
  const everyone = usePausesEveryone();
  // Loads dragging ahead of a second waiting row, so the rows aren't replaced when it arrives.
  useEffect(() => void loadSortable(), []);
  if (listing.error) return <Alert color="red">{listing.error.message}</Alert>;
  if (listing.isPending) return <LoadingState label="Loading Queue" fill />;
  const jobs = listing.data;
  if (!jobs.length)
    return (
      <EmptyState
        fill
        // An empty queue still offers the one action that lets work start again.
        action={
          pause.held && (
            <Button variant="default" disabled={pause.pending} onClick={pause.toggle}>
              Resume
            </Button>
          )
        }
      >
        The queue is empty.
      </EmptyState>
    );
  const entries = queueEntries(jobs, state?.done);
  const places = linePositions(jobs, state);
  const groupHeld = (group?: number) => group !== undefined && !!state?.heldGroups?.includes(group);
  const failures = (group: number) =>
    jobs.filter((job) => isFailed(job) && job.groupId === group).length;
  const sortable = entries.filter(movable);
  const canSort = sortable.length > 1;
  const waitingRows = entries.filter((entry) => entry.jobs.some(isWaiting));
  const jobRow = (job: StoreJob, drag?: QueueRowDrag, entry?: QueueEntry) => (
    <QueueRow
      key={job.id}
      job={job}
      place={places.get(job.id)}
      held={isHeld(job, state)}
      groupHeld={groupHeld(job.groupId)}
      controls={controls}
      soleFailure={failures(job.groupId) === 1}
      drag={drag}
      sortable={!!entry && canSort && sortable.includes(entry)}
      fixed={
        !!entry &&
        !sortable.includes(entry) &&
        waitingRows.length > 1 &&
        waitingRows.includes(entry)
      }
    />
  );
  const row = (entry: QueueEntry, drag?: QueueRowDrag) =>
    entry.jobs.length > 1 || entry.done ? (
      <QueueGroupRow
        key={entry.id}
        entry={entry}
        held={groupHeld(entry.group)}
        controls={controls}
        row={(job) => jobRow(job)}
        drag={drag}
        sortable={canSort && sortable.includes(entry)}
        fixed={!sortable.includes(entry) && waitingRows.length > 1 && waitingRows.includes(entry)}
      />
    ) : (
      jobRow(entry.jobs[0], drag, entry)
    );
  return (
    <Stack gap={0} aria-label="Queue">
      {state?.held && !everyone && (
        <Text size="xs" c="dimmed" py="xs">
          An administrator has paused the queue.
        </Text>
      )}
      {canSort ? (
        <Suspense fallback={entries.map((entry) => row(entry))}>
          <SortableQueue
            entries={entries}
            movable={sortable}
            row={row}
            onMove={(order) => controls.move.mutate(newPositions(order))}
          />
        </Suspense>
      ) : (
        entries.map((entry) => row(entry))
      )}
    </Stack>
  );
}
