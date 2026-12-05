// Settings › Queue: the queue's status rows, pausing, the administrator's hold, held groups, and
// failed runs to retry together or clear.
import { useState } from "react";

import { useFailedJobs, useQueue } from "@/data/queue";
import { confirm } from "@/ui/feedback";
import type { Field, FormSection } from "@/ui/types";

import type { Page } from "./pages";

export function useQueuePage(admin: boolean): Page {
  const { cancelWaiting, clearFailed, hold, holdGroup, pause, retry, retryFailed, state } =
    useQueue();
  const failed = useFailedJobs();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const queue = state.data;
  const count = (value: number | undefined) => (value === undefined ? "…" : String(value));
  const ask = async (title: string, message: string, verb: string, run: () => void) => {
    if (await confirm({ confirm: verb, message, title })) run();
  };

  const status: Field[] = [
    { id: "running", kind: "value", label: "Running", value: count(queue?.running) },
    { id: "queued", kind: "value", label: "Waiting", value: count(queue?.queued) },
    { id: "failed", kind: "value", label: "Failed", value: count(queue?.failed) },
    {
      description: "Waiting runs stay queued until you resume; running ones finish.",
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
        key: "cancel-waiting",
        onPress: () =>
          void ask(
            "Cancel Waiting Runs",
            "Runs that have not started are cancelled.",
            "Cancel Runs",
            () => cancelWaiting.mutate(),
          ),
        title: "Cancel Waiting",
      },
      id: "cancel-waiting",
      kind: "button",
    },
  ];

  const groups: Field[] = (queue?.heldGroups ?? []).map((group) => ({
    action: {
      key: "resume",
      onPress: () => holdGroup.mutate({ group, held: false }),
      title: "Resume",
    },
    id: `group-${group}`,
    kind: "button",
    label: `Group ${group}`,
  }));

  const jobs = failed.jobs;
  const toggle = (id: number, on: boolean) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const chosen = jobs.filter((job) => picked.has(job.id)).map((job) => job.id);
  const failedFields: Field[] = [
    ...jobs.map((job) => ({
      description: job.error || "Generation failed",
      id: `job-${job.id}`,
      kind: "toggle" as const,
      label: job.prompt || "Untitled Run",
      onChange: (on: boolean) => toggle(job.id, on),
      value: picked.has(job.id),
    })),
    {
      action: {
        key: "select",
        onPress: () => setPicked(new Set(jobs.map((job) => job.id))),
        title: "Select All Failed",
      },
      id: "select",
      kind: "button",
    },
    {
      action: {
        key: "retry-selected",
        onPress: () => {
          retry.mutate(chosen);
          setPicked(new Set());
        },
        title: chosen.length ? `Retry ${chosen.length} Selected` : "Retry Selected",
      },
      id: "retry-selected",
      kind: "button",
    },
    {
      action: { key: "retry-all", onPress: () => retryFailed.mutate(), title: "Retry All Failed" },
      id: "retry-all",
      kind: "button",
    },
    {
      action: {
        destructive: true,
        key: "clear",
        onPress: () =>
          void ask("Clear Failed Runs", "Failed runs leave Create and the queue.", "Clear", () =>
            clearFailed.mutate(),
          ),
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
