import { ActionIcon, Button, Tooltip } from "@mantine/core";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";

import type { MediaItem } from "../../../shared/media";
import { terminalStatuses } from "../../../shared/queue";
import type { QueueJob } from "../../types";
import { icons } from "../../ui/icons";
import { useMediaAction } from "../gallery/useMediaAction";
import { useTryAgain } from "../gallery/useTryAgain";
import { failedForGood } from "./JobProgress";
import { useQueueAction } from "./Queue";

// Legacy's Stop, Retry or Edit for one job, still used by the gallery's job status.
export function QueueJobAction({
  job,
  items = job.items,
  compact = false,
  onEdit,
  onRetried,
}: {
  job: QueueJob;
  /** The failed tiles an accepted retry replaces. */
  items?: MediaItem[];
  compact?: boolean;
  /** Called once a permanent failure's Edit has staged it in the composer. */
  onEdit?: () => void;
  /** Receives the replacement job once a retry is accepted. */
  onRetried?: (jobId: string) => void;
}) {
  // A retry won't change a permanent failure, so its item opens in the composer to change instead.
  if (job.status === "failed" && job.permanent && items[0])
    return <EditJob item={items[0]} compact={compact} onEdit={onEdit} />;
  return <StopOrRetry job={job} items={items} compact={compact} onRetried={onRetried} />;
}
function EditJob({
  item,
  compact,
  onEdit,
}: {
  item: MediaItem;
  compact: boolean;
  onEdit?: () => void;
}) {
  const edit = useMediaAction(item, onEdit);
  const onClick = () => edit.mutate({ operation: "image" });
  return compact ? (
    <RowButton
      label="Edit"
      name="Edit in Composer"
      icon={icons.edit}
      pending={edit.isPending}
      onClick={onClick}
    />
  ) : (
    <Button
      variant="filled"
      size="sm"
      radius="xl"
      leftSection={<icons.edit size={16} />}
      loading={edit.isPending}
      onClick={onClick}
    >
      Edit
    </Button>
  );
}
function StopOrRetry({
  job,
  items,
  compact,
  onRetried,
}: {
  job: QueueJob;
  items: MediaItem[];
  compact: boolean;
  onRetried?: (jobId: string) => void;
}) {
  const action = useQueueAction(job.id);
  const retryJobs = useTryAgain(items);
  const [retrying, setRetrying] = useState(false);
  if (terminalStatuses.has(job.status) && !failedForGood(job)) return null;
  const retry = job.status === "failed";
  const label = retry ? "Retry" : job.cancelling ? "Stopping" : "Stop";
  const pending = action.isPending || retrying;
  const onClick = async () => {
    if (!retry) return action.mutate({ id: job.id, action: "cancel" });
    setRetrying(true);
    try {
      const replacement = (await retryJobs([job.id])).get(job.id);
      if (replacement) onRetried?.(replacement);
    } finally {
      setRetrying(false);
    }
  };
  return compact ? (
    <RowButton
      label={label}
      icon={retry ? icons.retry : icons.stop}
      pending={pending}
      disabled={job.cancelling}
      onClick={() => void onClick()}
    />
  ) : (
    <Button
      variant={retry ? "filled" : "default"}
      size="sm"
      radius="xl"
      leftSection={retry ? <icons.retry size={16} /> : <icons.stop size={16} />}
      disabled={pending || job.cancelling}
      onClick={() => void onClick()}
    >
      {label}
    </Button>
  );
}
/** A queue row's or set's action as a subtle icon; `name` is a fuller accessible name. */
function RowButton({
  disabled,
  label,
  name,
  icon: Icon,
  pending,
  onClick,
}: {
  disabled?: boolean;
  label: string;
  name?: string;
  icon: LucideIcon;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={name ?? label}
        disabled={pending || disabled}
        onClick={onClick}
      >
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
}
