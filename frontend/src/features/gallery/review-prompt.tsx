// Review Prompt: the assistant writes an item's prompt (a motion to animate, a change to recreate)
// in the open dialog, which also holds the menu's settings, and Run queues exactly the prompt shown.
import { createSignal, lazy, Loading, Show } from "solid-js";

import type { MenuItem } from "../../ui/menu";

export type Review = {
  /** What Run makes, for its failure. */
  kind: string;
  write: () => Promise<string | string[]>;
  run: (prompt: string | string[]) => Promise<unknown>;
  /** The menu's settings the run goes with (`choice` rows), to check or change before Run. */
  settings: () => MenuItem[];
};

const ReviewDialog = lazy(() => import("./review-dialog"));

// Kept mounted with the last review, so the sheet plays its exit.
const [review, setReview] = createSignal<Review>();
const [open, setOpen] = createSignal(false);
/** Opens Review Prompt, which writes the prompt at once and queues it on Run. */
export const reviewPrompt = (r: Review) => {
  setReview(() => r);
  setOpen(true);
};

export function ReviewPrompt() {
  return (
    <Show when={review()}>
      {(r) => (
        <Loading fallback={null}>
          <ReviewDialog review={r()} open={open()} onClose={() => setOpen(false)} />
        </Loading>
      )}
    </Show>
  );
}
