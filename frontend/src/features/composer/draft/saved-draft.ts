// The composer's drafts in this browser's storage, shared by its tabs: each tab saves only what
// changed in it, so an idle one never puts its old copy over what another wrote.
import { flush, snapshot } from "solid-js";

import { accountKey } from "../../../lib/account";
import { parse } from "../../../lib/persisted";
import type { Draft, Kind } from "./draft";

type Drafts = { kind: Kind } & Record<Kind, Draft>;
const OUTPUTS = ["image", "video", "audio"] as const;

export const readSaved = (): Partial<Drafts> => parse(localStorage.getItem(accountKey("draft")));

/**
 * Keeps `composer` and storage in step: `fill` completes a saved draft, and `take` puts in the
 * drafts another tab saved. Returns this tab's save.
 */
export function shareDrafts(
  composer: Drafts,
  fill: (kind: Kind, saved: Draft) => Draft,
  take: (theirs: Partial<Record<Kind, Draft>>) => void,
) {
  const text = (kind: Kind) => JSON.stringify(snapshot(composer[kind]));
  // Each draft as this tab last read or saved it; one that differs has changes of its own.
  const known = { image: text("image"), video: text("video"), audio: text("audio") };
  let shown = composer.kind;
  const save = () => {
    const changed = OUTPUTS.filter((kind) => text(kind) !== known[kind]);
    if (!changed.length && composer.kind === shown) return;
    const out = { ...readSaved(), kind: composer.kind };
    for (const kind of changed) out[kind] = snapshot(composer[kind]);
    try {
      localStorage.setItem(accountKey("draft"), JSON.stringify(out));
    } catch {
      // Storage may be refused or full: the draft stays in this tab, and the next change tries again.
      return;
    }
    shown = composer.kind;
    for (const kind of changed) known[kind] = text(kind);
  };
  const read = () => {
    const saved = readSaved();
    const theirs: Partial<Record<Kind, Draft>> = {};
    for (const kind of OUTPUTS) {
      const draft = saved[kind] && fill(kind, saved[kind]);
      if (!draft || text(kind) !== known[kind] || JSON.stringify(draft) === known[kind]) continue;
      theirs[kind] = draft;
      known[kind] = JSON.stringify(draft);
    }
    if (!Object.keys(theirs).length) return;
    take(theirs);
    // Applied at once, so a save that follows doesn't read the old draft as this tab's change.
    flush();
  };
  window.addEventListener("pagehide", save);
  window.addEventListener("storage", (e) => e.key === accountKey("draft") && read());
  // A page the browser had frozen hears of no save made meanwhile.
  window.addEventListener("pageshow", (e) => e.persisted && read());
  document.addEventListener("visibilitychange", () => (document.hidden ? save() : read()));
  return save;
}
