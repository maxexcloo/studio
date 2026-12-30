import { createSignal, snapshot } from "solid-js";

import { composer, setComposer, updateDraft, type Draft } from "../draft/draft";

/** What closing the Mask chip's editor without a mask undoes, once Edit's Paint Mask… asks it to open. */
export const [maskAsked, setMaskAsked] = createSignal<() => void>();

/**
 * Edit's Paint Mask…: once `fill` has set the draft up, the Mask chip opens its editor; closed
 * without a mask, the draft goes back as it was and `back` runs.
 */
export async function askMask(fill: () => Promise<void>, back: () => void) {
  const kind = composer.kind,
    before = JSON.parse(JSON.stringify(snapshot(composer.image))) as Draft;
  await fill();
  setMaskAsked(() => () => {
    setComposer((c) => {
      c.kind = kind;
      c.image = before;
    });
    updateDraft({});
    back();
  });
}
