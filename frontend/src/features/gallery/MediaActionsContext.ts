// What every item action shares: the account's access, the models, the writing model, the writes
// and dialogs, and what happens once a run is queued or a draft staged in the composer.
import type { StoreJob, StoreMedia } from "studio-web/types";

import { useAccess } from "../generation/composer/access";
import type { Draft } from "../generation/composer/draft";
import { useChatModel, useProfiles } from "../generation/composer/models";
import { useWork } from "../generation/composer/profile";
import { useStageDraft } from "../generation/openComposer";
import type { ItemDialogs } from "./MediaActionsDialogs";
import { useItemWrites } from "./MediaActionsWrites";
import type { ChangeAsk } from "./viewerReview";

export type ActionOptions = {
  dialogs: ItemDialogs;
  /** Runs queued from the item, which the viewer follows in its strip. */
  onQueued?: (jobs: StoreJob[]) => void;
  /** The action left for the composer or another view. */
  onLeave?: () => void;
  /** The seconds into a video the viewer shows, for frame actions; else its last frame. */
  playback?: () => number | undefined;
  /** The viewer's edited prompt, which runs and drafts take in place of the item's. */
  prompt?: string;
  /** Where a picked change can wait for review: the viewer's prompt field (viewerReview.ts). */
  propose?: (ask: ChangeAsk) => void;
  /** The item fills the viewer, so a phone prepares an image to share before Share is tapped. */
  viewing?: boolean;
};

export function useItemContext({
  dialogs,
  onQueued,
  onLeave,
  playback,
  prompt,
  propose,
  viewing = false,
}: ActionOptions) {
  const access = useAccess();
  const { profiles } = useProfiles();
  const writer = useChatModel();
  const stageDraft = useStageDraft();
  return {
    access,
    dialogs,
    profiles,
    work: useWork(),
    writer,
    /** The prompt assistant can write: it is on for the account and a chat model serves it. */
    writing: access.assistant && Boolean(writer),
    writes: useItemWrites(),
    playback: (item: StoreMedia) => playback?.() ?? Math.max(0, item.duration - 0.1),
    /** The edited prompt as a run's or draft's `prompt`, else nothing so the item's stays. */
    edited: prompt === undefined ? {} : { prompt },
    propose,
    viewing,
    queued: (jobs: StoreJob[] | null) => onQueued?.(jobs ?? []),
    leave: () => onLeave?.(),
    stage: (draft: Draft) => {
      onLeave?.();
      stageDraft(draft);
    },
  };
}

export type ItemContext = ReturnType<typeof useItemContext>;
