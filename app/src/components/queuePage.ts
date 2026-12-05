// Settings › Queue: the queue's status rows, pausing, the administrator's hold, held groups, and
// failed runs to retry together or clear.
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { queries } from "studio-web";

import { useFailedJobs, useQueue } from "@/data/queue";
import { confirm } from "@/ui/feedback";
import type { Field, FormSection } from "@/ui/types";

import { clearFailedRuns } from "./clearFailed";
import { reportOutcomes } from "./outcomes";
import type { Page } from "./pages";

/** Names each held group by its first run's prompt or model. */
function useGroupNames(groups: number[]) {
  const results = useQueries({ queries: groups.map((group) => queries.jobGroup(group)) });
  return groups.map((group, index) => {
    const job = results[index]?.data?.items?.[0];
    return job ? job.prompt || job.model : `Runs Submitted Together (${group})`;
  });
}

export function useQueuePage(admin: boolean): Page {
  const { cancelWaiting, clearFailed, hold, holdGroup, pause, retry, retryFailed, state } =
    useQueue();
  const failed = useFailedJobs();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const queue = state.data;
  const count = (value: number | undefined) => (value === undefined ? "…" : String(value));
  const cancelRuns = async () => {
    const options = {
      cancel: "Keep Waiting",
      confirm: "Cancel Runs",
      message: "Runs that have not started are cancelled.",
      title: "Cancel Waiting Runs",
    };
    if (await confirm(options)) cancelWaiting.mutate();
  };

  const status: Field[] = [
    { id: "running", kind: "value", label: "Running", value: count(queue?.running) },
    { id: "queued", kind: "value", label: "Waiting", value: count(queue?.queued) },
    { id: "failed", kind: "value", label: "Failed", value: count(queue?.failed) },
    {
      description: "Waiting runs stay queued until you resume; running ones finish.",
      disabled: pause.isPending,
      id: "pause",
      kind: "toggle",
      label: "Pause My Queue",
      onChange: (on) => pause.mutate(on),
      value: queue?.paused ?? false,
    },
    ...(admin
      ? [
          {
            description: "Holds every account's waiting runs, such as during maintenance.",
            disabled: hold.isPending,
            id: "hold",
            kind: "toggle" as const,
            label: "Hold All Queues",
            onChange: (on: boolean) => hold.mutate(on),
            value: queue?.held ?? false,
          },
        ]
      : []),
    {
      action: {
        destructive: true,
        disabled: cancelWaiting.isPending || !queue?.queued,
        key: "cancel-waiting",
        onPress: () => void cancelRuns(),
        title: "Cancel Waiting",
      },
      id: "cancel-waiting",
      kind: "button",
    },
  ];

  const held = queue?.heldGroups ?? [];
  const names = useGroupNames(held);
  const groups: Field[] = held.map((group, index) => ({
    action: {
      disabled: holdGroup.isPending,
      key: "resume",
      onPress: () => holdGroup.mutate({ group, held: false }),
      title: "Resume",
    },
    id: `group-${group}`,
    kind: "button",
    label: names[index] ?? "",
  }));

  const jobs = failed.jobs;
  const toggle = (id: number, on: boolean) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  /** Loads every page of failed runs, then picks them all. */
  const selectAll = async () => {
    let list: Pick<typeof failed, "data" | "fetchNextPage" | "hasNextPage"> = failed;
    while (list.hasNextPage) list = await list.fetchNextPage();
    const all = (list.data?.pages ?? []).flatMap((page) => page.items ?? []);
    setPicked(new Set(all.map((job) => job.id)));
  };
  const chosen = [...picked];
  const retryChosen = () =>
    retry.mutate(chosen, {
      onSuccess: (outcomes) => {
        if (reportOutcomes(outcomes, chosen.length, "retried", "Retrying")) setPicked(new Set());
      },
    });
  const failedFields: Field[] = [
    ...jobs.map((job) => ({
      description: job.error || "Generation failed",
      id: `job-${job.id}`,
      kind: "check" as const,
      label: job.prompt || "Untitled Run",
      onChange: (on: boolean) => toggle(job.id, on),
      value: picked.has(job.id),
    })),
    ...(failed.hasNextPage
      ? [
          {
            action: {
              disabled: failed.isFetchingNextPage,
              key: "more",
              onPress: () => void failed.fetchNextPage(),
              title: "Show More",
            },
            id: "more",
            kind: "button" as const,
          },
        ]
      : []),
    {
      action: { key: "select", onPress: () => void selectAll(), title: "Select All Failed" },
      id: "select",
      kind: "button",
    },
    {
      action: {
        disabled: chosen.length === 0 || retry.isPending,
        key: "retry-selected",
        onPress: retryChosen,
        title: chosen.length ? `Retry ${chosen.length} Selected` : "Retry Selected",
      },
      id: "retry-selected",
      kind: "button",
    },
    {
      action: {
        disabled: retryFailed.isPending,
        key: "retry-all",
        onPress: () =>
          retryFailed.mutate(undefined, {
            onSuccess: (outcomes) => {
              if (reportOutcomes(outcomes, outcomes?.length ?? 0, "retried", "Retrying"))
                setPicked(new Set());
            },
          }),
        title: "Retry All Failed",
      },
      id: "retry-all",
      kind: "button",
    },
    {
      action: {
        destructive: true,
        disabled: clearFailed.isPending,
        key: "clear",
        onPress: () => void clearFailedRuns(clearFailed.mutate),
        title: "Clear Failed",
      },
      id: "clear",
      kind: "button",
    },
  ];

  const sections: FormSection[] = [
    { fields: status, id: "status", title: "Status" },
    ...(groups.length ? [{ fields: groups, id: "groups", title: "Held Groups" }] : []),
    ...(jobs.length ? [{ fields: failedFields, id: "failed", title: "Failed Runs" }] : []),
  ];
  return { group: "Personal", icon: "history", id: "queue", sections, title: "Queue" };
}
