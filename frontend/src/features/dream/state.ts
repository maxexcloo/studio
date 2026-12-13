import { createSignal } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import type { DreamKind } from "../../queries/dream";
import type { Mark } from "./verdict";

/** The deck's kind and the video mute choice, remembered across visits. */
export const [prefs, savePrefs] = persisted("dream", { kind: "image" as DreamKind, muted: false });

/** A judged card with what the deck showed of it, so Undo puts it back as it was. */
export type Judgement = { card: DreamCard; focus: number; marks: Record<number, Mark> };

/** Judged cards per kind, newest last, so Undo works through the session even on an empty deck. */
const [judged, setJudged] = createSignal<Record<DreamKind, Judgement[]>>({ image: [], video: [] });
export const lastJudged = (kind: DreamKind) => judged()[kind].at(-1);
export const pushJudged = (j: Judgement) =>
  setJudged((all) => ({ ...all, [j.card.kind]: [...all[j.card.kind as DreamKind], j] }));
export const dropJudged = (card: DreamCard) =>
  setJudged((all) => ({
    ...all,
    [card.kind]: all[card.kind as DreamKind].filter((j) => j.card.id !== card.id),
  }));
export const popJudged = (kind: DreamKind) =>
  setJudged((all) => ({ ...all, [kind]: all[kind].slice(0, -1) }));

/**
 * Cards judged this session, which leave the deck at once whatever the cached cards still hold, and
 * come back on Undo or when Studio refuses the verdict.
 */
const [off, setOff] = createSignal<ReadonlySet<number>>(new Set());
export const isOff = (id: number) => off().has(id);
export const takeOff = (id: number, gone: boolean) =>
  setOff((ids) => {
    const next = new Set(ids);
    if (gone) next.add(id);
    else next.delete(id);
    return next;
  });

/** Cards Undo brought back this session, the latest first, which the deck deals on top until judged again. */
const [revived, setRevived] = createSignal<DreamCard[]>([]);
export const revivedOf = (kind: DreamKind) => revived().filter((c) => c.kind === kind);
export const bringBack = (card: DreamCard) =>
  setRevived((all) => [card, ...all.filter((c) => c.id !== card.id)]);
export const letGo = (id: number) => setRevived((all) => all.filter((c) => c.id !== id));

/** The undone card's view, taken by the deck when the card comes back on top. */
let undone: Judgement | undefined;
export const reviveLater = (j: Judgement) => (undone = j);
export const revive = (id: number) => {
  const j = undone?.card.id === id ? undone : undefined;
  undone = undefined;
  return j;
};

export const [settingsOpen, setSettingsOpen] = createSignal(false);
export const [statusOpen, setStatusOpen] = createSignal(false);

export const DREAM_VIEWS = [
  { value: "deck", label: "Dream" },
  { value: "comparisons", label: "Comparisons" },
  { value: "projects", label: "Projects" },
  { value: "suggestions", label: "Suggestions" },
  { value: "past", label: "Past" },
] as const;
export type DreamView = (typeof DREAM_VIEWS)[number]["value"];
