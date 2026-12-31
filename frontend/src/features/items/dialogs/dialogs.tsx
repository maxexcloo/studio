// Item dialogs opened from menus. Their views (`item-dialogs.tsx`) load after the shell.
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { confirmAction } from "../../../ui/dialogs/dialogs";

export const [renaming, setRenaming] = createSignal<{ item: StoreMedia; run: boolean }>();
/** Title & Notes for an item, or with `run` for the run it belongs to. */
export const openRename = (item: StoreMedia, run = false) => void setRenaming({ item, run });
export const [boarding, setBoarding] = createSignal<StoreMedia[]>();
/** Moodboard: finds the look the images share. */
export const openMoodboard = (items: StoreMedia[]) => void setBoarding(items);
export const [joining, setJoining] = createSignal<{ clips: StoreMedia[]; done: () => void }>();
/** The most clips one join takes, as the server allows. */
export const JOIN_MOST = 50;
/** Join Clips: puts clips in order and plays them as one new video; `done` runs once it is made. */
export const openJoin = (clips: StoreMedia[], done: () => void) => void setJoining({ clips, done });
/** A repair of part of a picture: the instruction for the painted place, and the fault as it was named. */
export type Fix = { prompt: string; mask: string; fault: string };
export const [fixing, setFixing] = createSignal<{
  item: StoreMedia;
  run: (fix: Fix) => Promise<boolean>;
}>();
/** Fix This: finds the fault a person names in a picture and has `run` repair that place alone. */
export const openFix = (item: StoreMedia, run: (fix: Fix) => Promise<boolean>) =>
  void setFixing({ item, run });
/** Delete, confirmed with the count: it removes the items and their files for good. */
export const confirmDelete = (count: number, run: () => void) =>
  confirmAction({
    title: count === 1 ? "Delete Item" : `Delete ${count} Items`,
    action: "Delete",
    body: "This can't be undone.",
    danger: true,
    run,
  });
