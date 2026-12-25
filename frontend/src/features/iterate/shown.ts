// Which trail Iterate shows, apart from `trail.ts` so the shell reads it without the composer's code.
import { createSignal } from "solid-js";

import { wide } from "../../lib/viewport";

/** Every trail's steps: sets of pictures, newest first. */
export const trails = { "origin-ref-prefix": "trail:", kind: "image" };
// A trail started from a picture names it after its UUID, so the picture heads it wherever it opens.
export const fresh = (from?: number) => `trail:${crypto.randomUUID()}${from ? `:${from}` : ""}`;
// The trail open in this tab, which a reload opens again as Chat's address does its chat.
const kept = sessionStorage.getItem("iterate");
/** The trail the page shows and adds to: an empty one until one is picked. */
const [trail, setTrail] = createSignal(kept ?? fresh());
export { trail };
export const show = (ref: string) => {
  setTrail(ref);
  sessionStorage.setItem("iterate", ref);
};

/** Whether the list of trails takes the open one's place, where there is no room to show it beside; a new session opens on it. */
const [browsing, setBrowsing] = createSignal(!kept);
export { setBrowsing };
export const listing = () => browsing() && !wide();
/** Whether Back goes to the list from a trail picked there, or leaves the list a session opened on. */
export const [listed, setListed] = createSignal(!kept);
/** Shows the list over the open trail, which Back then returns to. */
export const showList = () => {
  setListed(false);
  setBrowsing(true);
};
