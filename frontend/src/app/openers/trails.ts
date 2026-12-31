// Which trail Iterate shows, apart from `composer/prompt/trail.ts` so the shell reads it without the composer's code.
import { createSignal } from "solid-js";

import { onAccountReset } from "../../lib/saved/account-reset";
import { wide } from "../../lib/screen/viewport";

/** Every trail's steps: sets of pictures, newest first. */
export const trails = { "origin-ref-prefix": "trail:", kind: "image" };
/** A trail's results a page at a time, a few steps more than a screen shows, so it opens quickly. */
export const trailSteps = (ref: string) => ({
  "origin-ref": ref,
  verdict: "any",
  review: "any",
  limit: "12",
});
// A trail started from a picture names it after its UUID, so the picture heads it wherever it opens.
export const fresh = (from?: number) => `trail:${crypto.randomUUID()}${from ? `:${from}` : ""}`;
/** A trail's address: its reference without the prefix. */
export const trailPath = (ref: string) => `/iterate/${ref.slice("trail:".length)}`;
/**
 * The address of a fresh trail, from a picture when given, so the next change builds on that
 * picture's prompt; a step's picture branches its trail this way, leaving the trail it came from as
 * it was.
 */
export const newTrailPath = (from?: number) => trailPath(fresh(from));
/** The trail an address names. */
export const trailAt = (path: string) => {
  const id = /^\/iterate\/([\da-f-]{36}(:\d+)?)$/.exec(path)?.[1];
  return id && `trail:${id}`;
};
const KEPT = "iterate";
/** Keeps a trail as the one open in this tab, which its page opens again after a reload elsewhere. */
export const keepTrail = (ref: string) => {
  try {
    sessionStorage.setItem(KEPT, ref);
  } catch {
    // Storage may be refused or full: the trail stays open until a reload.
  }
};
const kept = trailAt(location.pathname) ?? sessionStorage.getItem(KEPT);
onAccountReset(() => sessionStorage.removeItem(KEPT));
/** The trail the page shows and adds to: an empty one until one is picked. */
const [trail, setTrail] = createSignal(kept ?? fresh());
export { trail };
export const show = (ref: string) => {
  setTrail(ref);
  keepTrail(ref);
};

/** Whether the list of trails takes the open one's place, where there is no room to show it beside; a new session opens on it. */
const [browsing, setBrowsing] = createSignal(!kept);
export const listing = () => browsing() && !wide();
/** Where Iterate's page is, which its tab and a swipe return to: the open trail, or the list. */
export const iteratePath = () => (listing() ? "/iterate" : trailPath(trail()));
/** Shows what Iterate's address names: a trail, whose next step builds on its newest, or the list. */
export function showIterate(path: string) {
  const ref = trailAt(path);
  setBrowsing(!ref);
  if (ref) show(ref);
}
