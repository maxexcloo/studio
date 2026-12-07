import type { StoreJob, StoreMedia } from "studio-web/types";

import { ActionBarRow } from "../../ui/ActionBar";
import type { Action } from "../../ui/actions";
import { namedItemActions } from "../gallery/itemActions";
import { itemTitle } from "../gallery/itemLabels";
import { useMediaActions } from "../gallery/MediaActions";
import { useItemDialogs } from "../gallery/MediaActionsDialogs";
import { ViewerActionGroups } from "../gallery/MediaViewerActions";

/** The viewer's actions a chat result keeps beside the thread: iterating on it and rating it. */
const kept = new Set(["animate", "edit", "recreate", "upscale", "discover", "like", "dislike"]);

/**
 * A result's bar under its thumbnail: the viewer's item actions, in their groups and order, led by
 * Recreate in Composer, which stages the result's exact settings in the composer.
 */
export function ChatResultActions({
  item,
  onQueued,
}: {
  item: StoreMedia;
  /** Runs queued from the result, which the thread follows beneath it. */
  onQueued: (jobs: StoreJob[]) => void;
}) {
  const dialogs = useItemDialogs(item);
  const groups = useMediaActions(item, { dialogs, onQueued });
  const composer = groups
    .flat()
    .find((action) => action.id === "recreate")
    ?.menu?.flat()
    .find((action) => action.id === "prompt-composer");
  const lead: Action[] = composer ? [composer] : [];
  return (
    <ActionBarRow aria-label={`Actions for ${itemTitle(item)}`}>
      <ViewerActionGroups
        groups={[lead, ...groups.map((group) => group.filter(({ id }) => kept.has(id)))]}
        labelled={namedItemActions}
      />
      {dialogs.dialogs}
    </ActionBarRow>
  );
}
