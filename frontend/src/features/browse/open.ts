import { createSignal } from "solid-js";

export const SOURCES = { reddit: "Reddit", civitai: "Civitai" };
export type Source = keyof typeof SOURCES;
/** Which outside browser is open over the current page, if any. */
export const [browsing, setBrowsing] = createSignal<Source>();
/** Whether the viewer is open over the browser, which then steps aside for it. */
export const [viewing, setViewing] = createSignal(false);
/** The clip the viewer over the browser shows, whose frame Edit saves. */
export const [playing, setPlaying] = createSignal<HTMLVideoElement>();
/** The Civitai model type to open filtered to, taken by Civitai when it opens. */
export const [civitaiKind, setCivitaiKind] = createSignal<string>();
export function openCivitai(kind?: string) {
  setCivitaiKind(kind);
  setBrowsing("civitai");
}
/**
 * What a link asks the browser it opens to show, taken by that browser when it opens: its address's
 * place, such as "/r/name/top?t=week", or a pasted Reddit or Civitai link.
 */
export const [asked, setAsked] = createSignal<string>();
export function openLink(source: Source, link: string) {
  setAsked(link);
  setBrowsing(source);
}
/** Where each browser is, as its address has it after "/browse/reddit" or "/browse/civitai", so that a reload or a link opens it there. */
export const [places, setPlaces] = createSignal<Partial<Record<Source, string>>>({});
export const setPlace = (source: Source, place: string) =>
  setPlaces((p) => ({ ...p, [source]: place }));
