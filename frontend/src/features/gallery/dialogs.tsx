// Item dialogs opened from menus. Their views (`item-dialogs.tsx`) load after the shell.
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { confirmAction } from "../../ui/dialogs";

// Kept mounted with the last item, so the dialog plays its exit.
const [rename, setRename] = createSignal<{ item: StoreMedia; run: boolean }>();
const [renaming, setRenaming] = createSignal(false);
export { rename, renaming, setRenaming };
/** Title & Notes for an item, or with `run` for the run it belongs to. */
export const openRename = (item: StoreMedia, run = false) => {
  setRename({ item, run });
  setRenaming(true);
};
// Kept with the last board, so the sheet plays its exit and a new project takes its images.
const [board, setBoard] = createSignal<StoreMedia[]>([]);
const [boarding, setBoarding] = createSignal(false);
export { board, boarding, setBoarding };
/** How many images a moodboard takes, as the server allows. */
export const BOARD = { min: 3, max: 10 };
/** Moodboard: finds the look the images share. */
export const openMoodboard = (items: StoreMedia[]) => {
  setBoard(items);
  setBoarding(true);
};
// Kept with the last clips, so the dialog plays its exit.
const [joining, setJoining] = createSignal<{ clips: StoreMedia[]; done: () => void }>();
const [joinOpen, setJoinOpen] = createSignal(false);
export { joining, joinOpen, setJoinOpen };
/** The most clips one join takes, as the server allows. */
export const JOIN_MOST = 50;
/** Join Clips: puts clips in order and plays them as one new video; `done` runs once it is made. */
export const openJoin = (clips: StoreMedia[], done: () => void) => {
  setJoining({ clips, done });
  setJoinOpen(true);
};
/** Delete, confirmed with the count: it removes the items and their files for good. */
export const confirmDelete = (count: number, run: () => void) =>
  confirmAction({
    title: count === 1 ? "Delete Item" : `Delete ${count} Items`,
    action: "Delete",
    body: "This can't be undone.",
    danger: true,
    run,
  });
