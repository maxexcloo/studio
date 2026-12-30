// The composer's drafts in this browser's storage, shared by its tabs: each tab saves only what
// changed in it, so an idle one never puts its old copy over what another wrote. Of two tabs' changes
// to one draft the later made stands, whichever tab saves last.
import { flush, snapshot } from "solid-js";

import { accountKey } from "../../../lib/account";
import type { Draft, Kind } from "./draft";

type Drafts = { kind: Kind } & Record<Kind, Draft>;
const OUTPUTS = ["image", "video", "audio"] as const;

/** The drafts saved, and when each was last changed. */
type Saved = Partial<Drafts> & { at?: Partial<Record<Kind, number>> };

export const readSaved = (): Saved =>
  JSON.parse(localStorage.getItem(accountKey("draft")) ?? "null") ?? {};

/**
 * True while what is typed next replaces all of the text box in use, or starts it. Text put in then
 * would lose the selection, and the typing would join on to it.
 */
const aboutToWrite = () => {
  const box = document.activeElement as HTMLTextAreaElement | null;
  return box?.selectionStart === 0 && box.selectionEnd === box.value.length && document.hasFocus();
};

/**
 * Keeps `composer` and storage in step: `fill` completes a saved draft, and `take` puts in the
 * drafts another tab saved. Returns this tab's save, and `edited` to call as a draft changes.
 */
export function shareDrafts(
  composer: Drafts,
  fill: (kind: Kind, saved: Draft) => Draft,
  take: (theirs: Partial<Record<Kind, Draft>>) => void,
) {
  const text = (kind: Kind) => JSON.stringify(snapshot(composer[kind]));
  // Each draft as this tab last read or saved it; one that differs has changes of its own.
  const known = { image: text("image"), video: text("video"), audio: text("audio") };
  const editedAt: Partial<Record<Kind, number>> = {};
  /** True for a draft with changes of this tab's own, unless `saved` holds a later one. */
  const own = (kind: Kind, saved: Saved) => {
    if (text(kind) === known[kind]) return false;
    const at = saved.at?.[kind] ?? 0;
    // A time still to come is from before the clock was put back, and says nothing.
    return at <= (editedAt[kind] ?? Infinity) || at > Date.now();
  };
  let shown = composer.kind;
  const save = () => {
    const saved = readSaved();
    const changed = OUTPUTS.filter((kind) => own(kind, saved));
    if (!changed.length && composer.kind === shown) return;
    const out = { ...saved, kind: composer.kind, at: { ...saved.at } };
    for (const kind of changed) {
      out[kind] = snapshot(composer[kind]);
      out.at[kind] = editedAt[kind] ?? Date.now();
    }
    localStorage.setItem(accountKey("draft"), JSON.stringify(out));
    shown = composer.kind;
    for (const kind of changed) known[kind] = text(kind);
  };
  const read = () => {
    const saved = readSaved();
    const theirs: Partial<Record<Kind, Draft>> = {};
    for (const kind of OUTPUTS) {
      const draft = saved[kind] && fill(kind, saved[kind]);
      if (!draft || own(kind, saved)) continue;
      known[kind] = JSON.stringify(draft);
      if (known[kind] !== text(kind)) theirs[kind] = draft;
    }
    if (!Object.keys(theirs).length) return;
    take(theirs);
    // Applied at once, so a save that follows doesn't read the old draft as this tab's change.
    flush();
  };
  // Set when another tab's save waits for this tab's text box to be left.
  let waiting = false;
  window.addEventListener("pagehide", save);
  window.addEventListener("storage", (e) => {
    if (e.key !== accountKey("draft")) return;
    waiting = aboutToWrite();
    if (!waiting) read();
  });
  document.addEventListener("focusout", () => {
    if (!waiting) return;
    waiting = false;
    // Focus also leaves a box as a render removes it, which has to finish first.
    queueMicrotask(read);
  });
  // A page the browser had frozen hears of no save made meanwhile.
  window.addEventListener("pageshow", (e) => e.persisted && read());
  document.addEventListener("visibilitychange", () => (document.hidden ? save() : read()));
  return { save, edited: (kind: Kind) => void (editedAt[kind] = Date.now()) };
}
