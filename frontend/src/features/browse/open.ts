import { createSignal } from "solid-js";

export type Source = "reddit" | "civitai";
/** Which outside browser is open over the current page, if any. */
export const [browsing, setBrowsing] = createSignal<Source>();
/** Whether the viewer is open over the browser, which then steps aside for it. */
export const [viewing, setViewing] = createSignal(false);
/** The Civitai model type to open filtered to, taken by Civitai when it opens. */
export const [civitaiKind, setCivitaiKind] = createSignal<string>();
export function openCivitai(kind?: string) {
  setCivitaiKind(kind);
  setBrowsing("civitai");
}
/** The place a link's address names, such as "r/name", taken by Reddit when it opens. */
export const [redditPlace, setRedditPlace] = createSignal<string>();
