import { createSignal } from "solid-js";

export type Source = "reddit" | "civitai";
/** Which outside browser is open over the current page, if any. */
export const [browsing, setBrowsing] = createSignal<Source>();
/** Whether the viewer is open over the browser, which then steps aside for it. */
export const [viewing, setViewing] = createSignal(false);
