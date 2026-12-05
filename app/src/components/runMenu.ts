// A run's ⋯ in Create: start a waiting run next or last, and act on the runs submitted with it.
import type { FeedEntry } from "studio-web";

import type { useRunControls } from "@/data/runs";
import { confirm } from "@/ui/feedback";
import type { Action } from "@/ui/types";

/** What the loaded feed knows about the queue: waiting positions and each group's run count. */
export type QueueView = {
  first: number;
  groups: Map<number, number>;
  last: number;
  waiting: number;
};

export function queueView(entries: FeedEntry[]): QueueView {
  const waiting = entries.filter((entry) => entry.phase === "queued").map((entry) => entry.job);
  const positions = waiting.map((job) => job.queuePosition);
  const groups = new Map<number, number>();
  for (const { job } of entries) groups.set(job.groupId, (groups.get(job.groupId) ?? 0) + 1);
  return {
    first: positions.length ? Math.min(...positions) : 0,
    groups,
    last: positions.length ? Math.max(...positions) : 0,
    waiting: waiting.length,
  };
}

export function runActions(
  { job, phase }: FeedEntry,
  view: QueueView,
  controls: ReturnType<typeof useRunControls>,
): Action[] {
  const actions: Action[] = [];
  const grouped = (view.groups.get(job.groupId) ?? 0) > 1;
  if (phase === "queued" && view.waiting > 1)
    actions.push(
      {
        disabled: controls.move.isPending,
        icon: "previous",
        key: "next",
        onPress: () => controls.move.mutate({ id: job.id, position: view.first - 1 }),
        title: "Run Next",
      },
      {
        disabled: controls.move.isPending,
        icon: "next",
        key: "last",
        onPress: () => controls.move.mutate({ id: job.id, position: view.last + 1 }),
        title: "Run Last",
      },
    );
  if (grouped && (phase === "queued" || phase === "running"))
    actions.push({
      destructive: true,
      disabled: controls.cancelGroup.isPending,
      icon: "close",
      key: "cancel-group",
      onPress: () =>
        void confirm({
          cancel: "Keep Running",
          confirm: "Cancel Runs",
          message: "Every unfinished run submitted with this one stops.",
          title: "Cancel Runs Submitted Together",
        }).then((ok) => ok && controls.cancelGroup.mutate(job.groupId)),
      title: "Cancel Runs Submitted Together",
    });
  if (grouped && phase === "failed")
    actions.push(
      {
        disabled: controls.retryGroup.isPending,
        icon: "retry",
        key: "retry-group",
        onPress: () => controls.retryGroup.mutate(job.groupId),
        title: "Retry Failed Runs Submitted Together",
      },
      {
        destructive: true,
        disabled: controls.clearGroup.isPending,
        icon: "trash",
        key: "clear-group",
        onPress: () => controls.clearGroup.mutate(job.groupId),
        title: "Clear Failed Runs Submitted Together",
      },
    );
  return actions;
}
