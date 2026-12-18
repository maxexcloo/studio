import { createSignal } from "solid-js";

/** Whether the Mask chip should open its editor once it shows, as Edit's Paint Mask… asks. */
export const [maskAsked, setMaskAsked] = createSignal(false);
export const askMask = () => setMaskAsked(true);
