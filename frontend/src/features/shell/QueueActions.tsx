import { ActionIcon, Group, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { queries } from "studio-web";
import type { StoreQueueState } from "studio-web/types";

import { plural } from "../../../shared/plural";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { useIsAdmin, useMultiUser } from "../auth/AccountGate";
import { isActive, isDream, isFailed, isWaiting } from "./queueModel";
import { type QueueControls, useQueueControls } from "./useQueueControls";

/** In a multi-user Studio an administrator's Pause holds every account's work. */
export function usePausesEveryone() {
  const multi = useMultiUser();
  return useIsAdmin() && multi;
}

/**
 * The queue's one Pause: the account's own, or an administrator's hold on everyone's. Resume
 * releases whichever holds the account's work.
 */
export function usePauseControl(controls: QueueControls, state?: StoreQueueState) {
  const everyone = usePausesEveryone();
  const held = !!state && (state.paused || (everyone && state.held));
  return {
    held,
    pending: controls.pause.isPending || controls.hold.isPending,
    toggle: () => {
      if (!held) return (everyone ? controls.hold : controls.pause).mutate(true);
      if (state?.paused) controls.pause.mutate(false);
      if (everyone && state?.held) controls.hold.mutate(false);
    },
  };
}

const bulk = {
  "clear-failed": {
    title: "Clear Failed Generations",
    action: "Clear Failed",
  },
  "stop-all": { title: "Stop All Generations", action: "Stop All" },
} as const;

/** The queue's own actions on its heading's row, beside Close on phones. */
export function QueueActions() {
  const state = useQuery(queries.queue()).data;
  const jobs = useQuery(queries.queueJobs()).data;
  const controls = useQueueControls();
  const pause = usePauseControl(controls, state);
  const [confirming, setConfirming] = useState<keyof typeof bulk>();
  // An empty queue offers its Resume in the empty state instead.
  if (!jobs?.length) return null;
  const failed = jobs.filter(isFailed);
  // Stop All leaves Dream's work to Dream's own pause.
  const stopping = jobs.filter((job) => !isDream(job) && (isWaiting(job) || isActive(job)));
  const dreaming = jobs.some((job) => isDream(job) && (isWaiting(job) || isActive(job)));
  const busy =
    pause.pending ||
    controls.clearFailed.isPending ||
    controls.retryFailed.isPending ||
    controls.stopAll.isPending;
  const text = {
    "clear-failed":
      "Failed generations leave the queue. Their records stay in the gallery and can still be retried.",
    "stop-all": [
      `Studio stops your ${plural(stopping.length, "unfinished generation")}.`,
      "Results already saving are kept.",
      dreaming && "Dream's work waits for Dream's own pause.",
    ]
      .filter(Boolean)
      .join(" "),
  };
  const run = {
    "clear-failed": () => controls.clearFailed.mutateAsync(),
    "stop-all": () => controls.stopAll.mutateAsync(stopping.map((job) => job.id)),
  };
  const action = (label: string, Icon: LucideIcon, onClick: () => void, disabled = busy) => (
    <Tooltip key={label} label={label}>
      <ActionIcon
        aria-label={label}
        variant="subtle"
        color="gray"
        disabled={disabled}
        onClick={onClick}
      >
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
  return (
    <Group gap={4} wrap="nowrap" justify="flex-end">
      {failed.length > 0 &&
        action("Clear Failed", icons.clearFailed, () => setConfirming("clear-failed"))}
      {failed.some((job) => job.retryable) &&
        action("Retry Failed", icons.retry, () => controls.retryFailed.mutate())}
      {action(
        pause.held ? "Resume" : "Pause",
        pause.held ? icons.resume : icons.pause,
        pause.toggle,
      )}
      {stopping.length > 0 &&
        action("Stop All", icons.stop, () => setConfirming("stop-all"), controls.stopAll.isPending)}
      <ConfirmDialog
        opened={confirming !== undefined}
        title={confirming ? bulk[confirming].title : ""}
        action={confirming ? bulk[confirming].action : ""}
        pending={busy}
        onClose={() => setConfirming(undefined)}
        onConfirm={() =>
          run[confirming!]()
            .then(() => setConfirming(undefined))
            // The failure notice reports it; the dialog stays open to try again.
            .catch(() => undefined)
        }
      >
        {confirming && text[confirming]}
      </ConfirmDialog>
    </Group>
  );
}
