// The composer's drafts in this browser's storage, shared by its tabs: each tab saves only what
// changed in it, so an idle one never puts its old copy over what another wrote.
import { createEffect, createMemo, createRoot, flush, runWithOwner } from "solid-js";

import { accountKey } from "../../../lib/saved/account";
import { parse } from "../../../lib/saved/persisted";
import type { Draft, Kind } from "./draft";

type Drafts = { kind: Kind } & Record<Kind, Draft>;
const OUTPUTS = ["image", "video", "audio"] as const;

export const readSaved = (): Partial<Drafts> => parse(localStorage.getItem(accountKey("draft")));

/**
 * Keeps `composer` and storage in step for as long as the page lives: `fill` completes a saved draft,
 * and `take` puts in the drafts another tab saved.
 */
export function shareDrafts(
  composer: Drafts,
  fill: (kind: Kind, saved: Draft) => Draft,
  take: (theirs: Partial<Record<Kind, Draft>>) => void,
) {
  const texts = runWithOwner(null, () =>
    createRoot(() => {
      // Each draft is written out once a change, as one with a mask is long.
      const text = (kind: Kind) => createMemo(() => JSON.stringify(composer[kind]));
      const all = { image: text("image"), video: text("video"), audio: text("audio") };
      // Saved as soon as a change shows. A save left waiting would land in the middle of what is typed
      // in another tab since, or over it; and one on a timer would miss changes held by a request.
      createEffect(
        () => OUTPUTS.map((kind) => all[kind]()),
        () => save(),
      );
      return all;
    }),
  );
  // Each draft as this tab last read or saved it; one that differs has changes of its own.
  const known = { image: texts.image(), video: texts.video(), audio: texts.audio() };
  let shown = composer.kind;
  const save = () => {
    const changed = OUTPUTS.filter((kind) => texts[kind]() !== known[kind]);
    if (!changed.length && composer.kind === shown) return;
    const saved = readSaved();
    const drafts = OUTPUTS.map((kind) => {
      const text = changed.includes(kind) ? texts[kind]() : JSON.stringify(saved[kind] ?? null);
      return `"${kind}":${text}`;
    });
    try {
      localStorage.setItem(accountKey("draft"), `{"kind":"${composer.kind}",${drafts.join()}}`);
    } catch {
      // Storage may be refused or full: the draft stays in this tab, and the next change tries again.
      return;
    }
    shown = composer.kind;
    for (const kind of changed) known[kind] = texts[kind]();
  };
  const read = () => {
    const saved = readSaved();
    const theirs: Partial<Record<Kind, Draft>> = {};
    for (const kind of OUTPUTS) {
      const draft = saved[kind] && fill(kind, saved[kind]);
      if (!draft || texts[kind]() !== known[kind] || JSON.stringify(draft) === known[kind])
        continue;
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
}
