import { Box } from "@mantine/core";
import { Fragment, type RefObject } from "react";

import type { MediaItem } from "../../../../shared/media";
import {
  type Action,
  ActionBarGroups,
  ActionBarSurface,
  type ActionGroups,
} from "../../ui/ActionBar";
import { usePhone } from "../../ui/usePhone";
import { namedItemActions } from "./itemActions";
import { useMediaActions, useMediaDialogs } from "./MediaActions";
import { useMediaTransfer } from "./mediaShare";
import type { ItemChange, QueueIteration } from "./useItemChange";
import type { Iteration } from "./useMediaAction";
import { ViewerPrompt, useViewerPrompt } from "./ViewerPrompt";

import classes from "./MediaViewer.module.css";

/** A viewer bar of the opening surface's own actions in place of the item's (Dream's verdicts). */
export interface ViewerActions {
  /** The bar's accessible name. */
  label: string;
  groups: ActionGroups;
  /** The actions named beside their icons. */
  labelled: string[];
  /** Keep every choice named and equally wide. */
  equal?: boolean;
}

/**
 * Ordinary item bars use icons alone on phones; equal vote bars keep their names. Controls stay
 * in sight by dropping the last names where they outgrow the bar, then wrapping if needed.
 */
export function ViewerActionGroups({ groups, labelled, equal }: Omit<ViewerActions, "label">) {
  const phone = usePhone();
  return (
    <ActionBarGroups
      groups={groups}
      labelled={labelled}
      fit={!equal}
      stacked={phone}
      equal={equal}
    />
  );
}

interface ItemActionsProps {
  item: MediaItem;
  compare: boolean;
  iterate: QueueIteration;
  promptDrafts: Map<string, string>;
  proposals: Map<string, ItemChange<string>>;
  /** The run being queued from this item. */
  pending?: Iteration;
  onApplied: (destination?: "composer" | "route") => void;
  onCompare: () => void;
  onDelete: () => void;
  onQueued: (jobId: string) => void;
  onRetried: (jobId: string) => void;
  onVersionChange: (id: string, active: boolean) => void;
  /** Holds the current actions for the viewer's keyboard shortcuts. */
  shortcuts?: RefObject<ActionGroups>;
  /** The viewer's own action, named, before the item's (a comparison's Side by Side). */
  lead?: Action;
}

/**
 * The viewer's action bar: the prompt field above the shared item actions. The bar and its controls
 * stay mounted as the viewer steps, so a step only updates them; the state behind them belongs to
 * the item (`useItemState`, drafts and proposals by item), so a draft or a pending change stays
 * with the item it began on, and each item's dialogs start afresh.
 */
export function MediaViewerActions(props: ItemActionsProps) {
  return (
    <ActionBarSurface
      aria-label="Generation Actions"
      data-viewer-actions
      radius="lg"
      className={classes.actions}
      onClick={(event) => event.stopPropagation()}
    >
      <ItemActions {...props} />
    </ActionBarSurface>
  );
}

function ItemActions({
  item,
  compare,
  iterate,
  promptDrafts,
  proposals,
  pending,
  onApplied,
  onCompare,
  onDelete,
  onQueued,
  onRetried,
  onVersionChange,
  shortcuts,
  lead,
}: ItemActionsProps) {
  const transfer = useMediaTransfer(item, true);
  const {
    handlers: { onTitleNotes: _onTitleNotes, ...handlers },
    dialogs,
  } = useMediaDialogs(item, iterate, onQueued);
  const prompt = useViewerPrompt(item, iterate, promptDrafts, proposals);
  const groups = useMediaActions(item, {
    transfer,
    compare,
    draft: prompt.draft,
    iterate,
    onApplied,
    onCompare,
    onDelete,
    onRetried,
    ...handlers,
    onVersionChange,
    retryInStage: !item.url,
  });
  if (shortcuts) shortcuts.current = groups;
  return (
    <>
      {(item.jobId || prompt.ask.available) && (
        <Box className={classes.promptRow} miw={0}>
          <ViewerPrompt state={prompt} iterate={iterate} pending={pending} />
        </Box>
      )}
      <ViewerActionGroups
        groups={lead ? [[lead], ...groups] : groups}
        labelled={lead ? [lead.id, ...namedItemActions] : namedItemActions}
      />
      <Fragment key={item.id}>{dialogs}</Fragment>
    </>
  );
}
