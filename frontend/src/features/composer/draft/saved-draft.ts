// The composer's drafts in this browser's storage, shared by its tabs: each tab saves only what
// changed in it, so an idle one never puts its old copy over what another wrote. A tab whose prompt was
// typed in keeps its own until that is sent or emptied, as Chat's message box does; any other follows
// what is saved. A new tab, or a reload, opens on the newest saved.
import { createEffect, createMemo, createRoot, flush, runWithOwner } from "solid-js";

import { accountKey } from "../../../lib/saved/account";
import { parse } from "../../../lib/saved/persisted";
import type { Draft, Kind } from "./draft";

/** `picked` says the output was chosen in the composer, rather than following what the page lists. */
export type Drafts = { kind: Kind; picked: boolean } & Record<Kind, Draft>;
const OUTPUTS = ["image", "video", "audio"] as const;

export const readSaved = (): Partial<Drafts> => parse(localStorage.getItem(accountKey("draft")));

/**
 * Keeps `composer` and storage in step for as long as the page lives: `fill` completes a saved draft,
 * and `take` puts in the drafts another tab saved. Returns what notes a prompt as typed here, and as
 * sent, after which its draft follows the other tabs again.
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
        () => [composer.kind, composer.picked, ...OUTPUTS.map((kind) => all[kind]())],
        () => save(),
      );
      return all;
    }),
  );
  // Each draft as this tab last read or saved it; one that differs has changes of its own.
  const known = { image: texts.image(), video: texts.video(), audio: texts.audio() };
  const opened = () => `"kind":"${composer.kind}","picked":${composer.picked}`;
  let shown = opened();
  /** The outputs whose prompt was typed in this tab, and neither sent nor emptied since. */
  const typed = new Set<Kind>();
  const save = () => {
    const changed = OUTPUTS.filter((kind) => texts[kind]() !== known[kind]);
    if (!changed.length && opened() === shown) return;
    const saved = readSaved();
    /** Whether a prompt emptied here would go over one another tab saved while this one kept its own. */
    const spares = (kind: Kind) =>
      !composer[kind].prompt.trim() &&
      !!saved[kind]?.prompt.trim() &&
      JSON.stringify(fill(kind, saved[kind])) !== known[kind];
    const written = changed.filter((kind) => !spares(kind));
    const drafts = OUTPUTS.map((kind) => {
      const text = written.includes(kind) ? texts[kind]() : JSON.stringify(saved[kind] ?? null);
      return `"${kind}":${text}`;
    });
    try {
      localStorage.setItem(accountKey("draft"), `{${opened()},${drafts.join()}}`);
    } catch {
      // Storage may be refused or full: the draft stays in this tab, and the next change tries again.
      return;
    }
    shown = opened();
    for (const kind of changed) {
      known[kind] = texts[kind]();
      if (!composer[kind].prompt.trim()) typed.delete(kind);
    }
  };
  const read = () => {
    const saved = readSaved(),
      was = { ...known };
    const theirs: Partial<Record<Kind, Draft>> = {};
    for (const kind of OUTPUTS) {
      const draft = saved[kind] && fill(kind, saved[kind]);
      if (
        !draft ||
        typed.has(kind) ||
        texts[kind]() !== known[kind] ||
        JSON.stringify(draft) === known[kind]
      )
        continue;
      theirs[kind] = draft;
      known[kind] = JSON.stringify(draft);
    }
    if (!Object.keys(theirs).length) return;
    take(theirs);
    // Applied at once, so a save that follows doesn't read the old draft as this tab's change. While a
    // request under way holds it back, the old one still shows and is still no change of this tab's.
    flush();
    for (const kind of OUTPUTS)
      if (theirs[kind] && texts[kind]() === was[kind]) known[kind] = was[kind];
  };
  window.addEventListener("pagehide", save);
  window.addEventListener("storage", (e) => e.key === accountKey("draft") && read());
  // A page the browser had frozen hears of no save made meanwhile.
  window.addEventListener("pageshow", (e) => e.persisted && read());
  document.addEventListener("visibilitychange", () => (document.hidden ? save() : read()));
  return {
    typed: (kind: Kind) => void typed.add(kind),
    sent: (kind: Kind) => void typed.delete(kind),
  };
}
