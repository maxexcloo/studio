import { createSignal } from "solid-js";

/** What finished while away, for the shell's pill, until shown, left behind or ten seconds on. */
export const [awayNotice, setAwayNotice] = createSignal<{ message: string; show: () => void }>();
