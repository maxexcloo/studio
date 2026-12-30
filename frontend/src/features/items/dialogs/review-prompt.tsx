// Check Prompt: the assistant writes an item's prompt (a motion to animate, a change to recreate)
// in the open dialog, which also holds the menu's settings, and Run queues exactly the prompt shown.
import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreJobInputInput } from "../../../api/types.gen";
import type { MenuItem } from "../../../ui/menus/menu";
import type { PromptSteps, StepMade } from "../../composer/draft/prompt-steps";

/** What the assistant wrote: a prompt, or several distinct ones where the person asked for them. */
export type Written = {
  prompts: string[];
  /** The steps before what was written, and what wrote it, for the run's Prompt History. */
  from?: PromptSteps;
  made?: StepMade;
  /** What Pick for Me chose. */
  summary?: string;
  /** The shape a template made for one screen asks for. */
  shape?: Pick<StoreJobInputInput, "aspect" | "size">;
};

/** A prompt to run, with the steps that led to it where the assistant wrote it. */
export type Checked = { prompt: string; history?: PromptSteps };

export type Review = {
  /** What Run makes, for its failure. */
  kind: string;
  write: () => Promise<Written>;
  run: (prompts: Checked[], shape?: Written["shape"]) => Promise<unknown>;
  /** The menu's settings the run goes with (`choice` rows), to check or change before Run. */
  settings: () => MenuItem[];
};

const ReviewDialog = lazy(() => import("./review-dialog"));

// Kept mounted with the last review, so the sheet plays its exit.
const [review, setReview] = createSignal<Review>();
const [open, setOpen] = createSignal(false);
/** Opens Check Prompt, which writes the prompt at once and queues it on Run. */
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
