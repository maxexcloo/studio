import { ActionIcon, Progress, Tooltip } from "@mantine/core";
import { GripVertical, type LucideIcon } from "lucide-react";
import type { StoreJob } from "studio-web/types";

import { useMotionDuration } from "../../ui/Appearance";
import { icons } from "../../ui/icons";
import { useModelName } from "../generation/composer/models";
import { jobStatus } from "./queueModel";
import type { QueueRowDrag } from "./SortableQueue";

import classes from "./Queue.module.css";

/** A row's or group's action as a subtle icon with its label as tooltip. */
export function RowButton({
  disabled,
  label,
  icon: Icon,
  onClick,
}: {
  disabled?: boolean;
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * A row's leading slot, the same width on every row: its drag handle where it can move, a lock
 * where it waits but keeps its place, else its kind icon.
 */
export function RowLead({
  drag,
  fixed = false,
  icon: Kind,
  alert,
  sortable = false,
}: {
  drag?: QueueRowDrag;
  fixed?: boolean;
  icon: LucideIcon;
  alert: boolean;
  sortable?: boolean;
}) {
  return (
    <span className={classes.lead}>
      {sortable ? (
        <Tooltip label="Drag to Reorder">
          <ActionIcon
            ref={drag?.handleRef}
            size="sm"
            disabled={!drag}
            aria-label="Drag to Reorder"
            variant="subtle"
            color="gray"
            className={classes.handle}
            data-dragging={drag?.isDragging || undefined}
          >
            <GripVertical size={16} />
          </ActionIcon>
        </Tooltip>
      ) : fixed ? (
        <Tooltip
          label="Dream's work and partly started sets keep their place"
          events={{ hover: true, focus: true, touch: true }}
        >
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            aria-label="Reordering Unavailable"
            aria-disabled
          >
            <icons.reorderFixed size={16} />
          </ActionIcon>
        </Tooltip>
      ) : (
        <Kind size={18} aria-hidden className={classes.kind} data-alert={alert || undefined} />
      )}
    </span>
  );
}

export const kindIcon = (job: StoreJob, failed: boolean) =>
  failed ? icons.failed : job.kind === "video" ? icons.video : icons.image;

/** A running job's progress; striped while it starts or stops. */
export function JobProgressBar({ job }: { job: StoreJob }) {
  const duration = useMotionDuration();
  const modelName = useModelName();
  if (job.status !== "running" && job.status !== "cancelling") return null;
  const known = job.status === "running" && job.progress > 0;
  return (
    <Progress.Root
      role="progressbar"
      aria-label="Generation Progress"
      aria-valuenow={known ? job.progress : undefined}
      aria-valuetext={jobStatus(job, modelName)}
      size="xs"
      w="100%"
      transitionDuration={duration}
    >
      <Progress.Section value={known ? job.progress : 100} striped={!known} withAria={false} />
    </Progress.Root>
  );
}
