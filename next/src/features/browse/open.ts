import { createSignal } from "solid-js";

export type Source = "reddit" | "civitai";
/** Which outside browser is open over the current page, if any. */
export const [browsing, setBrowsing] = createSignal<Source>();
export const openBrowser = (source: Source) => setBrowsing(source);
