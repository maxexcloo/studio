import { ActionIcon, Tooltip } from "@mantine/core";
import type { RefObject } from "react";

import { icons } from "../../ui/icons";

/** Loading more of the list: the opener retries a failed page beyond either end. */
export type PageRetry = {
  loading: boolean;
  previous?: () => void;
  next?: () => void;
};

/** Previous or Next, or Retry Loading where a page beyond that end failed to load. */
export function ViewerMoveButton({
  direction,
  noun,
  phone,
  available,
  pageRetry,
  stage,
  move,
}: {
  direction: -1 | 1;
  noun: string;
  phone: boolean;
  available: boolean;
  pageRetry?: PageRetry;
  stage: RefObject<HTMLElement | null>;
  move: (direction: -1 | 1) => void;
}) {
  const backwards = direction === -1;
  const retry = !available && pageRetry?.[backwards ? "previous" : "next"];
  const label = `${retry ? "Retry Loading " : ""}${backwards ? "Previous" : "Next"} ${noun}`;
  const disabled = !available && (!retry || pageRetry?.loading);
  const Icon = retry ? icons.retry : backwards ? icons.previous : icons.next;
  return (
    <Tooltip label={phone ? label : `${label} (${backwards ? "←" : "→"})`}>
      <ActionIcon
        aria-label={label}
        variant="default"
        data-disabled={disabled || undefined}
        aria-disabled={disabled || undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (retry && document.activeElement === event.currentTarget)
            stage.current?.focus({ preventScroll: true });
          move(direction);
        }}
      >
        <Icon size={phone ? 16 : 20} />
      </ActionIcon>
    </Tooltip>
  );
}
