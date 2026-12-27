import { createSignal } from "solid-js";

/** The new storyboard being made over the list, and the saved characters it starts with. */
export const [drafting, setDrafting] = createSignal<{ characters?: number[] }>();
